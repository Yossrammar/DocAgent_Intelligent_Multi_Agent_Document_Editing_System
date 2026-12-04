// DigitalTwinService: builds immutable, versioned semantic graphs from validated Phase 3 results.
import { blockText, hash, norm } from "../agents/context.js";
import type { CalculationStructure, OrderStructure } from "../agents/deterministic.js";
import type { Fact, Finding } from "../agents/types.js";
import { mongoose } from "../config/database.js";
import { logger } from "../utils/logger.js";
import { AnalysisRunModel, DocumentFindingModel, ExtractedFactModel } from "../models/analysis/analysis.js";
import { DocumentContentModel, DocumentModel } from "../models/documents/document.js";
import { DigitalTwinModel, TwinEdgeModel, TwinNodeModel } from "../models/twin/twin.js";
import type { AIProviderManager } from "../services/ai/provider-manager/manager.js";
import { manager as defaultManager } from "../services/container.js";
import { emit } from "../services/realtime.js";
import { AppError, normalizeError } from "../utils/errors.js";
import { GraphBuilder } from "./build.js";
import { applyEnrichment, enrichmentPayload, requestEnrichment, type EnrichmentResult } from "./enrich.js";
import { compareGraphs, statistics, validateGraph } from "./integrity.js";
import { textKey } from "./normalize.js";
import { simulate } from "./simulate.js";
import type { TwinEdge, TwinNode } from "./types.js";
import { workspaceId } from "../middleware/anonymous-session.js";

/** Bump when graph construction rules change, so identical inputs are rebuilt once. */
export const TWIN_VERSION = "t4.4";
type Lean = Record<string, any>;

function requireDatabase() {
  if (mongoose.connection.readyState !== 1) throw new AppError("DATABASE_UNAVAILABLE", "The document database is unavailable. Check /api/health/database.", 503);
}
const isId = (id: string) => mongoose.isValidObjectId(id) && /^[a-f\d]{24}$/i.test(id);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function publicTwin(t: Lean) {
  const { _id, __v, workspaceId: _w, cacheKey: _c, enrichment, ...rest } = t;
  const { raw: _r, ...enrich } = (enrichment ?? {}) as Lean;
  return { ...rest, id: String(_id), documentId: String(rest.documentId), analysisRunId: String(rest.analysisRunId), enrichment: enrichment ? enrich : null };
}
const publicNode = ({ _id, twinId: _t, search: _s, ...n }: Lean) => n as TwinNode;
const publicEdge = ({ _id, twinId: _t, ...e }: Lean) => e as TwinEdge;

export interface GenerateInput {
  analysisId?: string;
  enrich: boolean;
  consent?: boolean;
}
export interface ListQuery {
  page: number;
  limit: number;
}

export class DigitalTwinService {
  private inflight = new Map<string, Promise<{ twin: ReturnType<typeof publicTwin>; reused: boolean }>>();
  constructor(private manager: AIProviderManager = defaultManager) {}

