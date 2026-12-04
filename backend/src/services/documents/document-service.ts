import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { mongoose } from "../../config/database.js";
import { DocumentContentModel, DocumentModel } from "../../models/documents/document.js";
import { ProposalModel, RevisionModel, SummaryNoteModel } from "../../models/review/review.js";
import { AppError } from "../../utils/errors.js";
import { logger } from "../../utils/logger.js";
import { emit } from "../realtime.js";
import {
  ACTIVE_STAGES,
  type DocumentBlock,
  type DocumentKind,
  type ProcessingStatus,
} from "../../types/documents.js";
import { DocumentExtractionService } from "./extraction-service.js";
import { sanitizeFileName, validateUpload } from "./file-validation.js";
import { GridFSStorage, LocalFileStorage, type StorageProvider } from "./storage.js";
import {
  computeStats,
  detectLanguage,
  finalizeBlocks,
  normalizeText,
  qualityReport,
  reconcileEdit,
  serializeBlocks,
} from "./structure.js";
import { ocrEngine } from "./ocr/ocr-engine.js";
import { orchestrator } from "../../orchestrator/orchestrator.js";
import { twins } from "../../twin/twin-service.js";
import { openPdf, renderPage } from "./extractors/pdf-common.js";
import { workspaceId } from "../../middleware/anonymous-session.js";

const PAGE_CACHE_ENTRIES = 24;
const MAX_RENDERS = 2;
const MAX_RENDER_WAITERS = 16;

type Lean = Record<string, any>;
export interface ListQuery {
  q?: string;
  kind?: DocumentKind;
  status?: "processing" | "completed" | "failed" | "cancelled";
  sort: "createdAt" | "updatedAt" | "title" | "size";
  order: "asc" | "desc";
  page: number;
  limit: number;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Shape returned by the API: no storage key, no filesystem path. */
export function toPublic(doc: Lean) {
  const { _id, storageKey: _s, workspaceId: _w, ...rest } = doc;
  return { id: String(_id), ...rest, duplicateOf: rest.duplicateOf ? String(rest.duplicateOf) : undefined };
}

export function requireDatabase() {
  if (mongoose.connection.readyState !== 1)
    throw new AppError("DATABASE_UNAVAILABLE", "The document database is unavailable. Check /api/health/database.", 503);
}

function assertId(id: string) {
  if (!mongoose.isValidObjectId(id)) throw new AppError("NOT_FOUND", "Document not found.", 404);
}

export class DocumentService {
  private queue: string[] = [];
  private active = new Map<string, AbortController>();
  private lastEmit = new Map<string, number>();
  private live = new Map<string, { status: ProcessingStatus; message?: string; progress?: { current: number; total: number } }>();
  private recovered = false;

  constructor(
    readonly storage: StorageProvider = process.env.RENDER ? new GridFSStorage() : new LocalFileStorage(),
    private extraction = new DocumentExtractionService(),
  ) {}

  // ---------- realtime ----------
  private publish(id: string, status: ProcessingStatus, extra: Record<string, unknown> = {}) {
    emit("document:status", { id, status, at: new Date().toISOString(), ...extra });
  }
  private async setStage(id: string, status: ProcessingStatus, message: string, set: Record<string, unknown> = {}) {
    this.live.set(id, { status, message });
    await DocumentModel.updateOne({ _id: id, status: { $in: ACTIVE_STAGES } }, { $set: { status, stageMessage: message, ...set }, $unset: { progress: 1 } });
    this.publish(id, status, { message });
  }

