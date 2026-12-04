import { mongoose } from "../../config/database.js";

const { Schema } = mongoose;
const Mixed = Schema.Types.Mixed;

/** One analysis of one exact document version. */
const AnalysisRunSchema = new Schema(
  {
    workspaceId: { type: String, default: "local", index: true },
    documentId: { type: Schema.Types.ObjectId, required: true, index: true },
    documentTitle: String,
    documentVersion: { type: Number, required: true },
    contentHash: { type: String, required: true },
    cacheKey: { type: String, required: true, index: true },
    mode: { type: String, enum: ["quick", "deep", "targeted"], required: true },
    tasks: [String],
    research: { type: Boolean, default: false },
    status: { type: String, enum: ["queued", "running", "completed", "partial", "failed", "cancelled"], default: "queued", index: true },
    stage: String,
    message: String,
    progress: { done: Number, total: Number },
    outdated: { type: Boolean, default: false, index: true },
    coverage: Mixed,
    budget: Mixed,
    quality: Mixed,
    /** Validated calculation and date-order structures (consistent or not), reused by the Digital Twin. */
    structures: Mixed,
    error: { code: String, message: String },
    attempts: { type: Number, default: 1 },
    startedAt: Date,
    completedAt: Date,
    durationMs: Number,
  },
  { timestamps: true },
);
AnalysisRunSchema.index({ documentId: 1, createdAt: -1 });

/** One agent's execution inside a run (several agents may share one LLM request). */
const AgentExecutionSchema = new Schema(
  {
    runId: { type: Schema.Types.ObjectId, required: true, index: true },
    documentId: { type: Schema.Types.ObjectId, required: true },
    agent: { type: String, required: true },
    status: { type: String, enum: ["pending", "running", "completed", "failed", "skipped", "cancelled"], default: "pending" },
    provider: String,
    model: String,
    requests: { type: Number, default: 0 },
    sharedRequest: String,
    cached: Boolean,
    usage: { inputTokens: Number, outputTokens: Number, totalTokens: Number },
    findings: { type: Number, default: 0 },
    note: String,
    error: { code: String, message: String },
    startedAt: Date,
    completedAt: Date,
    durationMs: Number,
  },
  { timestamps: true },
);
AgentExecutionSchema.index({ agent: 1, createdAt: -1 });

const FindingSchema = new Schema(
  {
    runId: { type: Schema.Types.ObjectId, required: true, index: true },
    documentId: { type: Schema.Types.ObjectId, required: true, index: true },
    documentVersion: Number,
    fid: { type: String, required: true },
    agents: [String],
    category: { type: String, required: true },
    severity: { type: String, enum: ["info", "low", "medium", "high", "critical"], required: true },
    title: String,
    explanation: String,
    evidence: [{ _id: false, blockId: String, quote: String, label: String }],
    original: String,
    proposed: String,
    resolution: String,
    question: String,
    calculation: Mixed,
    verification: Mixed,
    research: Mixed,
    disagreement: Mixed,
    status: { type: String, enum: ["open", "confirmed", "disputed", "dismissed"], default: "open" },
    /** Human decision (Phase 5 review workflow): accepted | rejected | resolved | answered. */
    review: { decision: String, note: String, at: Date, proposalIds: [String], appliedVersion: Number },
  },
  { timestamps: true },
);
FindingSchema.index({ runId: 1, fid: 1 }, { unique: true });

const FactSchema = new Schema(
  {
    runId: { type: Schema.Types.ObjectId, required: true, index: true },
    documentId: { type: Schema.Types.ObjectId, required: true },
    fid: String,
    type: String,
    text: String,
    value: Mixed,
    unit: String,
    date: String,
    subject: String,
    kind: String,
    object: String,
    relation: String,
    publicClaim: Boolean,
    evidence: [{ _id: false, blockId: String, quote: String, label: String }],
  },
  { timestamps: false },
);

const SummarySchema = new Schema(
  {
    runId: { type: Schema.Types.ObjectId, required: true, unique: true },
    documentId: { type: Schema.Types.ObjectId, required: true, index: true },
    summary: String,
    keyPoints: [String],
    actions: [{ _id: false, text: String, priority: String, findingIds: [String] }],
    generatedBy: { provider: String, model: String, deterministic: Boolean },
  },
  { timestamps: true },
);

export const AnalysisRunModel = mongoose.model("AnalysisRun", AnalysisRunSchema);
export const AgentExecutionModel = mongoose.model("AgentExecution", AgentExecutionSchema);
export const DocumentFindingModel = mongoose.model("DocumentFinding", FindingSchema);
export const ExtractedFactModel = mongoose.model("ExtractedFact", FactSchema);
export const AnalysisSummaryModel = mongoose.model("AnalysisSummary", SummarySchema);
