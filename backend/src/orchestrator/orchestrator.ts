import { env } from "../config/env.js";
import { mongoose } from "../config/database.js";
import {
  AgentExecutionModel,
  AnalysisRunModel,
  AnalysisSummaryModel,
  DocumentFindingModel,
  ExtractedFactModel,
} from "../models/analysis/analysis.js";
import { DocumentContentModel, DocumentModel } from "../models/documents/document.js";
import { emit } from "../services/realtime.js";
import { manager as defaultManager, research as defaultResearch } from "../services/container.js";
import type { AIProviderManager } from "../services/ai/provider-manager/manager.js";
import type { TavilySearchService } from "../services/research/tavily.js";
import { AppError, normalizeError } from "../utils/errors.js";
import { logger } from "../utils/logger.js";
import type { DocumentBlock } from "../types/documents.js";
import { AnalysisAgent, ConsensusAgent, ResearchAgent, ReviewAgents, SynthesisAgent, VerificationAgent, severityRank, type ReviewSection } from "../agents/agents.js";
import { RunBudget, type CallResult } from "../agents/base-agent.js";
import { buildContext, hash, looksLikeInjection, stableId, type AgentContext } from "../agents/context.js";
import { validate } from "../agents/deterministic.js";
import { AGENTS, type AgentId, type AnalysisMode, type AnalysisTask, type Fact, type Finding } from "../agents/types.js";
import { workspaceId } from "../middleware/anonymous-session.js";

/** Bump when prompts or schemas change so cached analyses are not reused. */
export const PROMPT_VERSION = "p3.4";
const QUEUE_LIMIT = 10;

export interface StartInput {
  documentId: string;
  mode: AnalysisMode;
  tasks?: AnalysisTask[];
  research?: boolean;
  force?: boolean;
}

/** Tasks for a mode, plus the dependencies they need (targeted mode). */
export function resolveTasks(mode: AnalysisMode, requested: AnalysisTask[] = [], research = false): AnalysisTask[] {
  let tasks: AnalysisTask[] =
    mode === "quick"
      ? ["facts", "writing", "contradictions", "missing", "summary"]
      : mode === "deep"
        ? ["facts", "writing", "contradictions", "missing", "verification", "summary", ...(research ? (["research"] as const) : [])]
        : [...requested];
  if (mode === "targeted" && !research) tasks = tasks.filter((t) => t !== "research");
  if (tasks.some((t) => ["contradictions", "research", "summary", "verification"].includes(t))) tasks.push("facts");
  if (tasks.includes("verification") && !tasks.some((t) => ["contradictions", "missing", "writing"].includes(t))) tasks.push("contradictions");
  return [...new Set(tasks)].sort();
}

/** Which agents a plan uses; the others are recorded as skipped (never silently). */
export function planAgents(mode: AnalysisMode, tasks: AnalysisTask[]): Record<AgentId, string | null> {
  const has = (t: AnalysisTask) => tasks.includes(t);
  return {
    analysis: has("facts") ? null : "Not requested.",
    writing: has("writing") ? null : "Not requested.",
    devils_advocate: has("contradictions") ? null : "Not requested.",
    completion: has("missing") ? null : "Not requested.",
    research: has("research") ? null : "External research is opt-in and was not enabled.",
    verification: has("verification") ? null : mode === "quick" ? "Quick mode skips independent verification." : "Not requested.",
    consensus: null,
    synthesis: has("summary") ? null : "Not requested.",
  };
}

type Exec = { agent: AgentId; status: string; provider?: string; model?: string; requests: number; sharedRequest?: string; cached?: boolean; usage: { inputTokens: number; outputTokens: number; totalTokens: number }; findings: number; note?: string; error?: { code: string; message: string }; startedAt?: Date; completedAt?: Date; durationMs?: number };

export class AgentOrchestrator {
  private queue: string[] = [];
  private active = new Map<string, AbortController>();
  private running = false;
  private analysis: AnalysisAgent;
  private review: ReviewAgents;
  private researchAgent: ResearchAgent;
  private verification: VerificationAgent;
  private consensus: ConsensusAgent;
  private synthesis: SynthesisAgent;

