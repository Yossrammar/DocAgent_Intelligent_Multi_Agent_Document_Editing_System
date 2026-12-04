import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { env } from "../../../config/env.js";
import { mongoose } from "../../../config/database.js";
import {
  ProviderUsage,
  ServiceHealthHistory,
} from "../../../models/infrastructure.js";
import { AppError, normalizeError } from "../../../utils/errors.js";
import { logger } from "../../../utils/logger.js";
import type {
  AIProvider,
  ProviderId,
  ServiceId,
  ServiceHealth,
  GenerationRequest,
  GenerationResult,
} from "../../../types/ai.js";
import { ResponseCache } from "../cache/response-cache.js";
import { UsageLedger } from "../usage/ledger.js";
import {
  assertFreeModel,
  assertBilling,
  billingConfirmed,
  freeModels,
} from "./policy.js";
export class AIProviderManager {
  private cache = new ResponseCache<GenerationResult>(
    env.AI_CACHE_MAX_ENTRIES,
    env.AI_CACHE_TTL_MS,
  );
  private busy = new Set<string>();
  private circuits = new Map<string, { failures: number; until: number }>();
  private health = new Map<ServiceId, ServiceHealth>();
  constructor(
    private providers: Record<ProviderId, AIProvider>,
    public ledger: UsageLedger,
  ) {}
  status() {
    return Object.values(this.providers).map((p) => {
      const health = this.getHealth(p.id, p.configured);
      const limits = this.ledger.limits(p.id);
      const count = this.ledger.counter(p.id);
      const cooldown = this.ledger.providerCooldown(p.id);
      const localReason = count.requests >= limits.requests ? "request" : limits.tokens > 0 && count.tokens >= limits.tokens ? "token" : null;
      return ({
      id: p.id,
      model: p.model,
      configured: p.configured,
      capabilities: p.capabilities,
      freeModels: freeModels[p.id],
      billingConfirmed: billingConfirmed(p.id),
      ...health,
      ...(p.configured && cooldown ? { state: "rate_limited" as const, message: `Provider cooldown: retry in ${Math.ceil(cooldown / 1000)} seconds. ${health.message}` } :
        p.configured && localReason ? { state: "quota_exceeded" as const, message: `Local application ${localReason} budget reached for today. This is not a provider HTTP 429.` } : {}),
      circuitOpenUntil: this.circuits.get(p.id)?.until || null,
      providerCooldownUntil: this.ledger.providerCooldown(p.id) ? this.ledger.summary().limits[p.id].cooldownUntil : null,
    });
    });
  }
  getHealth(id: ServiceId, configured: boolean): ServiceHealth {
    return (
      this.health.get(id) ?? {
        state: configured ? "configured_not_tested" : "not_configured",
        lastTestAt: this.ledger.previousHealth(id)?.lastTestAt,
        message: configured
          ? "Awaiting a verified connection test."
          : "Add the credential to backend/.env.",
      }
    );
  }
  recordHealth(id: ServiceId, value: ServiceHealth) {
    this.health.set(id, value);
    this.ledger.health(id, value);
    if (mongoose.connection.readyState === 1)
      void ServiceHealthHistory.create({ service: id, ...value }).catch(() =>
        logger.warn({ event: "health_history_write_failed" }),
      );
  }
  recordUsage(
    id: ServiceId,
    model: string,
    outcome: string,
    usage?: GenerationResult["usage"],
  ) {
    if (mongoose.connection.readyState === 1)
      void ProviderUsage.create({
        service: id,
        model,
        outcome,
        ...usage,
      }).catch(() => logger.warn({ event: "usage_history_write_failed" }));
  }
  async generate(
    preferred: ProviderId,
    request: GenerationRequest,
    options: { fallback?: boolean; test?: boolean } = {},
  ): Promise<GenerationResult> {
    const candidates = [
      preferred,
      ...(options.fallback && env.AI_FALLBACK_ENABLED
        ? (Object.keys(this.providers) as ProviderId[]).filter(
            (id) => id !== preferred,
          )
        : []),
    ];
    const failures: { provider: ProviderId; code: string }[] = [];
    for (const id of candidates) {
      try {
        return await this.execute(
          id,
          id === preferred ? request : { ...request, model: undefined },
          options.test ?? false,
        );
      } catch (error) {
        const e = normalizeError(error);
        if (
          !options.fallback ||
          request.signal?.aborted ||
          e.code === "MODEL_NOT_APPROVED"
        )
          throw e;
        failures.push({ provider: id, code: e.code });
      }
    }
    logger.warn({ event: "free_providers_unavailable", failures });
    throw new AppError(
      "NO_FREE_PROVIDER",
      "No approved free provider is currently available. Check provider statuses and limits.",
      503,
    );
  }
  private async execute(
    id: ProviderId,
    request: GenerationRequest,
    test: boolean,
  ) {
    const provider = this.providers[id];
    const model = request.model ?? provider.model;
    assertFreeModel(id, model);
    assertBilling(id);
    if (!provider.configured)
      throw new AppError(
        "NOT_CONFIGURED",
        "Provider credential is not configured.",
        503,
        "not_configured",
      );
    request.signal?.throwIfAborted();
    const key = createHash("sha256")
      .update(
        JSON.stringify({
          id,
          model,
          messages: request.messages,
          json: request.json,
          maxTokens: request.maxTokens,
        }),
      )
      .digest("hex");
    const cached = this.cache.get(key);
    if (cached) return { ...cached, cached: true };
    if (this.busy.has(id))
      throw new AppError(
        "TEST_IN_PROGRESS",
        "A request to this provider is already in progress.",
        429,
        "rate_limited",
      );
    const circuit = this.circuits.get(id);
    if (circuit && circuit.until > Date.now())
      throw new AppError(
        "CIRCUIT_OPEN",
        "Provider temporarily paused after repeated failures. Retry in one minute.",
        503,
      );
    if (test) await this.ledger.cooldown(id);
    this.busy.add(id);
    const start = Date.now();
    try {
      for (let attempt = 0; attempt <= env.AI_MAX_RETRIES; attempt++) {
        await this.ledger.reserve(id, (request.maxTokens ?? 256) + Math.ceil(request.messages.reduce((n, m) => n + m.content.length, 0) / 4));
        try {
          const result = await provider.generate({ ...request, model });
          await this.ledger.finish(id, true, result.usage?.totalTokens);
          this.recordUsage(id, model, "online", result.usage);
          this.recordHealth(id, {
            state: "online",
            lastTestAt: new Date().toISOString(),
            message: "Genuine model response verified.",
            latencyMs: Date.now() - start,
          });
          this.circuits.delete(id);
          this.cache.set(key, result);
          return { ...result, cached: false };
        } catch (error) {
          const e = normalizeError(error);
          await this.ledger.finish(id, false);
          this.recordUsage(id, model, e.code);
          if (["RATE_LIMITED", "QUOTA_EXCEEDED"].includes(e.code))
            await this.ledger.pauseProvider(id, Date.now() + (e.retryAfterMs ?? (e.code === "QUOTA_EXCEEDED" ? 3600000 : 60000)));
          if (
            e.retryable &&
            attempt < env.AI_MAX_RETRIES &&
            !request.signal?.aborted
          ) {
            await delay(500 * 2 ** attempt + Math.random() * 100, undefined, {
              signal: request.signal,
            });
            continue;
          }
          throw e;
        }
      }
      throw new AppError("SERVICE_UNAVAILABLE", "Provider unavailable.");
    } catch (error) {
      const e = normalizeError(error);
      if (["LOCAL_DAILY_LIMIT", "LOCAL_TOKEN_LIMIT", "PROVIDER_COOLDOWN", "TEST_COOLDOWN"].includes(e.code)) throw e;
      this.recordHealth(id, {
        state: e.state,
        lastTestAt: new Date().toISOString(),
        message: e.message,
        latencyMs: Date.now() - start,
      });
      if (!["RATE_LIMITED", "QUOTA_EXCEEDED"].includes(e.code)) {
        const failures = (circuit?.failures ?? 0) + 1;
        this.circuits.set(id, { failures, until: failures >= 3 ? Date.now() + 60000 : 0 });
      }
      throw e;
    } finally {
      this.busy.delete(id);
    }
  }
}
