import { mongoose } from "../../config/database.js";

const { Schema } = mongoose;

/**
 * A reviewable modification of one block of one document version. Nothing changes the
 * document until a person explicitly applies it (status "applied").
 */
const ProposalSchema = new Schema(
  {
    workspaceId: { type: String, default: "local", index: true },
    documentId: { type: Schema.Types.ObjectId, required: true, index: true },
    baseVersion: { type: Number, required: true },
    blockId: { type: String, required: true },
    kind: { type: String, enum: ["replace", "insert"], required: true },
    original: { type: String, default: "" },
    proposed: { type: String, required: true },
    source: { type: String, enum: ["finding", "assistant", "simulation", "manual"], required: true },
    runId: String,
    fid: String,
    reason: String,
    status: { type: String, enum: ["pending", "applied", "rejected", "stale"], default: "pending", index: true },
    decidedAt: Date,
    appliedVersion: Number,
    note: String,
  },
  { timestamps: true },
);
ProposalSchema.index({ documentId: 1, createdAt: -1 });

/** Basic version history: the text of every saved version and why it changed. */
const RevisionSchema = new Schema(
  {
    documentId: { type: Schema.Types.ObjectId, required: true, index: true },
    version: { type: Number, required: true },
    source: { type: String, enum: ["edit", "proposal", "restore"], required: true },
    note: String,
    proposalIds: [String],
    summary: Schema.Types.Mixed,
    text: { type: String, required: true },
  },
  { timestamps: true },
);
RevisionSchema.index({ documentId: 1, version: 1 }, { unique: true });

export const ProposalModel = mongoose.model("ChangeProposal", ProposalSchema);
export const RevisionModel = mongoose.model("DocumentRevision", RevisionSchema);

/** Structured summaries produced on request by the document assistant (reused by exports). */
const SummaryNoteSchema = new Schema(
  {
    documentId: { type: Schema.Types.ObjectId, required: true, index: true },
    version: Number,
    data: Schema.Types.Mixed,
    provider: String,
    model: String,
  },
  { timestamps: true },
);
export const SummaryNoteModel = mongoose.model("DocumentSummaryNote", SummaryNoteSchema);
