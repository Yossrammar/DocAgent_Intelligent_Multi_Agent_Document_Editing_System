import { mongoose } from "../../config/database.js";
import { EDGE_TYPES, NODE_TYPES, ORIGINS, VERIFICATION } from "../../twin/types.js";

const { Schema } = mongoose;
const Mixed = Schema.Types.Mixed;
const EvidenceSchema = new Schema({ blockId: String, quote: String, label: String }, { _id: false });
const SourceSchema = new Schema(
  { blockId: String, quote: String, label: String, page: Number, passage: String, documentVersion: Number },
  { _id: false },
);

/** One immutable Digital Twin snapshot of one document version, built from one analysis. */
const DigitalTwinSchema = new Schema(
  {
    workspaceId: { type: String, default: "local" },
    documentId: { type: Schema.Types.ObjectId, required: true, index: true },
    documentTitle: String,
    documentVersion: { type: Number, required: true },
    contentHash: { type: String, required: true },
    analysisRunId: { type: Schema.Types.ObjectId, required: true },
    analysisHash: { type: String, required: true },
    cacheKey: { type: String, required: true, index: true },
    version: { type: Number, required: true },
    status: { type: String, enum: ["generating", "completed", "failed"], default: "generating" },
    analysis: Mixed,
    coverage: Mixed,
    statistics: Mixed,
    integrity: Mixed,
    enrichment: Mixed,
    error: { code: String, message: String },
    generatedAt: Date,
    durationMs: Number,
  },
  { timestamps: true },
);
DigitalTwinSchema.index({ documentId: 1, version: -1 }, { unique: true });

const TwinNodeSchema = new Schema(
  {
    twinId: { type: Schema.Types.ObjectId, required: true },
    nodeId: { type: String, required: true },
    type: { type: String, enum: NODE_TYPES, required: true },
    label: { type: String, required: true },
    value: Mixed,
    unit: String,
    normalized: String,
    matchKey: String,
    subject: String,
    aliases: [String],
    sources: [SourceSchema],
    factIds: [String],
    findingIds: [String],
    verification: { type: String, enum: VERIFICATION, default: "source_verified" },
    origin: { type: String, enum: ORIGINS, required: true },
    derivation: String,
    calculation: Mixed,
    search: String,
  },
  { versionKey: false },
);
TwinNodeSchema.index({ twinId: 1, nodeId: 1 }, { unique: true });
TwinNodeSchema.index({ twinId: 1, type: 1 });

const TwinEdgeSchema = new Schema(
  {
    twinId: { type: Schema.Types.ObjectId, required: true },
    edgeId: { type: String, required: true },
    type: { type: String, enum: EDGE_TYPES, required: true },
    source: { type: String, required: true },
    target: { type: String, required: true },
    evidence: [EvidenceSchema],
    findingIds: [String],
    verification: { type: String, enum: VERIFICATION, default: "source_verified" },
    origin: { type: String, enum: ORIGINS, required: true },
    derivation: String,
    calculation: Mixed,
    note: String,
  },
  { versionKey: false },
);
TwinEdgeSchema.index({ twinId: 1, edgeId: 1 }, { unique: true });
TwinEdgeSchema.index({ twinId: 1, source: 1 });
TwinEdgeSchema.index({ twinId: 1, target: 1 });

// Snapshots are immutable once completed: only the generating record may change.
for (const schema of [TwinNodeSchema, TwinEdgeSchema])
  schema.pre(["updateOne", "updateMany", "findOneAndUpdate"], function () {
    throw new Error("Digital Twin snapshots are immutable.");
  });

export const DigitalTwinModel = mongoose.model("DigitalTwin", DigitalTwinSchema);
export const TwinNodeModel = mongoose.model("TwinNode", TwinNodeSchema);
export const TwinEdgeModel = mongoose.model("TwinEdge", TwinEdgeSchema);
