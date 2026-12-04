// Context-aware document assistant: one bounded, cached, free-provider request per message.
// Context = relevant blocks (never the whole document) + persisted facts and findings.
// Document text is untrusted data; requested edits come back as reviewable proposals only.
import { z } from "zod";
import { GUARD, parseJson } from "../agents/base-agent.js";
import { blockText, buildContext, clean, norm, relevantBlocks, verifyEvidence } from "../agents/context.js";
import { env } from "../config/env.js";
import { mongoose } from "../config/database.js";
import { AnalysisRunModel, DocumentFindingModel, ExtractedFactModel } from "../models/analysis/analysis.js";
import { DocumentContentModel, DocumentModel } from "../models/documents/document.js";
import { SummaryNoteModel } from "../models/review/review.js";
import type { AIProviderManager } from "../services/ai/provider-manager/manager.js";
import { manager as defaultManager } from "../services/container.js";
import type { DocumentBlock } from "../types/documents.js";
import { AppError, normalizeError } from "../utils/errors.js";
import { logger } from "../utils/logger.js";
import { workspaceId } from "../middleware/anonymous-session.js";

export const ASSISTANT_MODES = ["ask", "grammar", "rephrase", "simplify", "contradictions", "missing", "summary", "improve"] as const;
export type AssistantMode = (typeof ASSISTANT_MODES)[number];

const INSTRUCTIONS: Record<AssistantMode, string> = {
  ask: "Answer the user's question about the document using only the excerpts, facts and findings. Say clearly when the document does not contain the answer.",
  grammar: "Correct grammar, spelling and punctuation in the selected excerpts. Return each correction in edits; change nothing else (keep facts, numbers and names).",
  rephrase: "Rephrase the selected excerpts more clearly and professionally. Return each rewrite in edits; keep every fact, number and name.",
  simplify: "Simplify the selected excerpts for a general audience. Return each rewrite in edits; keep every fact, number and name.",
  contradictions: "Explain the contradictions listed in the findings: what conflicts, where, and what the reader must decide. Never choose a value yourself.",
  missing: "Identify essential information that is missing from the document, as questions for the author. Never invent the answers.",
  summary: "Produce a structured summary of the document from the excerpts, facts and findings.",
  improve: "Suggest the most useful improvements (structure, clarity, completeness). Propose concrete edits only for exact passages shown.",
};
const SCHEMA =
  '{"answer":"concise markdown, ≤ 180 words, cite passages as [B3]","cites":[{"ref":"B3","q":"exact quote"}],"edits":[{"ref":"B3","original":"exact text from that block","proposed":"replacement","why":"short reason"}]' +
  ',"questions":["question for the author"],"summary":{"title":"","purpose":"","keyPoints":[""],"figures":[""],"dates":[""],"openIssues":[""]}}';

const s = (max: number) => z.preprocess((v) => (v === null || v === undefined ? "" : String(v)), z.string()).transform((x) => x.slice(0, max));
const list = <T extends z.ZodTypeAny>(item: T, max: number) => z.preprocess((v) => (Array.isArray(v) ? v.slice(0, max) : []), z.array(item.catch(null as never))).transform((a) => a.filter(Boolean));
export const assistantOutput = z.object({
  answer: s(2400),
  cites: list(z.object({ ref: s(12), q: s(400) }), 8),
  edits: list(z.object({ ref: s(12), original: s(1200), proposed: s(1600), why: s(200).optional() }), 8),
  questions: list(s(300), 8),
  summary: z
    .object({ title: s(200), purpose: s(600), keyPoints: list(s(300), 8), figures: list(s(200), 8), dates: list(s(200), 8), openIssues: list(s(300), 8) })
    .nullable()
    .optional()
    .catch(null),
});

export interface AssistantInput {
  message: string;
  mode: AssistantMode;
  blockIds?: string[];
  history?: { role: "user" | "assistant"; content: string }[];
}

const isId = (id: string) => mongoose.isValidObjectId(id) && /^[a-f\d]{24}$/i.test(id);
const words = (t: string) =>
  new Set(
    norm(t)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3)
      .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w)),
  );