  private async loadDocument(documentId: string) {
    requireDatabase();
    if (!isId(documentId)) throw new AppError("NOT_FOUND", "Document not found.", 404);
    const [doc, content] = await Promise.all([DocumentModel.findOne({ _id: documentId, workspaceId: workspaceId() }).lean(), DocumentContentModel.findOne({ documentId }).lean()]);
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    return { doc: doc as Lean, content: content as Lean | null };
  }
  private async loadTwin(twinId: string) {
    requireDatabase();
    if (!isId(twinId)) throw new AppError("NOT_FOUND", "Digital Twin not found.", 404);
    const twin = (await DigitalTwinModel.findOne({ _id: twinId, workspaceId: workspaceId() }).lean()) as Lean | null;
    if (!twin) throw new AppError("NOT_FOUND", "Digital Twin not found.", 404);
    return twin;
  }
  /** A twin is stale when the document version or content hash differs, or its analysis became outdated. */
  private async staleness(twin: Lean) {
    const [doc, content, run] = await Promise.all([
      DocumentModel.findById(twin.documentId, { version: 1 }).lean() as Promise<Lean | null>,
      DocumentContentModel.findOne({ documentId: twin.documentId }, { currentText: 1 }).lean() as Promise<Lean | null>,
      AnalysisRunModel.findById(twin.analysisRunId, { outdated: 1 }).lean() as Promise<Lean | null>,
    ]);
    const reasons: string[] = [];
    if (doc && doc.version !== twin.documentVersion) reasons.push(`The document was edited (version ${twin.documentVersion} → ${doc.version}).`);
    if (content && hash(content.currentText) !== twin.contentHash && doc?.version === twin.documentVersion) reasons.push("The document content changed.");
    if (!run) reasons.push("The source analysis was deleted.");
    else if (run.outdated && !reasons.length) reasons.push("The source analysis is outdated.");
    const newer = doc
      ? await AnalysisRunModel.findOne({ documentId: twin.documentId, documentVersion: doc.version, status: { $in: ["completed", "partial"] }, createdAt: { $gt: twin.createdAt } }, { _id: 1 }).lean()
      : null;
    return { stale: reasons.length > 0, reasons, currentDocumentVersion: doc?.version ?? null, newerAnalysisId: newer ? String(newer._id) : null };
  }

  /** Picks the latest completed/partial analysis of the current version that extracted facts or findings. */
  private async pickAnalysis(documentId: string, version: number, contentHash: string, analysisId?: string) {
    if (analysisId) {
      if (!isId(analysisId)) throw new AppError("NOT_FOUND", "Analysis not found.", 404);
      const run = (await AnalysisRunModel.findOne({ _id: analysisId, documentId }).lean()) as Lean | null;
      if (!run) throw new AppError("NOT_FOUND", "Analysis not found for this document.", 404);
      return run;
    }
    const runs = (await AnalysisRunModel.find({ documentId, documentVersion: version, contentHash, status: { $in: ["completed", "partial"] } })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean()) as Lean[];
    const usable = runs.find((r) => (r.quality?.facts ?? 0) > 0) ?? runs.find((r) => (r.quality?.findings ?? 0) > 0);
    if (!usable)
      throw new AppError(
        "ANALYSIS_REQUIRED",
        runs.length
          ? "The analyses of this version extracted no facts. Run a Quick or Deep analysis (or Targeted with “facts”) first."
          : "Run an AI analysis of the current document version first. The Digital Twin is built from its validated results.",
        409,
      );
    return usable;
  }

