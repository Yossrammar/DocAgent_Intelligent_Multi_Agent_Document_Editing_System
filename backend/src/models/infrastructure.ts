import { mongoose } from "../config/database.js";
export const ProviderUsage = mongoose.model(
  "ProviderUsage",
  new mongoose.Schema(
    {
      service: { type: String, required: true, index: true },
      model: String,
      at: { type: Date, default: Date.now, index: true },
      outcome: String,
      inputTokens: Number,
      outputTokens: Number,
      totalTokens: Number,
    },
    { versionKey: false },
  ),
);
export const ServiceHealthHistory = mongoose.model(
  "ServiceHealthHistory",
  new mongoose.Schema(
    {
      service: String,
      state: String,
      message: String,
      latencyMs: Number,
      at: { type: Date, default: Date.now, expires: 2592000 },
    },
    { versionKey: false },
  ),
);
