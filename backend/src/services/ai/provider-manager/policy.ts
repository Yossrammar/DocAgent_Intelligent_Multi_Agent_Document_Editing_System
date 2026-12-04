import { env } from "../../../config/env.js";
import { AppError } from "../../../utils/errors.js";
import type { ProviderId, ServiceId } from "../../../types/ai.js";
export const freeModels: Record<ProviderId, readonly string[]> = {
  gemini: [
    "gemini-3.5-flash-lite",
    "gemini-3.6-flash",
    "gemini-2.5-flash-lite",
  ],
  groq: ["openai/gpt-oss-120b"],
  openrouter: ["openrouter/free"],
};
export function assertFreeModel(provider: ProviderId, model: string) {
  if (!freeModels[provider]?.includes(model))
    throw new AppError(
      "MODEL_NOT_APPROVED",
      "Model is not on the explicit free-model allowlist.",
      400,
    );
}
export function billingConfirmed(service: ServiceId) {
  return (
    service === "openrouter" ||
    env[
      `${service.toUpperCase()}_FREE_ACCOUNT_CONFIRMED` as
        | "GEMINI_FREE_ACCOUNT_CONFIRMED"
        | "GROQ_FREE_ACCOUNT_CONFIRMED"
        | "TAVILY_FREE_ACCOUNT_CONFIRMED"
    ]
  );
}
export function assertBilling(service: ServiceId) {
  if (!billingConfirmed(service))
    throw new AppError(
      "FREE_ACCOUNT_CONFIRMATION_REQUIRED",
      "Confirm provider-side free usage in backend configuration before testing.",
      409,
      "configured_not_tested",
    );
}
