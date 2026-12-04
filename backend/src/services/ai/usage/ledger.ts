import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { backendRoot, env } from "../../../config/env.js";
import { AppError } from "../../../utils/errors.js";
import type { ServiceId, ServiceHealth } from "../../../types/ai.js";
import { mongoose } from "../../../config/database.js";
import { logger } from "../../../utils/logger.js";
interface Counter {
  requests: number;
  tokens: number;
  successes: number;
  failures: number;
  chargedTokens?: number;
}
interface State {
  days: Record<string, Record<string, Counter>>;
  months: Record<string, number>;
  lastAttempts: Record<string, number>;
  health: Record<string, ServiceHealth>;
  providerCooldowns?: Record<string, number>;
}
export class UsageLedger {
  private state: State;
  private file: string;
  private persistentReady = !process.env.RENDER;
  private pending: Promise<unknown> = Promise.resolve();
  constructor(directory = join(backendRoot, ".data")) {
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, "usage.json");
    this.state = existsSync(this.file)
      ? JSON.parse(readFileSync(this.file, "utf8"))
      : { days: {}, months: {}, lastAttempts: {}, health: {} };
    if (
      !this.state.days ||
      !this.state.months ||
      !this.state.lastAttempts ||
      !this.state.health
    )
      throw new Error(
        "Usage ledger invalid. Restore it before making requests.",
      );
  }
  private persist() {
    if (process.env.RENDER) return;
    const file = this.file + ".tmp";
    writeFileSync(file, JSON.stringify(this.state), { mode: 0o600 });
    renameSync(file, this.file);
  }
  async loadPersistent() {
    if (!process.env.RENDER) return;
    this.persistentReady = false;
    if (!mongoose.connection.db) throw new AppError("USAGE_LEDGER_UNAVAILABLE", "AI usage protection is unavailable.", 503);
    const collection = mongoose.connection.db.collection("usage_ledger");
    await collection.updateOne({ _id: "main" as never }, { $setOnInsert: this.state }, { upsert: true });
    const indexes = await collection.listIndexes().toArray();
    if (!indexes.some((index) => index.name === "_id_" && index.key?._id === 1))
      throw new Error("Usage ledger requires the MongoDB unique _id index.");
    const saved = await collection.findOne({ _id: "main" as never });
    if (!saved?.days || !saved.months || !saved.lastAttempts || !saved.health)
      throw new Error("Persistent usage ledger is incomplete.");
    const { _id: _unused, ...state } = saved;
    this.state = state as unknown as State;
    // Existing ledgers predate conservative token charging. Initialize only
    // today's missing fields from the already recorded actual token count.
    for (const [service, counter] of Object.entries(this.state.days[this.day()] ?? {})) {
      if (counter.chargedTokens !== undefined) continue;
      const field = `days.${this.day()}.${service}.chargedTokens`;
      await collection.updateOne({ _id: "main" as never, [field]: { $exists: false } }, { $set: { [field]: counter.tokens } });
      counter.chargedTokens = counter.tokens;
    }
    this.persistentReady = true;
    logger.info({ event: "usage_ledger_ready", index: "_id_" });
  }
  async flush() { await this.pending; }
  private requirePersistent() {
    if (!this.persistentReady || (process.env.RENDER && mongoose.connection.readyState !== 1))
      throw new AppError("USAGE_LEDGER_UNAVAILABLE", "AI usage protection is unavailable.", 503);
  }
  private collection() {
    this.requirePersistent();
    return mongoose.connection.db!.collection("usage_ledger");
  }
  private day() {
    return new Date().toISOString().slice(0, 10);
  }
  private month() {
    return this.day().slice(0, 7);
  }
  counter(service: ServiceId) {
    return (
      this.state.days[this.day()]?.[service] ?? {
        requests: 0,
        tokens: 0,
        successes: 0,
        failures: 0,
      }
    );
  }
  limits(service: ServiceId) {
    if (service === "gemini") return { requests: env.GEMINI_DAILY_REQUEST_LIMIT, tokens: env.GEMINI_DAILY_TOKEN_LIMIT, source: "local safety budget; check AI Studio for project quota" };
    if (service === "groq") return { requests: env.GROQ_DAILY_REQUEST_LIMIT, tokens: env.GROQ_DAILY_TOKEN_LIMIT, source: "Groq free model allowance" };
    if (service === "openrouter") return { requests: env.OPENROUTER_DAILY_REQUEST_LIMIT, tokens: env.OPENROUTER_DAILY_TOKEN_LIMIT, source: "OpenRouter free model allowance" };
    return { requests: env.AI_DAILY_REQUEST_LIMIT, tokens: 0, source: "local research budget" };
  }
  providerCooldown(service: ServiceId) { return Math.max(0, (this.state.providerCooldowns?.[service] ?? 0) - Date.now()); }
  pauseProvider(service: ServiceId, until: number) {
    (this.state.providerCooldowns ??= {})[service] = Math.max(until, this.state.providerCooldowns?.[service] ?? 0);
    if (process.env.RENDER) return this.collection().updateOne(
      { _id: "main" as never }, { $max: { [`providerCooldowns.${service}`]: until } },
    ).then(() => undefined).catch((error: Error) => {
      this.persistentReady = false;
      logger.warn({ event: "usage_cooldown_write_failed", category: error.name });
      throw new AppError("USAGE_LEDGER_UNAVAILABLE", "AI usage protection is unavailable.", 503);
    });
    this.persist();
  }
  cooldown(service: ServiceId) {
    this.requirePersistent();
    if (process.env.RENDER) return this.cooldownPersistent(service);
    const remaining =
      env.TEST_COOLDOWN_MS -
      (Date.now() - (this.state.lastAttempts[service] ?? 0));
    if (remaining > 0)
      throw new AppError(
        "TEST_COOLDOWN",
        `Please wait ${Math.ceil(remaining / 1000)} seconds before another connection test.`,
        429,
        "rate_limited",
      );
    this.state.lastAttempts[service] = Date.now();
    this.persist();
  }
  private async cooldownPersistent(service: ServiceId) {
    const now = Date.now();
    const field = `lastAttempts.${service}`;
    try {
      const result = await this.collection().updateOne(
        { _id: "main" as never, $expr: { $lte: [{ $ifNull: [`$${field}`, 0] }, now - env.TEST_COOLDOWN_MS] } },
        { $set: { [field]: now } },
      );
      if (!result.modifiedCount)
        throw new AppError("TEST_COOLDOWN", "Please wait before another connection test.", 429, "rate_limited");
      this.state.lastAttempts[service] = now;
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.persistentReady = false;
      logger.warn({ event: "usage_cooldown_write_failed", category: (error as Error).name });
      throw new AppError("USAGE_LEDGER_UNAVAILABLE", "AI usage protection is unavailable.", 503);
    }
  }
  reserve(service: ServiceId, estimatedTokens = 0) {
    this.requirePersistent();
    if (process.env.RENDER) return this.reservePersistent(service, estimatedTokens);
    const count = this.counter(service);
    const limits = this.limits(service);
    const remaining = this.providerCooldown(service);
    if (remaining > 0) throw new AppError("PROVIDER_COOLDOWN", `Provider requested a cooldown; retry in ${Math.ceil(remaining / 1000)} seconds.`, 429, "rate_limited");
    if (count.requests >= limits.requests)
      throw new AppError(
        "LOCAL_DAILY_LIMIT",
        `Local ${service} daily request budget reached; this is an application limit, not a provider response.`,
        429,
        "quota_exceeded",
      );
    if (limits.tokens > 0 && count.tokens + estimatedTokens > limits.tokens)
      throw new AppError("LOCAL_TOKEN_LIMIT", `Local ${service} daily token budget reached; this is an application limit, not a provider response.`, 429, "quota_exceeded");
    if (
      service === "tavily" &&
      this.credits() >= env.TAVILY_MONTHLY_CREDIT_LIMIT
    )
      throw new AppError(
        "LOCAL_CREDIT_LIMIT",
        "Local monthly research credit budget reached.",
        429,
        "quota_exceeded",
      );
    const days = Object.keys(this.state.days).sort();
    while (days.length > 365) delete this.state.days[days.shift()!];
    (this.state.days[this.day()] ??= {})[service] = {
      ...count,
      requests: count.requests + 1,
    };
    if (service === "tavily")
      this.state.months[this.month()] = this.credits() + 1;
    this.persist();
  }
  private async reservePersistent(service: ServiceId, estimatedTokens: number) {
    const limits = this.limits(service);
    const day = this.day();
    const path = `days.${day}.${service}`;
    const charge = Math.max(0, Math.ceil(estimatedTokens));
    const conditions: Record<string, unknown>[] = [
      { $lt: [{ $ifNull: [`$${path}.requests`, 0] }, limits.requests] },
      { $lte: [{ $ifNull: [`$providerCooldowns.${service}`, 0] }, Date.now()] },
    ];
    if (limits.tokens > 0) conditions.push({ $lte: [{ $add: [{ $ifNull: [`$${path}.chargedTokens`, 0] }, charge] }, limits.tokens] });
    if (service === "tavily") conditions.push({ $lt: [{ $ifNull: [`$months.${this.month()}`, 0] }, env.TAVILY_MONTHLY_CREDIT_LIMIT] });
    const increment: Record<string, number> = { [`${path}.requests`]: 1, [`${path}.chargedTokens`]: charge };
    if (service === "tavily") increment[`months.${this.month()}`] = 1;
    try {
      const result = await this.collection().updateOne(
        { _id: "main" as never, $expr: { $and: conditions } },
        { $inc: increment },
      );
      if (!result.modifiedCount) {
        const saved = await this.collection().findOne({ _id: "main" as never });
        if (saved) {
          const { _id: _unused, ...state } = saved;
          this.state = state as unknown as State;
        }
        if (this.providerCooldown(service) > 0) throw new AppError("PROVIDER_COOLDOWN", "Provider requested a cooldown.", 429, "rate_limited");
        if (this.counter(service).requests >= limits.requests) throw new AppError("LOCAL_DAILY_LIMIT", `Local ${service} daily request budget reached.`, 429, "quota_exceeded");
        if (limits.tokens > 0 && (this.counter(service).chargedTokens ?? this.counter(service).tokens) + charge > limits.tokens)
          throw new AppError("LOCAL_TOKEN_LIMIT", `Local ${service} daily token budget reached.`, 429, "quota_exceeded");
        if (service === "tavily" && this.credits() >= env.TAVILY_MONTHLY_CREDIT_LIMIT)
          throw new AppError("LOCAL_CREDIT_LIMIT", "Local monthly research credit budget reached.", 429, "quota_exceeded");
        throw new Error("Atomic usage reservation was not confirmed.");
      }
      const previous = this.counter(service);
      (this.state.days[day] ??= {})[service] = { ...previous, requests: previous.requests + 1, chargedTokens: (previous.chargedTokens ?? previous.tokens) + charge };
      if (service === "tavily") this.state.months[this.month()] = this.credits() + 1;
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.persistentReady = false;
      logger.warn({ event: "usage_reservation_failed", category: (error as Error).name });
      throw new AppError("USAGE_LEDGER_UNAVAILABLE", "AI usage protection is unavailable.", 503);
    }
  }
  finish(service: ServiceId, success: boolean, tokens = 0) {
    const c = this.counter(service);
    c.tokens += tokens;
    if (success) c.successes++;
    else c.failures++;
    if (process.env.RENDER) return this.collection().updateOne(
      { _id: "main" as never },
      { $inc: { [`days.${this.day()}.${service}.tokens`]: tokens, [`days.${this.day()}.${service}.${success ? "successes" : "failures"}`]: 1 } },
    ).then(() => undefined).catch((error: Error) => {
      this.persistentReady = false;
      logger.warn({ event: "usage_finish_write_failed", category: error.name });
    });
    this.persist();
  }
  health(service: ServiceId, value: ServiceHealth) {
    this.state.health[service] = value;
    if (process.env.RENDER && this.persistentReady && mongoose.connection.readyState === 1) {
      this.pending = this.pending.then(() => this.collection().updateOne(
        { _id: "main" as never }, { $set: { [`health.${service}`]: value } },
      )).catch((error: Error) => logger.warn({ event: "usage_health_write_failed", category: error.name }));
      return;
    }
    this.persist();
  }
  previousHealth(service: ServiceId) {
    return this.state.health[service];
  }
  credits() {
    return this.state.months[this.month()] ?? 0;
  }
  summary() {
    const services = Object.fromEntries(
      (["gemini", "groq", "openrouter", "tavily"] as ServiceId[]).map((s) => [
        s,
        this.counter(s),
      ]),
    );
    return {
      date: this.day(),
      dailyLimit: env.AI_DAILY_REQUEST_LIMIT,
      limits: Object.fromEntries((["gemini", "groq", "openrouter"] as ServiceId[]).map((s) => [s, { ...this.limits(s), cooldownUntil: this.state.providerCooldowns?.[s] ?? null }])),
      services,
      totalRequests: Object.values(this.state.days).reduce(
        (sum, day) =>
          sum +
          Object.entries(day)
            .filter(([s]) => s !== "tavily")
            .reduce((n, [, c]) => n + c.requests, 0),
        0,
      ),
      research: {
        credits: this.credits(),
        monthlyLimit: env.TAVILY_MONTHLY_CREDIT_LIMIT,
        month: this.month(),
      },
      storage: process.env.RENDER ? "MongoDB persistent ledger" : "local durable ledger; single backend process",
    };
  }
}
