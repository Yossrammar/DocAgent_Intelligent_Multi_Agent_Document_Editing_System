// Live fallback verification. Run with the backend server STOPPED (the usage
// ledger is single-process). The primary provider is replaced by an adapter
// that fails like an upstream 503; the fallback must then return a genuine
// response from a real, allowlisted free provider. Consumes at most one or two
// free requests. Requires `npm run build --workspace backend` first.
import { providers } from "../backend/dist/services/ai/providers/providers.js";
import { AIProviderManager } from "../backend/dist/services/ai/provider-manager/manager.js";
import { UsageLedger } from "../backend/dist/services/ai/usage/ledger.js";
import { mongoose } from "../backend/dist/config/database.js";

const primary = process.argv[2] ?? "gemini";
const failing = {
  ...providers[primary],
  id: primary,
  model: providers[primary].model,
  configured: true,
  capabilities: providers[primary].capabilities,
  async generate() {
    throw Object.assign(new Error("simulated upstream outage"), { status: 503 });
  },
  healthCheck() {
    return this.generate();
  },
};
const manager = new AIProviderManager(
  { ...providers, [primary]: failing },
  new UsageLedger(),
);
const request = {
  messages: [
    { role: "user", content: "Reply with exactly: DocPulse fallback verified." },
  ],
  maxTokens: 128,
};
const report = { primary, primaryFailure: "simulated upstream 503" };
try {
  const result = await manager.generate(primary, request, { fallback: true });
  Object.assign(report, {
    fallbackVerified: result.provider !== primary && !result.cached,
    servedBy: result.provider,
    model: result.model,
    text: result.text.slice(0, 80),
    statuses: manager.status().map((s) => ({ id: s.id, state: s.state })),
  });
} catch (error) {
  Object.assign(report, {
    fallbackVerified: false,
    code: error.code,
    message: error.message,
  });
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
console.log(JSON.stringify(report, null, 2));
