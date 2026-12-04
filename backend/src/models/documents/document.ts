import { mongoose } from "../../config/database.js";
import { BLOCK_TYPES, DOCUMENT_KINDS, PROCESSING_STATUSES } from "../../types/documents.js";

const { Schema } = mongoose;

const RegionSchema = new Schema({ x0: Number, y0: Number, x1: Number, y1: Number }, { _id: false });
const SourceSchema = new Schema(
  {
    origin: { type: String, required: true },
    page: Number,
    paragraph: Number,
    section: Number,
    blockIndex: Number,
    line: Number,
    region: RegionSchema,
    label: { type: String, required: true },
  },
  { _id: false },
);

/** One structured block. `id` is stable and is what future agents cite. */
export const DocumentBlockSchema = new Schema(
  {
    id: { type: String, required: true },
    type: { type: String, enum: BLOCK_TYPES, required: true },
    text: { type: String, default: "" },
    order: { type: Number, required: true },
    level: Number,
    ordered: Boolean,
    marker: String,
    page: Number,
    parentId: String,
    source: { type: SourceSchema, required: true },
    ocrConfidence: Number,
    table: { rows: [[String]] },
    status: { type: String, enum: ["extracted", "edited", "new"], default: "extracted" },
    originId: String,
  },
  { _id: false },
);

/**
 * Document metadata, processing state and reports. Small and list-friendly;
 * the heavy text lives in DocumentContent. `storageKey` is internal only.
 */
const DocumentSchema = new Schema(
  {
    workspaceId: { type: String, default: "local", index: true },
    title: { type: String, required: true, maxlength: 200 },
    originalName: { type: String, required: true, maxlength: 200 },
    kind: { type: String, enum: DOCUMENT_KINDS, required: true },
    mimeType: { type: String, required: true },
    extension: { type: String, required: true },
    size: { type: Number, required: true },
    checksum: { type: String, required: true },
    storageKey: { type: String, required: true, select: false },
    duplicateOf: { type: Schema.Types.ObjectId, ref: "Document" },
    status: { type: String, enum: PROCESSING_STATUSES, required: true, index: true },
    stageMessage: String,
    progress: { current: Number, total: Number },
    error: { code: String, message: String },
    extractionMethod: String,
    language: { code: String, method: String },
    pageCount: Number,
    pages: [{ _id: false, number: Number, method: String, characters: Number, ocrConfidence: Number, width: Number, height: Number }],
    stats: {
      words: Number,
      characters: Number,
      charactersNoSpaces: Number,
      paragraphs: Number,
      headings: Number,
      listItems: Number,
      tables: Number,
      blocks: Number,
      pages: Number,
      ocrPages: Number,
      readingMinutes: Number,
    },
    warnings: [{ _id: false, code: String, message: String, page: Number }],
    quality: { type: Schema.Types.Mixed },
    metadata: { type: Schema.Types.Mixed, default: {} },
    /** Incremented on every saved edit; used for optimistic concurrency. */
    version: { type: Number, default: 1 },
    attempts: { type: Number, default: 0 },
    processing: { queuedAt: Date, startedAt: Date, completedAt: Date, durationMs: Number },
    editedAt: Date,
  },
  { timestamps: true, versionKey: false, minimize: false },
);
DocumentSchema.index({ workspaceId: 1, checksum: 1 });
DocumentSchema.index({ workspaceId: 1, createdAt: -1 });
DocumentSchema.index({ workspaceId: 1, updatedAt: -1 });

/**
 * Text and blocks. `original*` fields are written once at extraction and are
 * immutable afterwards; edits only touch `current*`. Size is bounded by
 * DOC_MAX_TEXT_CHARS so the record stays far below MongoDB's 16 MB limit.
 */
const DocumentContentSchema = new Schema(
  {
    documentId: { type: Schema.Types.ObjectId, ref: "Document", required: true, unique: true },
    originalText: { type: String, required: true, immutable: true },
    originalBlocks: { type: [DocumentBlockSchema], immutable: true },
    currentText: { type: String, required: true },
    currentBlocks: [DocumentBlockSchema],
    previewHtml: { type: String, immutable: true },
  },
  { timestamps: true, versionKey: false },
);
DocumentContentSchema.pre(["updateOne", "findOneAndUpdate", "updateMany"], function () {
  const update = JSON.stringify(this.getUpdate() ?? {});
  if (/"(originalText|originalBlocks|previewHtml)"/.test(update))
    throw new Error("The original extraction is immutable.");
});

export const DocumentModel = mongoose.model("Document", DocumentSchema);
export const DocumentContentModel = mongoose.model("DocumentContent", DocumentContentSchema);