  // ---------- creation ----------
  private assertCapacity() {
    if (this.queue.length >= env.DOC_QUEUE_LIMIT)
      throw new AppError("QUEUE_FULL", "Too many documents are waiting to be processed. Try again shortly.", 429, "rate_limited");
  }
  private async assertNotDuplicate(checksum: string, allowDuplicate: boolean) {
    const existing = await DocumentModel.findOne({ workspaceId: workspaceId(), checksum }).sort({ createdAt: 1 }).lean();
    if (existing && !allowDuplicate)
      throw Object.assign(
        new AppError("DUPLICATE_DOCUMENT", "An identical document already exists in this workspace.", 409),
        { details: { duplicate: { id: String(existing._id), title: existing.title, status: existing.status, createdAt: existing.createdAt } } },
      );
    return existing ? existing._id : undefined;
  }
  private async createRecord(data: { buffer: Buffer; title: string; originalName: string; kind: DocumentKind; mimeType: string; extension: string; allowDuplicate: boolean }) {
    requireDatabase();
    this.assertCapacity();
    const checksum = sha256(data.buffer);
    const duplicateOf = await this.assertNotDuplicate(checksum, data.allowDuplicate);
    const storageKey = await this.storage.put(data.buffer, data.extension);
    try {
      const doc = await DocumentModel.create({
        workspaceId: workspaceId(),
        title: data.title,
        originalName: data.originalName,
        kind: data.kind,
        mimeType: data.mimeType,
        extension: data.extension,
        size: data.buffer.length,
        checksum,
        storageKey,
        duplicateOf,
        status: "queued",
        stageMessage: "Waiting for an extraction slot",
        processing: { queuedAt: new Date() },
      });
      this.enqueue(String(doc._id));
      return toPublic(doc.toObject());
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  async createFromUpload(input: { buffer: Buffer; originalName: string; title?: string; allowDuplicate: boolean }) {
    requireDatabase();
    const originalName = sanitizeFileName(input.originalName);
    const file = await validateUpload(input.buffer, originalName);
    const title = (input.title?.trim() || originalName.replace(/\.[^.]+$/, "") || "Untitled document").slice(0, 200);
    return this.createRecord({ buffer: input.buffer, title, originalName, kind: file.kind, mimeType: file.mimeType, extension: file.extension, allowDuplicate: input.allowDuplicate });
  }

  async createFromText(input: { title: string; content: string; allowDuplicate: boolean }) {
    const content = normalizeText(input.content);
    if (!content) throw new AppError("EMPTY_DOCUMENT", "The document contains no text.", 400);
    if (content.length > env.DOC_MAX_TEXT_CHARS)
      throw new AppError("TEXT_TOO_LARGE", `Text is limited to ${env.DOC_MAX_TEXT_CHARS.toLocaleString("en")} characters.`, 413);
    const title = input.title.trim().slice(0, 200);
    return this.createRecord({
      buffer: Buffer.from(content, "utf8"),
      title,
      originalName: `${sanitizeFileName(title).replace(/\.+$/, "") || "document"}.txt`,
      kind: "text_input",
      mimeType: "text/plain",
      extension: "txt",
      allowDuplicate: input.allowDuplicate,
    });
  }

  // ---------- processing ----------
  private enqueue(id: string) {
    this.queue.push(id);
    this.publish(id, "queued", { message: "Waiting for an extraction slot" });
    this.pump();
  }
  private pump() {
    while (this.active.size < env.DOC_PROCESSING_CONCURRENCY && this.queue.length) {
      const id = this.queue.shift() as string;
      const controller = new AbortController();
      this.active.set(id, controller);
      void this.run(id, controller).finally(() => {
        this.active.delete(id);
        this.live.delete(id);
        this.lastEmit.delete(id);
        this.pump();
      });
    }
  }

  private async run(id: string, controller: AbortController) {
    const startedAt = new Date();
    const timeout = AbortSignal.timeout(env.DOC_EXTRACTION_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, timeout]);
    try {
      const doc = await DocumentModel.findOne({ _id: id, status: "queued" }).select("+storageKey").lean();
      if (!doc) return;
      await DocumentModel.updateOne({ _id: id }, { $inc: { attempts: 1 }, $unset: { error: 1 } });
      await this.setStage(id, "extracting", "Extracting content", { "processing.startedAt": startedAt });
      const input = await this.storage.get(doc.storageKey);
      let stage: ProcessingStatus = "extracting";
      // Bound the extraction even if a library call ignores the signal. The
      // rejection is pre-handled so a late timeout can never crash the process.
      let onAbort = () => undefined as void;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      });
      aborted.catch(() => undefined);
      const result = await Promise.race([
        this.extraction.extract(doc.kind, input, {
          signal,
          fileName: doc.originalName,
          progress: (u) => {
            if (u.stage && u.stage !== stage) {
              stage = u.stage;
              void this.setStage(id, u.stage, u.message ?? "Running local OCR");
            }
            const progress = u.total ? { current: u.current ?? 0, total: u.total } : undefined;
            this.live.set(id, { status: stage, message: u.message, progress });
            const now = Date.now();
            if (now - (this.lastEmit.get(id) ?? 0) > 250 || (progress && progress.current === progress.total)) {
              this.lastEmit.set(id, now);
              this.publish(id, stage, { message: u.message, progress });
            }
          },
        }),
        aborted,
      ]).finally(() => signal.removeEventListener("abort", onAbort));
      signal.throwIfAborted();

      await this.setStage(id, "structuring", "Detecting structure and source references");
      const blocks = finalizeBlocks(result.blocks, doc.checksum);
      const text = serializeBlocks(blocks);
      if (text.length > env.DOC_MAX_TEXT_CHARS)
        throw new AppError("TEXT_TOO_LARGE", `Extracted text exceeds ${env.DOC_MAX_TEXT_CHARS.toLocaleString("en")} characters.`, 413);
      const stats = computeStats(blocks, text, result);
      const quality = qualityReport(blocks, result);
      const language = detectLanguage(text);

      await this.setStage(id, "saving", "Saving document");
      signal.throwIfAborted();
      await DocumentContentModel.deleteOne({ documentId: id });
      await DocumentContentModel.create({ documentId: id, originalText: text || " ", originalBlocks: blocks, currentText: text || " ", currentBlocks: blocks, previewHtml: result.previewHtml });
      const completedAt = new Date();
      await DocumentModel.updateOne(
        { _id: id },
        {
          $set: {
            status: "completed",
            stageMessage: quality.readable ? "Extraction completed" : "Completed — no readable text was found",
            extractionMethod: result.method,
            pageCount: result.pageCount,
            pages: result.pages,
            stats,
            warnings: result.warnings.slice(0, 100),
            quality,
            metadata: result.metadata,
            "processing.completedAt": completedAt,
            "processing.durationMs": completedAt.getTime() - startedAt.getTime(),
            ...(language ? { language } : {}),
          },
          $unset: { progress: 1, error: 1, ...(language ? {} : { language: 1 }) },
        },
      );
      this.publish(id, "completed", { message: "Extraction completed", stats, readable: quality.readable });
    } catch (error) {
      const cancelled = controller.signal.aborted;
      const timedOut = !cancelled && timeout.aborted;
      const safe =
        error instanceof AppError && !cancelled && !timedOut
          ? error
          : new AppError(timedOut ? "EXTRACTION_TIMEOUT" : "EXTRACTION_FAILED", timedOut ? `Extraction exceeded ${Math.round(env.DOC_EXTRACTION_TIMEOUT_MS / 1000)} seconds.` : "The file could not be extracted. It may be malformed or unsupported.", 422);
      if (!cancelled && !(error instanceof AppError)) logger.warn({ event: "document_extraction_failed", category: (error as Error)?.name });
      if (timedOut) await ocrEngine.terminate();
      const status = cancelled ? "cancelled" : "failed";
      await DocumentModel.updateOne(
        { _id: id },
        { $set: { status, stageMessage: cancelled ? "Processing cancelled" : safe.message, ...(cancelled ? {} : { error: { code: safe.code, message: safe.message } }) }, $unset: { progress: 1 } },
      ).catch(() => undefined);
      this.publish(id, status, cancelled ? { message: "Processing cancelled" } : { message: safe.message, error: { code: safe.code, message: safe.message } });
    }
  }