  async generate(documentId: string, input: GenerateInput) {
    const { doc, content } = await this.loadDocument(documentId);
    if (doc.status !== "completed" || !content) throw new AppError("NOT_READY", "The document has not finished processing.", 409);
    if (input.enrich && input.consent !== true)
      throw new AppError("CONSENT_REQUIRED", "Optional AI enrichment sends short excerpts to a free external AI provider. Confirm consent or disable enrichment.", 400);
    const contentHash = hash(content.currentText);
    const run = await this.pickAnalysis(documentId, doc.version, contentHash, input.analysisId);
    if (!["completed", "partial"].includes(run.status)) throw new AppError("ANALYSIS_NOT_READY", "The selected analysis has not finished.", 409);
    if (run.documentVersion !== doc.version || run.contentHash !== contentHash)
      throw new AppError("ANALYSIS_OUTDATED", `The selected analysis covers version ${run.documentVersion}; the document is at version ${doc.version}. Analyze the current version first.`, 409);
    const analysisHash = hash(String(run._id), run.completedAt, run.attempts ?? 1, run.status);
    const cacheKey = hash(TWIN_VERSION, contentHash, analysisHash, input.enrich);
    const existing = (await DigitalTwinModel.findOne({ documentId, cacheKey, status: "completed" }).lean()) as Lean | null;
    if (existing) return { twin: publicTwin(existing), reused: true };
    const key = `${documentId}:${cacheKey}`;
    if (this.inflight.has(key)) return this.inflight.get(key)!;
    if ([...this.inflight.keys()].some((k) => k.startsWith(`${documentId}:`)))
      throw new AppError("TWIN_IN_PROGRESS", "A Digital Twin is already being generated for this document.", 409);
    const job = this.build(doc, content, run, { contentHash, analysisHash, cacheKey, enrich: input.enrich }).finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  private async build(doc: Lean, content: Lean, run: Lean, o: { contentHash: string; analysisHash: string; cacheKey: string; enrich: boolean }) {
    const started = Date.now();
    const documentId = String(doc._id);
    const last = (await DigitalTwinModel.findOne({ documentId }, { version: 1 }).sort({ version: -1 }).lean()) as Lean | null;
    const twin = await DigitalTwinModel.create({
      workspaceId: doc.workspaceId,
      documentId,
      documentTitle: doc.title,
      documentVersion: doc.version,
      contentHash: o.contentHash,
      analysisRunId: run._id,
      analysisHash: o.analysisHash,
      cacheKey: o.cacheKey,
      version: (last?.version ?? 0) + 1,
      status: "generating",
      analysis: { id: String(run._id), mode: run.mode, status: run.status, completedAt: run.completedAt, tasks: run.tasks },
    });
    const twinId = String(twin._id);
    const progress = (stage: string, message: string, status = "generating") => emit("twin:progress", { twinId, documentId, version: twin.version, stage, message, status, at: new Date().toISOString() });
    try {
      progress("loading", "Loading validated analysis results");
      const [facts, findings] = await Promise.all([ExtractedFactModel.find({ runId: run._id }).lean(), DocumentFindingModel.find({ runId: run._id }).lean()]);
      progress("graph", "Normalizing facts, resolving entities and extracting relationships");
      const builder = new GraphBuilder({
        documentVersion: doc.version,
        blocks: content.currentBlocks ?? [],
        facts: facts as unknown as Fact[],
        findings: findings as unknown as Finding[],
        structures: (run.structures as { calculations: CalculationStructure[]; orders: OrderStructure[] } | null) ?? null,
      });
      const built = builder.build();

      const enrichment: EnrichmentResult = { enabled: o.enrich, status: "skipped", note: "AI enrichment disabled; the graph is fully deterministic.", requests: 0, kindsApplied: 0, relationshipsAdded: 0, rejected: 0 };
      if (o.enrich) {
        const payload = enrichmentPayload(built.nodes, built.unresolved);
        enrichment.inputHash = payload.inputHash;
        if (payload.refs.size < 2) enrichment.note = "Nothing ambiguous to enrich; no AI request was made.";
        else {
          progress("enrichment", "Optional AI enrichment (one batched request)");
          const previous = (await DigitalTwinModel.findOne({ workspaceId: doc.workspaceId, "enrichment.inputHash": payload.inputHash, "enrichment.raw": { $exists: true } }, { enrichment: 1 }).lean()) as Lean | null;
          const response = previous ? { data: previous.enrichment.raw, provider: previous.enrichment.provider, model: previous.enrichment.model, cached: true } : await requestEnrichment(this.manager, payload.text);
          if ("error" in response && response.error) {
            enrichment.status = "failed";
            enrichment.requests = 1;
            enrichment.note = `Enrichment unavailable (${response.error}); the deterministic graph is complete without it.`;
          } else if ("data" in response && response.data) {
            const counts = applyEnrichment(response.data, payload.refs, built.unresolved, (type, s, t, ev) =>
              builder.addEdge(type, s, t, { evidence: [ev], origin: "inferred", derivation: "enrichment", verification: "unverified" }),
            );
            Object.assign(enrichment, counts, {
              status: previous ? "cached" : "applied",
              requests: previous ? 0 : 1,
              provider: response.provider,
              model: response.model,
              raw: response.data,
              note: `${counts.kindsApplied} entity kind(s) and ${counts.relationshipsAdded} relationship(s) proposed by ${response.model}${previous ? " (cached)" : ""}; ${counts.rejected} proposal(s) rejected (unknown item or quote not in the source). Marked inferred / unverified.`,
            });
          }
        }
      }
      const nodes = [...builder.nodes.values()];
      const edges = [...builder.edges.values()];
      progress("validation", "Validating graph integrity");
      const integrity = validateGraph(nodes, edges, {
        documentVersion: doc.version,
        blockIds: new Set((content.currentBlocks ?? []).map((b: Lean) => b.id)),
        findingIds: new Set(findings.map((f) => f.fid as string)),
      });
      const notes = [...built.notes];
      if (run.status === "partial") notes.push(`The analysis is partial (${run.message ?? "some agents failed"}); the twin covers what was extracted.`);
      if (run.coverage && !run.coverage.complete) notes.push(run.coverage.note ?? "Analysis coverage is incomplete.");
      if (run.mode === "quick") notes.push("Quick analysis: findings were not independently verified by a second model.");
      if (!facts.length) notes.push("The analysis extracted no facts; the twin contains only finding-derived claims.");
      const coverage = {
        complete: run.status === "completed" && (run.coverage?.complete ?? true) && !!run.structures,
        analysis: run.coverage ?? null,
        factsUsed: facts.length,
        findingsUsed: findings.length,
        calculations: (run.structures?.calculations ?? []).length,
        dateOrders: (run.structures?.orders ?? []).length,
        calculationsAvailable: !!run.structures,
        unresolvedEntities: built.unresolved.filter((id) => builder.nodes.get(id)?.type === "concept").length,
        notes,
      };
      progress("saving", "Saving the immutable snapshot");
      if (nodes.length) await TwinNodeModel.insertMany(nodes.map((n) => ({ ...n, twinId, search: textKey([n.label, ...n.aliases, n.normalized ?? "", n.subject ?? ""].join(" ")) })), { ordered: false });
      if (edges.length) await TwinEdgeModel.insertMany(edges.map((e) => ({ ...e, twinId })), { ordered: false });
      const done = (await DigitalTwinModel.findByIdAndUpdate(
        twinId,
        { $set: { status: "completed", statistics: statistics(nodes, edges), integrity, coverage, enrichment, generatedAt: new Date(), durationMs: Date.now() - started } },
        { new: true },
      ).lean()) as Lean;
      progress("completed", `Digital Twin v${twin.version}: ${nodes.length} nodes, ${edges.length} relationships`, "completed");
      logger.info({ event: "twin_generated", twinId, nodes: nodes.length, edges: edges.length, aiRequests: enrichment.requests, valid: integrity.valid });
      return { twin: publicTwin(done), reused: false };
    } catch (error) {
      const e = normalizeError(error);
      await Promise.all([TwinNodeModel.deleteMany({ twinId }), TwinEdgeModel.deleteMany({ twinId })]).catch(() => undefined);
      await DigitalTwinModel.updateOne({ _id: twinId }, { $set: { status: "failed", error: { code: e.code, message: e.message }, durationMs: Date.now() - started } }).catch(() => undefined);
      progress("failed", e.message, "failed");
      throw e;
    }
  }

  async current(documentId: string) {
    await this.loadDocument(documentId);
    const twin = (await DigitalTwinModel.findOne({ documentId, status: "completed" }).sort({ version: -1 }).lean()) as Lean | null;
    // "Not generated yet" is a normal state of an existing document, not a missing resource.
    if (!twin) return { twin: null, freshness: null };
    return { twin: publicTwin(twin), freshness: await this.staleness(twin) };
  }
  async list(documentId: string) {
    await this.loadDocument(documentId);
    const items = (await DigitalTwinModel.find({ documentId }, { enrichment: 0 }).sort({ version: -1 }).limit(50).lean()) as Lean[];
    return { items: items.map(publicTwin) };
  }
  /** Latest completed twin of each document (newest first), for the dashboard picker. */
  async latest(limit = 50) {
    requireDatabase();
    const rows = (await DigitalTwinModel.aggregate([
      { $match: { workspaceId: workspaceId(), status: "completed" } },
      { $sort: { version: -1 } },
      { $group: { _id: "$documentId", twin: { $first: "$$ROOT" } } },
      { $replaceRoot: { newRoot: "$twin" } },
      { $sort: { generatedAt: -1 } },
      { $limit: limit },
      { $project: { enrichment: 0 } },
    ])) as Lean[];
    const docs = (await DocumentModel.find({ _id: { $in: rows.map((r) => r.documentId) } }, { version: 1, title: 1 }).lean()) as Lean[];
    const current = new Map(docs.map((d) => [String(d._id), d]));
    return {
      items: rows
        .filter((r) => current.has(String(r.documentId)))
        .map((r) => ({ ...publicTwin(r), documentTitle: current.get(String(r.documentId))!.title, stale: current.get(String(r.documentId))!.version !== r.documentVersion })),
    };
  }
  async get(twinId: string) {
    const twin = await this.loadTwin(twinId);
    return { twin: publicTwin(twin), freshness: await this.staleness(twin) };
  }

  async nodes(twinId: string, q: ListQuery & { type?: string; verification?: string; origin?: string; q?: string }) {
    await this.loadTwin(twinId);
    const filter: Lean = { twinId };
    if (q.type) filter.type = { $in: q.type.split(",") };
    if (q.verification) filter.verification = { $in: q.verification.split(",") };
    if (q.origin) filter.origin = q.origin;
    if (q.q) filter.search = { $regex: escapeRegex(textKey(q.q)) };
    const [items, total] = await Promise.all([
      TwinNodeModel.find(filter).sort({ type: 1, label: 1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
      TwinNodeModel.countDocuments(filter),
    ]);
    return { items: items.map(publicNode), total, page: q.page, limit: q.limit };
  }
  async edges(twinId: string, q: ListQuery & { type?: string; node?: string; origin?: string; derivation?: string }) {
    await this.loadTwin(twinId);
    const filter: Lean = { twinId };
    if (q.type) filter.type = { $in: q.type.split(",") };
    if (q.origin) filter.origin = q.origin;
    if (q.derivation) filter.derivation = q.derivation;
    if (q.node) filter.$or = [{ source: q.node }, { target: q.node }];
    const [items, total] = await Promise.all([
      TwinEdgeModel.find(filter).sort({ type: 1, edgeId: 1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
      TwinEdgeModel.countDocuments(filter),
    ]);
    const ends = await TwinNodeModel.find({ twinId, nodeId: { $in: [...new Set(items.flatMap((e) => [e.source, e.target]))] } }, { nodeId: 1, label: 1, type: 1, normalized: 1 }).lean();
    const label = new Map(ends.map((n) => [n.nodeId, { nodeId: n.nodeId, label: n.label, type: n.type, normalized: n.normalized }]));
    return { items: items.map((e) => ({ ...publicEdge(e), sourceNode: label.get(e.source) ?? null, targetNode: label.get(e.target) ?? null })), total, page: q.page, limit: q.limit };
  }

  /** Node with its sources (and their state in the current document), relationships, findings and dependency chains. */
  async node(twinId: string, nodeId: string) {
    const twin = await this.loadTwin(twinId);
    const node = (await TwinNodeModel.findOne({ twinId, nodeId }).lean()) as Lean | null;
    if (!node) throw new AppError("NOT_FOUND", "Node not found in this Digital Twin.", 404);
    const [edges, deps, findings, content] = await Promise.all([
      TwinEdgeModel.find({ twinId, $or: [{ source: nodeId }, { target: nodeId }] }).limit(300).lean(),
      TwinEdgeModel.find({ twinId, type: { $in: ["calculated_from", "depends_on"] } }, { source: 1, target: 1 }).lean(),
      DocumentFindingModel.find({ runId: twin.analysisRunId, fid: { $in: node.findingIds ?? [] } }, { _id: 0, runId: 0, __v: 0 }).lean(),
      DocumentContentModel.findOne({ documentId: twin.documentId }, { currentBlocks: 1 }).lean() as Promise<Lean | null>,
    ]);
    const walk = (start: string, forward: boolean) => {
      const out: string[] = [];
      const queue = [start];
      while (queue.length && out.length < 100) {
        const cur = queue.shift()!;
        for (const e of deps) {
          const [from, to] = forward ? [e.source, e.target] : [e.target, e.source];
          if (from === cur && to !== start && !out.includes(to)) {
            out.push(to);
            queue.push(to);
          }
        }
      }
      return out;
    };
    const upstream = walk(nodeId, true);
    const downstream = walk(nodeId, false);
    const neighborIds = [...new Set([...edges.flatMap((e) => [e.source, e.target]), ...upstream, ...downstream])];
    const neighbors = await TwinNodeModel.find({ twinId, nodeId: { $in: neighborIds } }, { nodeId: 1, label: 1, type: 1, normalized: 1, verification: 1 }).lean();
    const info = new Map(neighbors.map((n) => [n.nodeId, { nodeId: n.nodeId, label: n.label, type: n.type, normalized: n.normalized, verification: n.verification }]));
    const blocks = new Map(((content?.currentBlocks ?? []) as Lean[]).map((b) => [b.id, b]));
    const sources = (node.sources as Lean[]).map((s) => {
      const b = blocks.get(s.blockId);
      const state = !b ? "removed" : norm(blockText(b as never)).includes(norm(s.quote)) ? (norm(blockText(b as never)).slice(0, 1500) === norm(s.passage) ? "unchanged" : "quote_present") : "edited";
      return { ...s, currentState: state };
    });
    return {
      node: { ...publicNode(node), sources },
      relationships: edges.map((e) => ({ ...publicEdge(e), direction: e.source === nodeId ? "outgoing" : "incoming", other: info.get(e.source === nodeId ? e.target : e.source) ?? null })),
      findings,
      dependencies: { upstream: upstream.map((id) => info.get(id)).filter(Boolean), downstream: downstream.map((id) => info.get(id)).filter(Boolean) },
      twin: { id: twinId, version: twin.version, documentVersion: twin.documentVersion },
    };
  }

  /** Whole graph in one compact payload for the Document X-Ray (no AI; capped). */
  async graph(twinId: string) {
    const twin = await this.loadTwin(twinId);
    const [nodes, edges] = await Promise.all([
      TwinNodeModel.find({ twinId }, { _id: 0, twinId: 0, __v: 0, search: 0, matchKey: 0, aliases: 0 }).limit(1500).lean(),
      TwinEdgeModel.find({ twinId }, { _id: 0, twinId: 0, __v: 0 }).limit(3000).lean(),
    ]);
    return { twin: publicTwin(twin), freshness: await this.staleness(twin), nodes, edges, truncated: nodes.length === 1500 || edges.length === 3000 };
  }
  /** Domino Effect: deterministic what-if over validated calculation dependencies (never mutates anything). */
  async simulate(twinId: string, nodeId: string, value: number) {
    const twin = await this.loadTwin(twinId);
    const [nodes, edges] = await Promise.all([TwinNodeModel.find({ twinId }).lean(), TwinEdgeModel.find({ twinId }).lean()]);
    try {
      const result = simulate(nodes as unknown as TwinNode[], edges as unknown as TwinEdge[], nodeId, value);
      const freshness = await this.staleness(twin);
      return { twinId, documentId: String(twin.documentId), documentVersion: twin.documentVersion, freshness, ...result };
    } catch (e) {
      const err = e as { code?: string; message: string };
      if (err.code === "INVALID_SIMULATION") throw new AppError("INVALID_SIMULATION", err.message, 422);
      throw e;
    }
  }
  async statistics(twinId: string) {
    const twin = await this.loadTwin(twinId);
    return { statistics: twin.statistics ?? null, integrity: { valid: twin.integrity?.valid ?? null, errors: twin.integrity?.errors?.length ?? 0, warnings: twin.integrity?.warnings?.length ?? 0 }, coverage: twin.coverage ?? null };
  }
  /** Re-validates the stored snapshot against the current document (the snapshot itself never changes). */
  async validate(twinId: string) {
    const twin = await this.loadTwin(twinId);
    const [nodes, edges, content, doc, findings] = await Promise.all([
      TwinNodeModel.find({ twinId }).lean(),
      TwinEdgeModel.find({ twinId }).lean(),
      DocumentContentModel.findOne({ documentId: twin.documentId }, { currentBlocks: 1 }).lean() as Promise<Lean | null>,
      DocumentModel.findById(twin.documentId, { version: 1 }).lean() as Promise<Lean | null>,
      DocumentFindingModel.find({ runId: twin.analysisRunId }, { fid: 1 }).lean(),
    ]);
    const report = validateGraph(nodes.map(publicNode), edges.map(publicEdge), {
      documentVersion: twin.documentVersion,
      currentDocumentVersion: doc?.version,
      blockIds: new Set(((content?.currentBlocks ?? []) as Lean[]).map((b) => b.id)),
      findingIds: new Set(findings.map((f) => f.fid as string)),
    });
    return { twinId, version: twin.version, checkedAt: new Date().toISOString(), ...report };
  }
  async compare(twinId: string, other: string) {
    const a = await this.loadTwin(twinId);
    let b: Lean | null;
    if (/^\d{1,6}$/.test(other)) b = (await DigitalTwinModel.findOne({ documentId: a.documentId, version: Number(other) }).lean()) as Lean | null;
    else b = isId(other) ? ((await DigitalTwinModel.findOne({ _id: other, workspaceId: workspaceId() }).lean()) as Lean | null) : null;
    if (!b) throw new AppError("NOT_FOUND", "Twin version to compare not found.", 404);
    if (String(b.documentId) !== String(a.documentId)) throw new AppError("INVALID_COMPARISON", "Only versions of the same document can be compared.", 400);
    if (a.status !== "completed" || b.status !== "completed") throw new AppError("TWIN_NOT_READY", "Both versions must be completed.", 409);
    const [older, newer] = a.version <= b.version ? [a, b] : [b, a];
    const load = async (t: Lean) => ({
      nodes: (await TwinNodeModel.find({ twinId: t._id }, { nodeId: 1, type: 1, label: 1, value: 1, unit: 1, normalized: 1, matchKey: 1, verification: 1, _id: 0 }).lean()) as never[],
      edges: (await TwinEdgeModel.find({ twinId: t._id }, { edgeId: 1, type: 1, source: 1, target: 1, _id: 0 }).lean()) as never[],
    });
    const diff = compareGraphs(await load(older), await load(newer));
    const meta = (t: Lean) => ({ id: String(t._id), version: t.version, documentVersion: t.documentVersion, generatedAt: t.generatedAt });
    return { from: meta(older), to: meta(newer), ...diff };
  }
  async removeForDocument(documentId: string) {
    const ids = (await DigitalTwinModel.find({ documentId }, { _id: 1 }).lean()).map((t) => t._id);
    await Promise.all([TwinNodeModel.deleteMany({ twinId: { $in: ids } }), TwinEdgeModel.deleteMany({ twinId: { $in: ids } }), DigitalTwinModel.deleteMany({ documentId })]);
  }
  /** Marks twins interrupted by a restart as failed (snapshots are never left half-written). */
  async recoverInterrupted() {
    const stuck = (await DigitalTwinModel.find({ status: "generating" }, { _id: 1 }).lean()).map((t) => t._id);
    if (!stuck.length) return;
    await Promise.all([TwinNodeModel.deleteMany({ twinId: { $in: stuck } }), TwinEdgeModel.deleteMany({ twinId: { $in: stuck } })]);
    await DigitalTwinModel.updateMany({ _id: { $in: stuck } }, { $set: { status: "failed", error: { code: "INTERRUPTED", message: "Interrupted by a server restart" } } });
  }
}

export const twins = new DigitalTwinService();
