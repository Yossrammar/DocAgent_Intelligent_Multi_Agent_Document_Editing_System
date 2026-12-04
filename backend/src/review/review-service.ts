// Human validation workflow: reviewable proposals, explicit approval, safe application, history.
import { mongoose } from "../config/database.js";
import { workspaceId } from "../middleware/anonymous-session.js";
import { AnalysisRunModel, DocumentFindingModel } from "../models/analysis/analysis.js";
import { DocumentContentModel, DocumentModel } from "../models/documents/document.js";
import { ProposalModel, RevisionModel } from "../models/review/review.js";
import { documents } from "../services/documents/document-service.js";
import { serializeBlocks } from "../services/documents/structure.js";
import { emit } from "../services/realtime.js";
import type { DocumentBlock } from "../types/documents.js";
import { AppError } from "../utils/errors.js";

const isId = (id: string) => mongoose.isValidObjectId(id) && /^[a-f\d]{24}$/i.test(id);
type Lean = Record<string, any>;

export interface ProposalInput {
  blockId: string;
  kind: "replace" | "insert";
  original?: string;
  proposed: string;
  source: "finding" | "assistant" | "simulation" | "manual";
  runId?: string;
  fid?: string;
  reason?: string;
}

/** Occurrences of a passage in a block (table cells searched one by one). */
function locate(block: DocumentBlock, original: string) {
  const count = (s: string) => (original ? s.split(original).length - 1 : 0);
  if (block.type === "table" && block.table) return block.table.rows.flat().reduce((n, c) => n + count(c), 0);
  return count(block.text);
}
function replaceIn(block: DocumentBlock, original: string, proposed: string): DocumentBlock {
  if (block.type === "table" && block.table) return { ...block, table: { rows: block.table.rows.map((r) => r.map((c) => c.split(original).join(proposed))) } };
  return { ...block, text: block.text.replace(original, proposed) };
}

export function publicProposal(p: Lean) {
  const { _id, __v, workspaceId: _workspaceId, documentId, ...rest } = p;
  return { ...rest, id: String(_id), documentId: String(documentId) };
}

/**
 * Applies proposals to a list of blocks. Each one must target an existing block whose text still
 * contains the original passage exactly once; otherwise it is reported, never guessed.
 */
export function applyToBlocks(blocks: DocumentBlock[], proposals: Pick<ProposalInput, "blockId" | "kind" | "original" | "proposed">[]) {
  let out = [...blocks];
  const problems: { index: number; code: string; message: string }[] = [];
  proposals.forEach((p, index) => {
    const at = out.findIndex((b) => b.id === p.blockId);
    if (at < 0) return problems.push({ index, code: "BLOCK_NOT_FOUND", message: "The targeted passage no longer exists in the current version." });
    const block = out[at];
    if (p.kind === "insert") {
      const text = p.proposed.trim();
      if (!text) return problems.push({ index, code: "EMPTY_PROPOSAL", message: "Nothing to insert." });
      out = [...out.slice(0, at + 1), { ...block, id: `${block.id}_ins${index}`, type: "paragraph", text, table: undefined, status: "new" } as DocumentBlock, ...out.slice(at + 1)];
      return;
    }
    const n = locate(block, p.original ?? "");
    if (n === 0) return problems.push({ index, code: "PASSAGE_CHANGED", message: "The original passage is no longer in this block (the document changed)." });
    if (n > 1) return problems.push({ index, code: "AMBIGUOUS_PASSAGE", message: "The passage occurs several times in the block; edit it manually." });
    out[at] = replaceIn(block, p.original!, p.proposed);
  });
  return { blocks: out, problems };
}

export class ReviewService {
  private async doc(id: string) {
    if (!isId(id)) throw new AppError("NOT_FOUND", "Document not found.", 404);
    const doc = (await DocumentModel.findOne({ _id: id, workspaceId: workspaceId() }).lean()) as Lean | null;
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    return doc;
  }
  private async blocks(id: string) {
    const c = (await DocumentContentModel.findOne({ documentId: id }).select("currentBlocks").lean()) as Lean | null;
    if (!c) throw new AppError("NOT_READY", "The document has not been extracted yet.", 409);
    return c.currentBlocks as DocumentBlock[];
  }

  /** Latest analysis findings with their review state, plus every proposal of the document. */
  async overview(documentId: string) {
    const doc = await this.doc(documentId);
    const run = (await AnalysisRunModel.findOne({ documentId, status: { $in: ["completed", "partial"] } }).sort({ createdAt: -1 }).lean()) as Lean | null;
    const findings = run ? ((await DocumentFindingModel.find({ runId: run._id }).lean()) as Lean[]) : [];
    const proposals = (await ProposalModel.find({ documentId }).sort({ createdAt: -1 }).limit(200).lean()) as Lean[];
    const kind = (f: Lean) =>
      f.category === "missing_information" || f.question ? "missing" : f.original && f.proposed ? "correction" : ["contradiction", "date", "numerical", "unit", "logic"].includes(f.category) ? "contradiction" : "note";
    return {
      document: { id: documentId, version: doc.version, title: doc.title },
      run: run ? { id: String(run._id), status: run.status, documentVersion: run.documentVersion, outdated: run.outdated || run.documentVersion !== doc.version, completedAt: run.completedAt } : null,
      findings: findings.map(({ _id, __v, runId, documentId: _d, ...f }) => ({ ...f, id: f.fid, runId: String(runId), action: kind(f), review: f.review?.decision ? f.review : null })),
      proposals: proposals.map(publicProposal),
    };
  }