  /** Jobs interrupted by a restart are marked failed (never silently resumed). */
  async recoverInterrupted() {
    if (this.recovered || mongoose.connection.readyState !== 1) return;
    this.recovered = true;
    const result = await DocumentModel.updateMany(
      { status: { $in: ACTIVE_STAGES }, _id: { $nin: [...this.active.keys(), ...this.queue] } },
      { $set: { status: "failed", stageMessage: "Processing was interrupted by a server restart.", error: { code: "INTERRUPTED", message: "Processing was interrupted by a server restart. Retry the extraction." } }, $unset: { progress: 1 } },
    );
    if (result.modifiedCount) logger.info({ event: "documents_interrupted", count: result.modifiedCount });
  }

  async shutdown() {
    this.queue = [];
    for (const controller of this.active.values()) controller.abort();
    await ocrEngine.terminate();
  }

  // ---------- queries ----------
  async list(query: ListQuery) {
    requireDatabase();
    const filter: Record<string, unknown> = { workspaceId: workspaceId() };
    if (query.q) {
      const re = new RegExp(escapeRegex(query.q), "i");
      filter.$or = [{ title: re }, { originalName: re }];
    }
    if (query.kind) filter.kind = query.kind;
    if (query.status) filter.status = query.status === "processing" ? { $in: ACTIVE_STAGES } : query.status;
    const [items, total, grouped] = await Promise.all([
      DocumentModel.find(filter)
        .select("-quality -pages -metadata")
        .sort({ [query.sort]: query.order === "asc" ? 1 : -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean(),
      DocumentModel.countDocuments(filter),
      // Library-wide status counts in one aggregation (not affected by filters).
      DocumentModel.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId: workspaceId() } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    ]);
    const counts = { all: 0, completed: 0, processing: 0, failed: 0, cancelled: 0 };
    for (const { _id, n } of grouped) {
      counts.all += n;
      if (_id === "completed" || _id === "failed" || _id === "cancelled") counts[_id] += n;
      else counts.processing += n;
    }
    return { items: items.map((d) => this.withLive(toPublic(d))), total, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(total / query.limit)), counts };
  }
  private withLive<T extends { id: string }>(doc: T) {
    const live = this.live.get(doc.id);
    return live?.progress ? { ...doc, progress: live.progress, stageMessage: live.message ?? (doc as Lean).stageMessage } : doc;
  }
  private async find(id: string) {
    requireDatabase();
    assertId(id);
    const doc = await DocumentModel.findOne({ _id: id, workspaceId: workspaceId() }).lean();
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    return doc;
  }
  async get(id: string) {
    const doc = await this.find(id);
    const content = await DocumentContentModel.findOne({ documentId: id }).select("originalText currentText previewHtml").lean();
    return {
      document: this.withLive(toPublic(doc)),
      content: content ? { originalText: content.originalText, currentText: content.currentText, previewHtml: content.previewHtml ?? null } : null,
    };
  }
  async status(id: string) {
    const doc = await this.find(id);
    const live = this.live.get(id);
    return {
      id,
      status: doc.status,
      message: live?.message ?? doc.stageMessage,
      progress: live?.progress ?? null,
      error: doc.error?.code ? doc.error : null,
      queuePosition: doc.status === "queued" ? this.queue.indexOf(id) + 1 || null : null,
      updatedAt: doc.updatedAt,
    };
  }
  async blocks(id: string, version: "current" | "original") {
    await this.find(id);
    const content = await DocumentContentModel.findOne({ documentId: id }).select(version === "original" ? "originalBlocks" : "currentBlocks").lean();
    if (!content) throw new AppError("NOT_READY", "The document has not been extracted yet.", 409);
    const blocks = (version === "original" ? content.originalBlocks : content.currentBlocks) as DocumentBlock[];
    return { id, version, blocks };
  }
  async original(id: string) {
    requireDatabase();
    assertId(id);
    const doc = await DocumentModel.findOne({ _id: id, workspaceId: workspaceId() }).select("+storageKey").lean();
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    return { data: await this.storage.get(doc.storageKey), kind: doc.kind as DocumentKind, mimeType: doc.mimeType, originalName: doc.originalName };
  }

