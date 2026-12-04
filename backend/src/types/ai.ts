export type ProviderId = "gemini" | "groq" | "openrouter";
export type ServiceId = ProviderId | "tavily";
export type HealthState =
  | "not_configured"
  | "configured_not_tested"
  | "online"
  | "rate_limited"
  | "quota_exceeded"
  | "authentication_failed"
  | "service_unavailable";
export interface GenerationRequest {
  messages: { role: "system" | "user"; content: string }[];
  model?: string;
  json?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Per-request timeout (agents); defaults to AI_TIMEOUT_MS, capped at 120 s. */
  timeoutMs?: number;
}
export interface GenerationResult {
  provider: ProviderId;
  model: string;
  text: string;
  json?: unknown;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  cached?: boolean;
}
export interface AIProvider {
  id: ProviderId;
  model: string;
  configured: boolean;
  capabilities: {
    text: boolean;
    json: boolean;
    systemMessages: boolean;
    cancellation: boolean;
  };
  generate(request: GenerationRequest): Promise<GenerationResult>;
  healthCheck(signal?: AbortSignal): Promise<GenerationResult>;
}
export interface ServiceHealth {
  state: HealthState;
  lastTestAt?: string;
  message?: string;
  latencyMs?: number;
}