  async create(documentId: string, input: ProposalInput) {
    const doc = await this.doc(documentId);
    if (doc.status !== "completed") throw new AppError("NOT_READY", "Only completed documents can be reviewed.", 409);
    const blocks = await this.blocks(documentId);
    const { problems } = applyToBlocks(blocks, [input]);
    if (problems.length) throw new AppError("INVALID_PROPOSAL", problems[0].message, 422);
    if (input.kind === "replace" && input.original === input.proposed) throw new AppError("INVALID_PROPOSAL", "The proposal does not change anything.", 422);
    const p = await ProposalModel.create({ ...input, workspaceId: doc.workspaceId, documentId, baseVersion: doc.version, status: "pending" });
    emit("review:changed", { documentId });
    return publicProposal(p.toObject());
  }

  /** Applies explicitly approved proposals in one new document version (optimistic concurrency). */
  async apply(documentId: string, ids: string[], baseVersion: number) {
    const doc = await this.doc(documentId);
    if (doc.version !== baseVersion) throw new AppError("VERSION_CONFLICT", "The document changed since it was opened. Reload before approving.", 409);
    if (!ids.every(isId)) throw new AppError("NOT_FOUND", "Proposal not found.", 404);
    const proposals = (await ProposalModel.find({ _id: { $in: ids }, documentId }).lean()) as Lean[];
    if (proposals.length !== ids.length) throw new AppError("NOT_FOUND", "Proposal not found.", 404);
    const notPending = proposals.find((p) => p.status !== "pending");
    if (notPending) throw new AppError("PROPOSAL_CLOSED", `This proposal is already ${notPending.status}.`, 409);
    const { blocks, problems } = applyToBlocks(await this.blocks(documentId), proposals as never);
    if (problems.length) {
      const stale = problems.filter((p) => p.code !== "AMBIGUOUS_PASSAGE").map((p) => proposals[p.index]._id);
      if (stale.length) await ProposalModel.updateMany({ _id: { $in: stale } }, { $set: { status: "stale", note: problems[0].message, decidedAt: new Date() } });
      emit("review:changed", { documentId });
      throw new AppError("STALE_PROPOSAL", problems[0].message, 409);
    }
    const saved = await documents.saveContent(
      documentId,
      { baseVersion, content: serializeBlocks(blocks) },
      { source: "proposal", note: proposals.map((p) => p.reason || `${p.source} proposal`).join("; ").slice(0, 300), proposalIds: ids },
    );
    const version = (saved.document as unknown as { version: number }).version;
    await ProposalModel.updateMany({ _id: { $in: ids } }, { $set: { status: "applied", appliedVersion: version, decidedAt: new Date() } });
    for (const p of proposals.filter((x) => x.fid && x.runId && isId(x.runId)))
      await DocumentFindingModel.updateOne(
        { runId: p.runId, fid: p.fid },
        { $set: { "review.decision": p.kind === "insert" ? "answered" : "accepted", "review.at": new Date(), "review.appliedVersion": version }, $addToSet: { "review.proposalIds": String(p._id) } },
      );
    // Other pending proposals were made against an older version; they stay valid only if their passage still matches.
    emit("review:changed", { documentId });
    return { document: saved.document, summary: saved.summary, applied: ids.length };
  }

  async reject(documentId: string, id: string, note?: string) {
    await this.doc(documentId);
    if (!isId(id)) throw new AppError("NOT_FOUND", "Proposal not found.", 404);
    const p = (await ProposalModel.findOneAndUpdate({ _id: id, documentId, status: { $in: ["pending", "stale"] } }, { $set: { status: "rejected", decidedAt: new Date(), ...(note ? { note } : {}) } }, { new: true }).lean()) as Lean | null;
    if (!p) throw new AppError("PROPOSAL_CLOSED", "This proposal can no longer be rejected.", 409);
    emit("review:changed", { documentId });
    return publicProposal(p);
  }

  /** A decision on a finding that needs no text change (not an issue, resolved elsewhere). */
  async decide(documentId: string, runId: string, fid: string, decision: "rejected" | "resolved", note?: string) {
    await this.doc(documentId);
    if (!isId(runId)) throw new AppError("NOT_FOUND", "Finding not found.", 404);
    const f = await DocumentFindingModel.findOneAndUpdate({ runId, fid, documentId }, { $set: { review: { decision, note, at: new Date() } } }, { new: true }).lean();
    if (!f) throw new AppError("NOT_FOUND", "Finding not found.", 404);
    emit("review:changed", { documentId });
    return { id: fid, review: (f as Lean).review };
  }

  async revisions(documentId: string) {
    const doc = await this.doc(documentId);
    const items = (await RevisionModel.find({ documentId }).select("-text").sort({ version: -1 }).limit(100).lean()) as Lean[];
    return {
      current: doc.version,
      items: [
        ...items.map(({ _id, __v, documentId: _d, ...r }) => r),
        // Version 1 is the immutable original extraction.
        { version: 1, source: "import", note: "Original extraction (immutable)", createdAt: doc.createdAt },
      ].filter((r, i, all) => all.findIndex((x) => x.version === r.version) === i),
    };
  }

  /** Statistics for the Health Passport. */
  async decisions(documentId: string) {
    const proposals = (await ProposalModel.find({ documentId }).select("status source").lean()) as Lean[];
    const by = (s: string) => proposals.filter((p) => p.status === s).length;
    return { proposals: proposals.length, applied: by("applied"), rejected: by("rejected"), pending: by("pending"), stale: by("stale") };
  }
}

export const review = new ReviewService();