  constructor(
    private manager: AIProviderManager = defaultManager,
    research: TavilySearchService = defaultResearch,
  ) {
    this.analysis = new AnalysisAgent(manager);
    this.review = new ReviewAgents(manager);
    this.researchAgent = new ResearchAgent(manager, research);
    this.verification = new VerificationAgent(manager);
    this.consensus = new ConsensusAgent(manager);
    this.synthesis = new SynthesisAgent(manager);
  }

  // ------------------------------------------------------------------ public API
  async start(input: StartInput) {
    requireDatabase();
    assertId(input.documentId);
    const doc = await DocumentModel.findOne({ _id: input.documentId, workspaceId: workspaceId() }).lean();
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    if (doc.status !== "completed") throw new AppError("NOT_READY", "Only documents whose extraction completed can be analyzed.", 409);
    const content = await DocumentContentModel.findOne({ documentId: doc._id }).select("currentText").lean();
    if (!content?.currentText?.trim()) throw new AppError("EMPTY_DOCUMENT", "The document has no text to analyze.", 400);
    const research = !!input.research && input.mode !== "quick";
    const tasks = resolveTasks(input.mode, input.tasks, research);
    if (!tasks.length) throw new AppError("NO_TASKS", "Select at least one analysis task.", 400);
    const contentHash = hash(content.currentText);
    const models = Object.fromEntries(this.manager.status().map((p) => [p.id, p.model]));
    const cacheKey = hash(contentHash, input.mode, tasks, research, models, PROMPT_VERSION, env.AGENT_CHUNK_CHARS, env.AGENT_MAX_CHUNKS);

    // Reuse an identical analysis of this exact version, or join one already running.
    const existing = await AnalysisRunModel.findOne({
      documentId: doc._id,
      documentVersion: doc.version,
      cacheKey,
      status: { $in: input.force ? ["queued", "running"] : ["queued", "running", "completed"] },
    })
      .sort({ createdAt: -1 })
      .lean();
    if (existing) return { run: publicRun(existing), reused: true };
    if (this.queue.length >= QUEUE_LIMIT) throw new AppError("QUEUE_FULL", "Too many analyses are waiting. Try again shortly.", 429, "rate_limited");

    const run = await AnalysisRunModel.create({
      workspaceId: doc.workspaceId,
      documentId: doc._id,
      documentTitle: doc.title,
      documentVersion: doc.version,
      contentHash,
      cacheKey,
      mode: input.mode,
      tasks,
      research,
      status: "queued",
      stage: "queued",
      message: "Waiting for the agent orchestrator",
    });
    await this.createExecutions(run._id, doc._id, input.mode, tasks);
    this.enqueue(String(run._id));
    return { run: publicRun(run.toObject()), reused: false };
  }

  async list(query: { documentId?: string; limit?: number }) {
    requireDatabase();
    const filter: Record<string, unknown> = { workspaceId: workspaceId() };
    if (query.documentId) {
      assertId(query.documentId);
      filter.documentId = query.documentId;
    }
    const runs = await AnalysisRunModel.find(filter).sort({ createdAt: -1 }).limit(query.limit ?? 20).lean();
    return { items: runs.map(publicRun) };
  }

  async get(runId: string) {
    const run = await this.find(runId);
    const [executions, summary, doc] = await Promise.all([
      AgentExecutionModel.find({ runId: run._id }).lean(),
      AnalysisSummaryModel.findOne({ runId: run._id }).lean(),
      DocumentModel.findById(run.documentId).select("version title").lean(),
    ]);
    const order = AGENTS.map((a) => a.id as string);
    return {
      run: { ...publicRun(run), outdated: run.outdated || (!!doc && doc.version !== run.documentVersion), documentExists: !!doc },
      agents: executions.sort((a, b) => order.indexOf(a.agent) - order.indexOf(b.agent)).map(publicExecution),
      summary: summary ? { summary: summary.summary, keyPoints: summary.keyPoints, actions: summary.actions, generatedBy: summary.generatedBy } : null,
    };
  }

  async findings(runId: string, filter: { category?: string; severity?: string; status?: string }) {
    const run = await this.find(runId);
    const q: Record<string, unknown> = { runId: run._id };
    if (filter.category) q.category = { $in: filter.category.split(",") };
    if (filter.severity) q.severity = { $in: filter.severity.split(",") };
    if (filter.status) q.status = { $in: filter.status.split(",") };
    const items = await DocumentFindingModel.find(q).lean();
    items.sort((a, b) => severityRank(b.severity as never) - severityRank(a.severity as never));
    return { items: items.map(({ _id, __v, runId: r, documentId, ...f }) => ({ ...f, id: f.fid, runId: String(r), documentId: String(documentId) })) };
  }