  // ---------- mutations ----------
  async rename(id: string, title: string) {
    await this.find(id);
    const doc = await DocumentModel.findByIdAndUpdate(id, { $set: { title: title.trim() } }, { new: true }).lean();
    emit("document:updated", { id });
    return toPublic(doc as Lean);
  }

  async saveContent(id: string, input: { baseVersion: number; content?: string; restoreOriginal?: boolean }, meta: { source?: "edit" | "proposal"; note?: string; proposalIds?: string[] } = {}) {
    const doc = await this.find(id);
    if (doc.status !== "completed") throw new AppError("NOT_READY", "Only completed documents can be edited.", 409);
    if (doc.version !== input.baseVersion)
      throw new AppError("VERSION_CONFLICT", "The document changed since it was opened. Reload before saving.", 409);
    const content = await DocumentContentModel.findOne({ documentId: id }).lean();
    if (!content) throw new AppError("NOT_READY", "The document has not been extracted yet.", 409);
    let blocks: DocumentBlock[];
    let text: string;
    if (input.restoreOriginal) {
      blocks = content.originalBlocks as DocumentBlock[];
      text = content.originalText;
    } else {
      const normalized = normalizeText(input.content ?? "");
      if (!normalized) throw new AppError("EMPTY_DOCUMENT", "The document cannot be saved empty.", 400);
      if (normalized.length > env.DOC_MAX_TEXT_CHARS) throw new AppError("TEXT_TOO_LARGE", "The edited text is too large.", 413);
      blocks = reconcileEdit(normalized, content.currentBlocks as DocumentBlock[]);
      text = serializeBlocks(blocks);
    }
    const stats = { ...computeStats(blocks, text), ...(doc.stats?.pages ? { pages: doc.stats.pages } : {}), ocrPages: doc.stats?.ocrPages ?? 0 };
    const language = detectLanguage(text);
    // Optimistic concurrency: the version check is repeated atomically.
    const updated = await DocumentModel.findOneAndUpdate(
      { _id: id, version: input.baseVersion },
      { $set: { stats, editedAt: new Date(), ...(language ? { language } : {}) }, $inc: { version: 1 }, ...(language ? {} : { $unset: { language: 1 } }) },
      { new: true },
    ).lean();
    if (!updated) throw new AppError("VERSION_CONFLICT", "The document changed since it was opened. Reload before saving.", 409);
    await DocumentContentModel.updateOne({ documentId: id }, { $set: { currentText: text, currentBlocks: blocks } });
    const originalIds = new Set((content.originalBlocks as DocumentBlock[]).map((b) => b.id));
    const summary = {
      unchanged: blocks.filter((b) => b.status === "extracted").length,
      edited: blocks.filter((b) => b.status === "edited").length,
      added: blocks.filter((b) => b.status === "new").length,
      removedFromOriginal: [...originalIds].filter((oid) => !blocks.some((b) => b.id === oid)).length,
    };
    await RevisionModel.create({
      documentId: id,
      version: updated.version,
      source: input.restoreOriginal ? "restore" : (meta.source ?? "edit"),
      note: meta.note,
      proposalIds: meta.proposalIds ?? [],
      summary,
      text,
    }).catch((e) => logger.warn({ err: e }, "revision_not_saved"));
    emit("document:updated", { id, version: updated.version });
    await orchestrator.markOutdated(id, updated.version).catch(() => undefined);
    return { document: toPublic(updated), content: { currentText: text }, summary };
  }

