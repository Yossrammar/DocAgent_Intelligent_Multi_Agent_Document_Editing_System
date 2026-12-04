import { GoogleGenAI } from "@google/genai";
import Groq from "groq-sdk";
import { env } from "../../../config/env.js";
import { AppError } from "../../../utils/errors.js";
import type {
  AIProvider,
  ProviderId,
  GenerationRequest,
  GenerationResult,
} from "../../../types/ai.js";
import { assertFreeModel } from "../provider-manager/policy.js";
import { withAbort } from "../../../utils/timeout.js";
export async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const detail = await response.text();
    throw Object.assign(new Error(detail), { status: response.status, headers: response.headers });
  }
  return response.json();
}
export class Provider implements AIProvider {
  capabilities = {
    text: true,
    json: true,
    systemMessages: true,
    cancellation: true,
  };
  constructor(
    public id: ProviderId,
    public model: string,
    private key: string,
  ) {}
  get configured() {
    return !!this.key;
  }
  healthCheck(signal?: AbortSignal) {
    return this.generate({
      messages: [
        {
          role: "user",
          content: "Reply with exactly: DocPulse connection verified.",
        },
      ],
      maxTokens: 128,
      signal,
    });
  }
  async generate(request: GenerationRequest): Promise<GenerationResult> {
    const model = request.model ?? this.model;
    assertFreeModel(this.id, model);
    if (!this.configured)
      throw new AppError(
        "NOT_CONFIGURED",
        "Provider credential is not configured.",
        503,
        "not_configured",
      );
    const timeout = Math.min(request.timeoutMs ?? env.AI_TIMEOUT_MS, 120_000);
    const signal = AbortSignal.any([
      AbortSignal.timeout(timeout),
      ...(request.signal ? [request.signal] : []),
    ]);
    signal.throwIfAborted();
    const maxTokens = Math.min(request.maxTokens ?? 256, 4096);
    let result: GenerationResult;
    if (this.id === "gemini") {
      const sdk = new GoogleGenAI({ apiKey: this.key });
      const response = await withAbort(
        sdk.models.generateContent({
          model,
          contents: request.messages
            .filter((m) => m.role === "user")
            .map((m) => ({ role: "user", parts: [{ text: m.content }] })),
          config: {
            systemInstruction:
              request.messages
                .filter((m) => m.role === "system")
                .map((m) => m.content)
                .join("\n") || undefined,
            maxOutputTokens: maxTokens,
            responseMimeType: request.json ? "application/json" : "text/plain",
            abortSignal: signal,
            httpOptions: {
              timeout,
              retryOptions: { attempts: 1 },
            },
          },
        }),
        signal,
      );
      result = {
        provider: this.id,
        model,
        text: response.text ?? "",
        usage: response.usageMetadata
          ? {
              inputTokens: response.usageMetadata.promptTokenCount ?? 0,
              outputTokens: response.usageMetadata.candidatesTokenCount ?? 0,
              totalTokens: response.usageMetadata.totalTokenCount ?? 0,
            }
          : undefined,
      };
    } else {
      const payload = {
        model,
        messages: request.messages,
        max_tokens: maxTokens,
        ...(request.json
          ? { response_format: { type: "json_object" as const } }
          : {}),
      };
      const response =
        this.id === "groq"
          ? await new Groq({
              apiKey: this.key,
              maxRetries: 0,
              timeout,
            }).chat.completions.create(
              { ...payload, reasoning_effort: "low" },
              { signal },
            )
          : await postJson(
              "https://openrouter.ai/api/v1/chat/completions",
              {
                ...payload,
                provider: { max_price: { prompt: 0, completion: 0 } },
                ...(request.json
                  ? {
                      provider: {
                        require_parameters: true,
                        max_price: { prompt: 0, completion: 0 },
                      },
                    }
                  : {}),
              },
              { Authorization: `Bearer ${this.key}` },
              signal,
            );
      if (response.error)
        throw Object.assign(
          new Error(response.error.message ?? "Provider error"),
          { status: response.error.code },
        );
      result = {
        provider: this.id,
        model: response.model ?? model,
        text: response.choices?.[0]?.message?.content ?? "",
        usage: response.usage
          ? {
              inputTokens: response.usage.prompt_tokens ?? 0,
              outputTokens: response.usage.completion_tokens ?? 0,
              totalTokens: response.usage.total_tokens ?? 0,
            }
          : undefined,
      };
    }
    if (!result.text.trim())
      throw new AppError(
        "EMPTY_RESPONSE",
        "Provider returned no usable text. The connection is not verified.",
        502,
      );
    if (request.json) {
      try {
        result.json = JSON.parse(result.text);
      } catch {
        throw new AppError(
          "INVALID_JSON",
          "Provider returned invalid structured JSON.",
          502,
        );
      }
    }
    return result;
  }
}
export const providers: Record<ProviderId, AIProvider> = {
  gemini: new Provider("gemini", env.GEMINI_MODEL, env.GEMINI_API_KEY),
  groq: new Provider("groq", env.GROQ_MODEL, env.GROQ_API_KEY),
  openrouter: new Provider(
    "openrouter",
    env.OPENROUTER_MODEL,
    env.OPENROUTER_API_KEY,
  ),
};