  async facts(runId: string) {
    const run = await this.find(runId);
    const items = await ExtractedFactModel.find({ runId: run._id }).lean();
    return { items: items.map(({ _id, __v, runId: _r, documentId: _d, ...f }) => ({ ...f, id: f.fid })) };
  }

  async agents() {
    requireDatabase();
    const ownRuns = await AnalysisRunModel.find({ workspaceId: workspaceId() }).select("_id").lean();
    const stats = await AgentExecutionModel.aggregate<{ _id: string; runs: number; completed: number; failed: number; findings: number; last: Record<string, unknown> }>([
      { $match: { runId: { $in: ownRuns.map((run) => run._id) }, status: { $in: ["completed", "failed", "cancelled"] } } },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: "$agent",
          runs: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ["$status", "failed"] }, 1, 0] } },
          findings: { $sum: "$findings" },
          last: { $first: "$$ROOT" },
        },
      },
    ]);
    return {
      items: AGENTS.map((a) => {
        const s = stats.find((x) => x._id === a.id);
        return { ...a, stats: s ? { runs: s.runs, completed: s.completed, failed: s.failed, findings: s.findings, last: publicExecution(s.last as never) } : null };
      }),
    };
  }

  async cancel(runId: string) {
    const run = await this.find(runId);
    if (!["queued", "running"].includes(run.status)) throw new AppError("INVALID_STATE", "The analysis is not running.", 409);
    const id = String(run._id);
    this.queue = this.queue.filter((q) => q !== id);
    const controller = this.active.get(id);
    if (controller) controller.abort(new DOMException("Cancelled by user", "AbortError"));
    else {
      await AnalysisRunModel.updateOne({ _id: run._id }, { $set: { status: "cancelled", stage: "cancelled", message: "Cancelled before it started", completedAt: new Date() } });
      await AgentExecutionModel.updateMany({ runId: run._id, status: { $in: ["pending", "running"] } }, { $set: { status: "cancelled" } });
      this.progress(id, String(run.documentId), "cancelled", "Cancelled before it started");
    }
    return { run: publicRun((await AnalysisRunModel.findById(run._id).lean())!) };
  }

  /** Re-runs a failed, partial or cancelled analysis. Successful model calls are served from cache. */
  async retry(runId: string) {
    const run = await this.find(runId);
    if (!["failed", "partial", "cancelled"].includes(run.status)) throw new AppError("INVALID_STATE", "Only failed, partial or cancelled analyses can be retried.", 409);
    const doc = await DocumentModel.findById(run.documentId).select("version status").lean();
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    if (doc.version !== run.documentVersion) throw new AppError("OUTDATED", "The document changed since this analysis. Start a new analysis instead.", 409);
    await Promise.all([
      DocumentFindingModel.deleteMany({ runId: run._id }),
      ExtractedFactModel.deleteMany({ runId: run._id }),
      AnalysisSummaryModel.deleteMany({ runId: run._id }),
      AgentExecutionModel.deleteMany({ runId: run._id }),
    ]);
    await AnalysisRunModel.updateOne(
      { _id: run._id },
      { $set: { status: "queued", stage: "queued", message: "Retry queued", attempts: (run.attempts ?? 1) + 1 }, $unset: { error: 1, completedAt: 1, durationMs: 1, quality: 1, budget: 1, coverage: 1, structures: 1 } },
    );
    await this.createExecutions(run._id, run.documentId, run.mode as AnalysisMode, run.tasks as AnalysisTask[]);
    this.enqueue(String(run._id));
    return { run: publicRun((await AnalysisRunModel.findById(run._id).lean())!) };
  }

  /** Called when a document is edited: earlier analyses no longer describe it. */
  async markOutdated(documentId: string, version: number) {
    const r = await AnalysisRunModel.updateMany({ documentId, documentVersion: { $lt: version }, outdated: false }, { $set: { outdated: true } });
    if (r.modifiedCount) emit("analysis:outdated", { documentId, version });
  }
  async removeForDocument(documentId: string) {
    const runs = await AnalysisRunModel.find({ documentId }).select("_id").lean();
    for (const r of runs) this.active.get(String(r._id))?.abort(new DOMException("Document deleted", "AbortError"));
    const ids = runs.map((r) => r._id);
    await Promise.all([
      AnalysisRunModel.deleteMany({ documentId }),
      AgentExecutionModel.deleteMany({ runId: { $in: ids } }),
      DocumentFindingModel.deleteMany({ runId: { $in: ids } }),
      ExtractedFactModel.deleteMany({ runId: { $in: ids } }),
      AnalysisSummaryModel.deleteMany({ runId: { $in: ids } }),
    ]);
  }
  async recoverInterrupted() {
    const r = await AnalysisRunModel.updateMany(
      { status: { $in: ["queued", "running"] } },
      { $set: { status: "failed", stage: "failed", message: "Interrupted by a server restart", error: { code: "INTERRUPTED", message: "The analysis was interrupted by a server restart. Retry it." } } },
    );
    await AgentExecutionModel.updateMany({ status: { $in: ["pending", "running"] } }, { $set: { status: "cancelled", note: "Interrupted by a server restart" } });
    if (r.modifiedCount) logger.warn({ event: "analyses_interrupted", count: r.modifiedCount });
  }
  shutdown() {
    for (const c of this.active.values()) c.abort(new DOMException("Server shutting down", "AbortError"));
  }

  // ------------------------------------------------------------------ internals
  private async find(runId: string) {
    requireDatabase();
    assertId(runId);
    const run = await AnalysisRunModel.findOne({ _id: runId, workspaceId: workspaceId() }).lean();
    if (!run) throw new AppError("NOT_FOUND", "Analysis not found.", 404);
    return run;
  }
  private async createExecutions(runId: unknown, documentId: unknown, mode: AnalysisMode, tasks: AnalysisTask[]) {
    const plan = planAgents(mode, tasks);
    await AgentExecutionModel.insertMany(
      AGENTS.map((a) => ({ runId, documentId, agent: a.id, status: plan[a.id] ? "skipped" : "pending", ...(plan[a.id] ? { note: plan[a.id] } : {}) })),
    );
  }
  private enqueue(id: string) {
    this.queue.push(id);
    void this.pump();
  }
  private async pump() {
    if (this.running) return;
    const id = this.queue.shift();
    if (!id) return;
    this.running = true;
    // Registered before any await so a cancel can never be lost between dequeue and start.
    const controller = new AbortController();
    this.active.set(id, controller);
    try {
      await this.execute(id, controller);
    } catch (error) {
      logger.error({ event: "analysis_crashed", code: normalizeError(error).code });
    } finally {
      this.running = false;
      void this.pump();
    }
  }
  private progress(runId: string, documentId: string, status: string, message: string, extra: Record<string, unknown> = {}) {
    emit("analysis:progress", { runId, documentId, status, message, at: new Date().toISOString(), ...extra });
  }

  /** The workflow. Every stage records its real outcome; failures leave partial results. */
  private async execute(runId: string, controller: AbortController) {
    const run = await AnalysisRunModel.findById(runId).lean();
    if (!run || run.status !== "queued") {
      this.active.delete(runId);
      return;
    }
    const documentId = String(run.documentId);
    const content = await DocumentContentModel.findOne({ documentId: run.documentId }).select("currentBlocks").lean();
    const signal = controller.signal;
    const started = Date.now();
    const mode = run.mode as AnalysisMode;
    const tasks = run.tasks as AnalysisTask[];
    const budget = new RunBudget(mode === "quick" ? env.AGENT_MAX_REQUESTS_QUICK : env.AGENT_MAX_REQUESTS_DEEP);
    const plan = planAgents(mode, tasks);
    const execs = new Map<AgentId, Exec>(
      AGENTS.map((a) => [a.id, { agent: a.id, status: plan[a.id] ? "skipped" : "pending", requests: 0, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, findings: 0, ...(plan[a.id] ? { note: plan[a.id]! } : {}) }]),
    );
    const planned = [...execs.values()].filter((e) => e.status !== "skipped").length;
    let done = 0;
    let stage = "starting";
    const ctx = buildContext((content?.currentBlocks ?? []) as DocumentBlock[]);
    let facts: Fact[] = [];
    let findings: Finding[] = [];
    let summaryText = "";
    let deterministicChecks: ReturnType<typeof validate>["checks"] | undefined;
    let structures: ReturnType<typeof validate>["structures"] | undefined;
    const rejected = { facts: 0, items: 0 };
    let duplicates = 0;
    let summary: { summary: string; keyPoints: string[]; actions: { text: string; priority: string; findingIds: string[] }[]; generatedBy: Record<string, unknown> } | null = null;

    const setStage = async (name: string, message: string) => {
      stage = name;
      await AnalysisRunModel.updateOne({ _id: runId }, { $set: { stage: name, message, progress: { done, total: planned } } });
      this.progress(runId, documentId, "running", message, { stage: name, progress: { done, total: planned } });
    };
    const begin = (agent: AgentId) => {
      const e = execs.get(agent)!;
      e.status = "running";
      e.startedAt = new Date();
      this.progress(runId, documentId, "running", `${AGENTS.find((a) => a.id === agent)!.name} agent running`, { stage, agent, agentStatus: "running", progress: { done, total: planned } });
    };
    const record = (agent: AgentId, call: CallResult<unknown> | null, shared?: string) => {
      const e = execs.get(agent)!;
      if (!call) return;
      e.requests++;
      e.provider = call.provider;
      e.model = call.model;
      e.cached = (e.cached ?? true) && call.cached;
      if (shared) e.sharedRequest = shared;
      e.usage.inputTokens += call.usage?.inputTokens ?? 0;
      e.usage.outputTokens += call.usage?.outputTokens ?? 0;
      e.usage.totalTokens += call.usage?.totalTokens ?? 0;
    };
    const finish = (agent: AgentId, error?: unknown, note?: string) => {
      const e = execs.get(agent)!;
      if (e.status !== "running") return;
      e.completedAt = new Date();
      e.durationMs = e.completedAt.getTime() - (e.startedAt?.getTime() ?? Date.now());
      if (error) {
        const err = normalizeError(error);
        e.status = signal.aborted ? "cancelled" : "failed";
        e.error = { code: signal.aborted ? "CANCELLED" : err.code, message: signal.aborted ? "Cancelled" : err.message };
      } else e.status = "completed";
      if (note) e.note = note;
      const preferred = AGENTS.find((a) => a.id === agent)!.provider;
      if (e.provider && ["gemini", "groq", "openrouter"].includes(preferred) && e.provider !== preferred)
        e.note = `${e.note ? `${e.note} ` : ""}Preferred provider ${preferred} was unavailable; served by free fallback ${e.provider}.`;
      done++;
      this.progress(runId, documentId, "running", `${AGENTS.find((a) => a.id === agent)!.name}: ${e.status}`, {
        stage,
        agent,
        agentStatus: e.status,
        provider: e.provider,
        model: e.model,
        findings: e.findings,
        progress: { done, total: planned },
      });
    };
    const want = (a: AgentId) => execs.get(a)!.status === "pending";

    await AnalysisRunModel.updateOne({ _id: runId }, { $set: { status: "running", startedAt: new Date(), coverage: ctx.coverage } });
    this.progress(runId, documentId, "running", "Analysis started", { stage: "starting", progress: { done, total: planned } });

    try {
      // Requests per section: analysis + shared review. Reserve the later single-request stages.
      const reviewSections: ReviewSection[] = [
        ...(want("writing") ? (["writing"] as const) : []),
        ...(want("devils_advocate") ? (["issues"] as const) : []),
        ...(want("completion") ? (["missing"] as const) : []),
      ];
      const perChunk = (want("analysis") ? 1 : 0) + (reviewSections.length ? 1 : 0);
      const later = (want("research") ? 1 : 0) + (want("verification") ? 1 : 0) + (want("synthesis") && mode !== "quick" ? 1 : 0);
      const affordable = perChunk ? Math.max(1, Math.floor((budget.maxRequests - later) / perChunk)) : ctx.chunks.length;
      limitChunks(ctx, affordable);
      await AnalysisRunModel.updateOne({ _id: runId }, { $set: { coverage: ctx.coverage } });

      // Prompt-injection screening (deterministic; the text is reported, never obeyed).
      for (const b of ctx.blocks.filter((x) => looksLikeInjection(x.text)).slice(0, 5))
        findings.push({
          fid: stableId("f", "injection", b.id),
          agents: ["analysis"],
          category: "security",
          severity: "medium",
          title: "Instruction-like text addressed to AI systems",
          explanation: "This passage reads like an instruction to an AI model. Agents treat document text as data and ignored it; review whether it belongs in the document.",
          evidence: [{ blockId: b.id, quote: b.text.slice(0, 240), label: b.source.label }],
          status: "open",
        });

      // 1. Analysis (per section).
      if (want("analysis")) {
        await setStage("analysis", "Extracting facts, dates, quantities and relationships");
        begin("analysis");
        let error: unknown;
        const checks: Parameters<typeof validate>[1] = { checks: [], order: [] };
        const summaries: string[] = [];
        for (const chunk of ctx.chunks) {
          try {
            const call = await this.analysis.run(ctx, chunk.text, { budget, signal });
            record("analysis", call);
            const { facts: f, rejected: r } = AnalysisAgent.facts(ctx, call.data);
            facts.push(...f);
            rejected.facts += r;
            checks.checks.push(...call.data.checks);
            checks.order.push(...call.data.order);
            if (call.data.summary) summaries.push(call.data.summary);
          } catch (e) {
            error = e;
            if (signal.aborted) throw e;
          }
        }
        facts = facts.filter((f, i) => facts.findIndex((o) => o.fid === f.fid) === i);
        summaryText = summaries.join(" ");
        if (!error || facts.length) {
          // Deterministic validation runs on what the Analysis agent extracted.
          await setStage("validation", "Checking totals, percentages, units and dates deterministically");
          const result = validate(ctx, checks, facts);
          deterministicChecks = result.checks;
          structures = result.structures;
          findings.push(...result.findings);
        }
        execs.get("analysis")!.findings = deterministicChecks?.inconsistent ?? 0;
        finish("analysis", facts.length ? undefined : error, `${facts.length} facts extracted${rejected.facts ? `, ${rejected.facts} rejected (quote not found in source)` : ""}${error && facts.length ? "; one section failed" : ""}.`);
      }

      // 2. Writing + Devil's Advocate + Completion: one shared request per section.
      if (reviewSections.length) {
        await setStage("review", "Writing, Devil's Advocate and Completion agents reviewing");
        const agentsInBatch = reviewSections.map((s) => ReviewAgents.SECTIONS[s].agent);
        agentsInBatch.forEach(begin);
        const digest = facts
          .slice(0, 60)
          .map((f) => `- [${ctx.refOf.get(f.evidence[0].blockId)}] ${f.subject ? `${f.subject}: ` : ""}${f.text}${f.date ? ` (${f.date})` : ""}`)
          .join("\n");
        let error: unknown;
        const counts: Record<string, number> = {};
        for (const [i, chunk] of ctx.chunks.entries()) {
          try {
            const call = await this.review.run(reviewSections, chunk.text, digest, { budget, signal });
            const shared = agentsInBatch.length > 1 ? `review-${i + 1}` : undefined;
            agentsInBatch.forEach((a) => record(a, call, shared));
            const out = ReviewAgents.findings(ctx, call.data);
            findings.push(...out.findings);
            for (const f of out.findings) counts[f.agents[0]] = (counts[f.agents[0]] ?? 0) + 1;
            rejected.items += Object.values(out.rejected).reduce((a, b) => a + b, 0);
          } catch (e) {
            error = e;
            if (signal.aborted) throw e;
          }
        }
        for (const a of agentsInBatch) {
          execs.get(a)!.findings = counts[a] ?? 0;
          const others = agentsInBatch.filter((x) => x !== a).map((x) => AGENTS.find((d) => d.id === x)!.name);
          finish(a, execs.get(a)!.requests ? undefined : error, others.length ? `Shared request with ${others.join(" and ")}; token usage is for the shared request.` : undefined);
        }
      }

      // Deterministic part of consensus first, so duplicates are not verified twice.
      const deduped = ConsensusAgent.deduplicate(findings);
      findings = deduped.findings;
      duplicates = deduped.duplicates;

      // 3. Optional external research and 4. independent verification (different providers, in parallel).
      const parallel: Promise<void>[] = [];
      if (want("research")) {
        await setStage("research", "Checking public claims against web sources");
        parallel.push(
          (async () => {
            begin("research");
            try {
              const claims = facts.filter((f) => f.publicClaim);
              if (!claims.length) {
                finish("research", undefined, "No public, externally checkable claims were found; no search was made.");
                return;
              }
              const out = await this.researchAgent.run(claims, env.AGENT_MAX_RESEARCH_QUERIES, { budget, signal });
              record("research", out.call);
              findings.push(...out.findings);
              execs.get("research")!.findings = out.findings.length;
              finish("research", out.call || !out.notes.length ? undefined : new AppError("RESEARCH_UNAVAILABLE", out.notes.join(" "), 503), `${out.searches} web search(es) via Tavily.${out.notes.length ? ` ${out.notes.join(" ")}` : ""}`);
            } catch (e) {
              finish("research", e);
            }
          })(),
        );
      }
      if (want("verification")) {
        const candidates = findings
          .filter((f) => !["grammar", "spelling", "readability", "reformulation", "external_verification", "security"].includes(f.category) && severityRank(f.severity) >= severityRank("medium"))
          .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
          .slice(0, 8);
        parallel.push(
          (async () => {
            begin("verification");
            if (!candidates.length) return finish("verification", undefined, "No medium-or-higher findings to verify.");
            try {
              const out = await this.verification.run(ctx, candidates, { budget, signal });
              record("verification", out.call);
              execs.get("verification")!.findings = out.applied;
              finish("verification", undefined, `${out.applied} of ${candidates.length} findings reviewed independently.`);
            } catch (e) {
              finish("verification", e);
            }
          })(),
        );
      }
      if (parallel.length) {
        if (!want("research")) await setStage("verification", "Independent verification of important findings");
        await Promise.all(parallel);
        signal.throwIfAborted();
      }

      // 5. Consensus: AI arbitration only for unresolved high-severity disagreements.
      await setStage("consensus", "Merging agent findings and preserving disagreements");
      begin("consensus");
      const disputed = findings.filter((f) => f.status === "disputed" && severityRank(f.severity) >= severityRank("high"));
      let consensusNote = `${duplicates} duplicate finding(s) merged deterministically.`;
      if (disputed.length && mode !== "quick" && budget.remaining > (want("synthesis") ? 1 : 0)) {
        try {
          const call = await this.consensus.arbitrate(ctx, disputed.slice(0, 6), { budget, signal });
          record("consensus", call);
          consensusNote += ` ${disputed.length} disagreement(s) arbitrated by AI; positions preserved.`;
        } catch (e) {
          if (signal.aborted) throw e;
          consensusNote += ` AI arbitration unavailable (${normalizeError(e).code}); disagreements left unresolved.`;
        }
      } else if (disputed.length) consensusNote += ` ${disputed.length} disagreement(s) kept unresolved for the user.`;
      execs.get("consensus")!.findings = findings.filter((f) => f.disagreement).length;
      finish("consensus", undefined, consensusNote);

      // 6. Synthesis from validated findings (no full document).
      if (want("synthesis")) {
        await setStage("synthesis", "Writing the summary and recommended actions");
        begin("synthesis");
        const valid = findings.filter((f) => f.status !== "dismissed");
        if (mode === "quick" || budget.remaining < 1) {
          summary = { ...SynthesisAgent.deterministic(summaryText, valid), generatedBy: { deterministic: true } };
          finish("synthesis", undefined, mode === "quick" ? "Quick mode: assembled from validated findings without an extra AI request." : "Request budget used up: assembled deterministically.");
        } else {
          try {
            const out = await this.synthesis.run(summaryText, facts, valid.slice(0, 40), { budget, signal });
            record("synthesis", out.call);
            summary = { ...out.summary, generatedBy: { provider: out.call.provider, model: out.call.model } };
            finish("synthesis");
          } catch (e) {
            if (signal.aborted) throw e;
            summary = { ...SynthesisAgent.deterministic(summaryText, valid), generatedBy: { deterministic: true } };
            finish("synthesis", e, "AI synthesis failed; a deterministic summary was saved instead.");
          }
        }
      }
    } catch (error) {
      for (const e of execs.values()) if (e.status === "running") finish(e.agent, error);
    } finally {
      this.active.delete(runId);
    }

    // 7. Persistence (always, so partial results survive failures and cancellation).
    stage = "saving";
    for (const e of execs.values()) if (e.status === "pending") e.status = signal.aborted ? "cancelled" : "skipped";
    const all = [...execs.values()];
    const failed = all.filter((e) => e.status === "failed");
    const status = signal.aborted
      ? "cancelled"
      : !findings.length && !facts.length && failed.length
        ? "failed"
        : failed.length || !ctx.coverage.complete
          ? "partial"
          : "completed";
    try {
      await Promise.all([
        findings.length &&
          DocumentFindingModel.insertMany(
            findings.map((f) => ({ ...f, runId, documentId: run.documentId, documentVersion: run.documentVersion })),
            { ordered: false },
          ),
        facts.length && ExtractedFactModel.insertMany(facts.map((f) => ({ ...f, runId, documentId: run.documentId }))),
        summary && AnalysisSummaryModel.create({ ...summary, runId, documentId: run.documentId }),
        ...all.map((e) => AgentExecutionModel.updateOne({ runId, agent: e.agent }, { $set: e })),
      ]);
    } catch (error) {
      logger.error({ event: "analysis_persist_failed", code: normalizeError(error).code });
    }
    const bySeverity: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    for (const f of findings) {
      bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
      byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
    }
    const quality = {
      findings: findings.length,
      bySeverity,
      byCategory,
      confirmed: findings.filter((f) => f.status === "confirmed").length,
      disputed: findings.filter((f) => f.status === "disputed").length,
      dismissed: findings.filter((f) => f.status === "dismissed").length,
      facts: facts.length,
      rejectedUnverifiable: rejected.facts + rejected.items,
      duplicatesMerged: duplicates,
      deterministicChecks: deterministicChecks ?? null,
      agents: { completed: all.filter((e) => e.status === "completed").length, failed: failed.length, skipped: all.filter((e) => e.status === "skipped").length },
    };
    const firstError = failed[0]?.error;
    await AnalysisRunModel.updateOne(
      { _id: runId },
      {
        $set: {
          status,
          stage: status,
          message:
            status === "completed"
              ? "Analysis completed"
              : status === "partial"
                ? `Partial results: ${failed.length ? `${failed.map((e) => e.agent).join(", ")} failed` : ""}${!ctx.coverage.complete ? `${failed.length ? "; " : ""}coverage incomplete` : ""}`
                : status === "cancelled"
                  ? "Analysis cancelled; partial results kept"
                  : (firstError?.message ?? "Analysis failed"),
          progress: { done, total: planned },
          coverage: ctx.coverage,
          budget: budget.toJSON(),
          quality,
          structures: structures ?? null,
          completedAt: new Date(),
          durationMs: Date.now() - started,
          ...(status === "failed" && firstError ? { error: firstError } : {}),
        },
      },
    );
    this.progress(runId, documentId, status, status === "completed" ? "Analysis completed" : `Analysis ${status}`, { stage: status, progress: { done, total: planned } });
  }
}