/** Ranks blocks by overlap with the request, rarer words weighing more (deterministic, no embeddings needed). */
export function pickBlocks(blocks: DocumentBlock[], query: string, max = 6) {
  const q = words(query);
  const sets = blocks.map((b) => words(blockText(b)));
  const df = new Map<string, number>();
  for (const s of sets) for (const w of s) if (q.has(w)) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log(1 + blocks.length / (df.get(w) ?? 1));
  return blocks
    .map((b, i) => ({ b, i, score: [...sets[i]].filter((w) => q.has(w)).reduce((n, w) => n + idf(w), 0) + (b.type === "heading" ? 0.2 : 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.b.id);
}

export class AssistantService {
  constructor(private manager: AIProviderManager = defaultManager) {}

  async chat(documentId: string, input: AssistantInput) {
    if (!isId(documentId)) throw new AppError("NOT_FOUND", "Document not found.", 404);
    const [doc, content] = await Promise.all([DocumentModel.findOne({ _id: documentId, workspaceId: workspaceId() }).lean(), DocumentContentModel.findOne({ documentId }).select("currentBlocks").lean()]);
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    if (!content || (doc as { status: string }).status !== "completed") throw new AppError("NOT_READY", "The document has not been extracted yet.", 409);
    const blocks = (content as { currentBlocks: DocumentBlock[] }).currentBlocks;
    const ctx = buildContext(blocks, 100000, 1);
    const version = (doc as { version: number }).version;

    // Persisted analysis (latest of the current version first): facts and findings are reused, not recomputed.
    const run = (await AnalysisRunModel.findOne({ documentId, status: { $in: ["completed", "partial"] } }).sort({ documentVersion: -1, createdAt: -1 }).lean()) as Record<string, any> | null;
    const [facts, findings] = run
      ? await Promise.all([ExtractedFactModel.find({ runId: run._id }).limit(40).lean(), DocumentFindingModel.find({ runId: run._id }).limit(60).lean()])
      : [[], []];
    const relevantFindings = (findings as Record<string, any>[]).filter((f) =>
      input.mode === "contradictions" ? ["contradiction", "date", "numerical", "unit", "logic"].includes(f.category) : input.mode === "missing" ? f.category === "missing_information" || f.question : f.review?.decision !== "rejected",
    );

    // Excerpts: the selection, else blocks cited by relevant findings, else word overlap, else the opening blocks.
    const valid = new Set(blocks.map((b) => b.id));
    let ids = (input.blockIds ?? []).filter((id) => valid.has(id)).slice(0, 8);
    if (!ids.length && ["contradictions", "missing"].includes(input.mode)) ids = relevantFindings.flatMap((f) => (f.evidence ?? []).map((e: { blockId: string }) => e.blockId)).slice(0, 10);
    if (!ids.length && input.mode !== "summary") ids = pickBlocks(ctx.blocks, `${input.message} ${(input.history ?? []).slice(-2).map((h) => h.content).join(" ")}`);
    if (!ids.length || input.mode === "summary" || input.mode === "improve") ids = [...ids, ...ctx.blocks.map((b) => b.id)];
    const excerpts = relevantBlocks(ctx, ids, input.mode === "summary" || input.mode === "improve" ? 6000 : 4000);
    const shownRefs = new Set([...excerpts.matchAll(/^\[(B\d+)\]/gm)].map((m) => m[1]));
    const coverage = `${shownRefs.size} of ${ctx.blocks.length} blocks`;

    const factLines = (facts as Record<string, any>[])
      .slice(0, 30)
      .map((f) => `- ${clean(f.text, 160)}${f.value !== undefined && f.value !== null ? ` = ${f.value}${f.unit ? ` ${f.unit}` : ""}` : ""}`)
      .join("\n");
    const findingLines = relevantFindings
      .slice(0, 12)
      .map((f) => `- [${f.category}] ${clean(f.title, 140)}: ${clean(f.explanation, 220)}${f.question ? ` Question: ${clean(f.question, 160)}` : ""}${f.review?.decision ? ` (reviewer: ${f.review.decision})` : ""}`)
      .join("\n");
    // Bounded conversation memory: the last 6 turns, 500 characters each, as plain context.
    const history = (input.history ?? [])
      .slice(-6)
      .map((h) => `${h.role === "user" ? "User" : "Assistant"}: ${clean(h.content, 500)}`)
      .join("\n");
    const user =
      (history ? `Previous conversation (context only):\n<src>\n${history}\n</src>\n` : "") +
      `Document: "${clean((doc as { title: string }).title, 120)}" (version ${version}). Excerpts shown: ${coverage}.\n` +
      `<doc>\n${excerpts}\n</doc>\n` +
      (factLines ? `Validated facts from the latest analysis${run && run.documentVersion !== version ? ` (version ${run.documentVersion}, may be outdated)` : ""}:\n<src>\n${factLines}\n</src>\n` : "") +
      (findingLines ? `Findings:\n<src>\n${findingLines}\n</src>\n` : "") +
      `Task (${input.mode}): ${INSTRUCTIONS[input.mode]}\nUser request: ${clean(input.message, 1500)}\n` +
      `Reply JSON: ${SCHEMA}. Only include "summary" for summary requests and "questions" for missing-information requests.`;

    let result;
    try {
      result = await this.manager.generate(
        "groq",
        {
          messages: [
            { role: "system", content: `You are DocPulse, a concise document assistant. Answer in the user's language. ${GUARD}` },
            { role: "user", content: user },
          ],
          json: true,
          maxTokens: input.mode === "summary" || input.mode === "improve" ? 1400 : 900,
          timeoutMs: env.AGENT_TIMEOUT_MS,
        },
        { fallback: true },
      );
    } catch (e) {
      const err = normalizeError(e);
      logger.warn({ code: err.code }, "assistant_failed");
      throw err;
    }
    const parsed = assistantOutput.safeParse(result.json ?? parseJson(result.text));
    if (!parsed.success) throw new AppError("INVALID_AGENT_OUTPUT", "The assistant's reply could not be read. Try again.", 502);
    const out = parsed.data;

    // Every citation and edit is checked against the real blocks; anything unverifiable is dropped and counted.
    let dropped = 0;
    const citations = out.cites.map((c) => verifyEvidence(ctx, c.ref, c.q)).filter((e) => e ?? (dropped++, false));
    const edits = out.edits
      .map((e) => {
        const b = ctx.byRef.get(e.ref.trim().toUpperCase());
        const original = e.original.replace(/(…|\.\.\.)$/, "").trim();
        if (!b || !original || !e.proposed.trim() || original === e.proposed.trim() || b.text.split(original).length !== 2) return (dropped++, null);
        return { blockId: b.id, label: b.source.label, original, proposed: e.proposed.trim(), reason: e.why || INSTRUCTIONS[input.mode].split(".")[0] };
      })
      .filter(Boolean);
    // Inline refs [B3] become block ids the UI can link to.
    const refs = Object.fromEntries([...ctx.refOf.entries()].map(([id, ref]) => [ref, id]));
    const summary = input.mode === "summary" && out.summary?.purpose ? out.summary : null;
    if (summary) await SummaryNoteModel.create({ documentId, version, data: summary, provider: result.provider, model: result.model }).catch(() => undefined);
    return {
      answer: out.answer || (summary ? summary.purpose : "No answer was produced."),
      citations,
      edits,
      questions: input.mode === "missing" ? out.questions : [],
      summary,
      refs: Object.fromEntries(Object.entries(refs).filter(([ref]) => out.answer.includes(`[${ref}]`))),
      context: { version, blocks: shownRefs.size, totalBlocks: ctx.blocks.length, facts: (facts as unknown[]).length, findings: relevantFindings.length, analysisVersion: run?.documentVersion ?? null },
      provider: result.provider,
      model: result.model,
      cached: !!result.cached,
      dropped,
    };
  }

  async summaries(documentId: string) {
    if (!isId(documentId)) throw new AppError("NOT_FOUND", "Document not found.", 404);
    if (!await DocumentModel.exists({ _id: documentId, workspaceId: workspaceId() })) throw new AppError("NOT_FOUND", "Document not found.", 404);
    const items = await SummaryNoteModel.find({ documentId }).sort({ createdAt: -1 }).limit(5).lean();
    return { items: items.map(({ _id, __v, documentId: _d, ...r }) => ({ id: String(_id), ...r })) };
  }
}

export const assistant = new AssistantService();