  async retry(id: string) {
    const doc = await this.find(id);
    if (!["failed", "cancelled"].includes(doc.status))
      throw new AppError("INVALID_STATE", "Only failed or cancelled documents can be retried.", 409);
    this.assertCapacity();
    await DocumentModel.updateOne({ _id: id }, { $set: { status: "queued", stageMessage: "Waiting for an extraction slot", "processing.queuedAt": new Date() }, $unset: { error: 1, progress: 1 } });
    this.enqueue(id);
    return this.status(id);
  }

  async cancel(id: string) {
    const doc = await this.find(id);
    const queued = this.queue.indexOf(id);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      await DocumentModel.updateOne({ _id: id }, { $set: { status: "cancelled", stageMessage: "Processing cancelled" } });
      this.publish(id, "cancelled", { message: "Processing cancelled" });
    } else if (this.active.has(id)) this.active.get(id)?.abort(new DOMException("Cancelled by user", "AbortError"));
    else if (!ACTIVE_STAGES.includes(doc.status as (typeof ACTIVE_STAGES)[number]))
      throw new AppError("INVALID_STATE", "The document is not being processed.", 409);
    return { id, cancelled: true };
  }

  async remove(id: string) {
    await this.find(id);
    const full = await DocumentModel.findById(id).select("+storageKey").lean();
    const queued = this.queue.indexOf(id);
    if (queued >= 0) this.queue.splice(queued, 1);
    this.active.get(id)?.abort(new DOMException("Document deleted", "AbortError"));
    await DocumentContentModel.deleteOne({ documentId: id });
    await DocumentModel.deleteOne({ _id: id });
    if (full?.storageKey) await this.storage.delete(full.storageKey);
    for (const key of this.pageCache.keys()) if (key.startsWith(`${id}:`)) this.pageCache.delete(key);
    await orchestrator.removeForDocument(id).catch(() => undefined);
    await twins.removeForDocument(id).catch(() => undefined);
    await Promise.all([ProposalModel.deleteMany({ documentId: id }), RevisionModel.deleteMany({ documentId: id }), SummaryNoteModel.deleteMany({ documentId: id })]).catch(() => undefined);
    emit("document:deleted", { id });
  }

  // ---------- PDF page previews ----------
  private pageCache = new Map<string, Buffer>();
  private renders = 0;
  private renderWaiters: (() => void)[] = [];

  /** Renders one page of the immutable original PDF to PNG (bounded concurrency, small LRU cache). */
  async pageImage(id: string, pageNumber: number) {
    requireDatabase();
    assertId(id);
    const doc = await DocumentModel.findOne({ _id: id, workspaceId: workspaceId() }).select("+storageKey kind pageCount").lean();
    if (!doc) throw new AppError("NOT_FOUND", "Document not found.", 404);
    if (doc.kind !== "pdf") throw new AppError("NOT_PDF", "Page previews are only available for PDF documents.", 400);
    if (!doc.pageCount || pageNumber > doc.pageCount) throw new AppError("NOT_FOUND", "Page not found.", 404);
    const key = `${id}:${pageNumber}`;
    const cached = this.pageCache.get(key);
    if (cached) {
      this.pageCache.delete(key);
      this.pageCache.set(key, cached);
      return cached;
    }
    if (this.renders >= MAX_RENDERS) {
      if (this.renderWaiters.length >= MAX_RENDER_WAITERS) throw new AppError("PREVIEW_BUSY", "Too many page previews are being rendered. Try again shortly.", 429, "rate_limited");
      await new Promise<void>((resolve) => this.renderWaiters.push(resolve));
    }
    this.renders++;
    try {
      const pdf = await openPdf(await this.storage.get(doc.storageKey), AbortSignal.timeout(30_000));
      try {
        const page = await pdf.getPage(pageNumber);
        const { png } = await renderPage(page, 1600);
        page.cleanup();
        this.pageCache.set(key, png);
        if (this.pageCache.size > PAGE_CACHE_ENTRIES) this.pageCache.delete(this.pageCache.keys().next().value!);
        return png;
      } finally {
        await pdf.loadingTask.destroy();
      }
    } finally {
      this.renders--;
      this.renderWaiters.shift()?.();
    }
  }
}

export const documents = new DocumentService();