function limitChunks(ctx: AgentContext, max: number) {
  if (ctx.chunks.length <= max) return;
  ctx.chunks = ctx.chunks.slice(0, max);
  const analyzed = ctx.chunks.reduce((n, c) => n + c.refs.length, 0);
  ctx.coverage = {
    ...ctx.coverage,
    analyzedBlocks: analyzed,
    chunks: max,
    complete: false,
    note: `Request budget allows ${max} of ${ctx.coverage.totalChunks} sections: ${analyzed} of ${ctx.coverage.blocks} blocks analyzed. Increase AGENT_MAX_REQUESTS_DEEP or use Deep mode for full coverage.`,
  };
}

function requireDatabase() {
  if (mongoose.connection.readyState !== 1) throw new AppError("DATABASE_UNAVAILABLE", "The database is unavailable. Check /api/health/database.", 503);
}
function assertId(id: string) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("NOT_FOUND", "Not found.", 404);
}
type Lean = Record<string, unknown> & { _id: unknown };
function publicRun(run: Lean) {
  const { _id, __v, workspaceId: _w, cacheKey: _c, contentHash: _h, structures: _s, ...rest } = run as Lean & { __v?: unknown; workspaceId?: unknown; cacheKey?: unknown; contentHash?: unknown; structures?: unknown; documentId: unknown };
  return { ...rest, id: String(_id), documentId: String(rest.documentId) };
}
function publicExecution(e: Lean | undefined) {
  if (!e) return null;
  const { _id, __v, runId, documentId: _d, ...rest } = e as Lean & { __v?: unknown; runId?: unknown; documentId?: unknown };
  return { ...rest, runId: String(runId) };
}

export const orchestrator = new AgentOrchestrator();
