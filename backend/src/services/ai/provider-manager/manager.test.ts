import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageLedger } from "../usage/ledger.js";
import { ResponseCache } from "../cache/response-cache.js";
import { AIProviderManager } from "./manager.js";
import { assertFreeModel } from "./policy.js";
import { normalizeError, AppError } from "../../../utils/errors.js";
import { env } from "../../../config/env.js";
import type {
  AIProvider,
  ProviderId,
  GenerationRequest,
} from "../../../types/ai.js";
const directories: string[] = [];
function fixture() {
  const path = mkdtempSync(join(tmpdir(), "docpulse-test-"));
  directories.push(path);
  const ledger = new UsageLedger(path);
  const providers = Object.fromEntries(
    (["gemini", "groq", "openrouter"] as ProviderId[]).map((id) => [
      id,
      {
        id,
        model:
          id === "gemini"
            ? "gemini-3.5-flash-lite"
            : id === "groq"
              ? "openai/gpt-oss-120b"
              : "openrouter/free",
        configured: true,
        capabilities: {
          text: true,
          json: true,
          systemMessages: true,
          cancellation: true,
        },
        generate: vi.fn(async () => ({
          provider: id,
          model: "test-free",
          text: "verified",
          usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
        })),
        healthCheck: vi.fn(),
      },
    ]),
  ) as Record<ProviderId, AIProvider>;
  return {
    path,
    ledger,
    providers,
    manager: new AIProviderManager(providers, ledger),
  };
}
const request: GenerationRequest = {
  messages: [{ role: "user", content: "Connection test" }],
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const p of directories.splice(0))
    rmSync(p, { recursive: true, force: true });
});
describe("free-only execution", () => {
  it("rejects paid, unknown and unapproved :free models", () => {
    for (const model of ["gpt-4o", "openrouter/auto", "unknown/model:free"])
      expect(() => assertFreeModel("openrouter", model)).toThrow("allowlist");
    expect(() => assertFreeModel("gemini", "gemini-paid")).toThrow();
  });
  it("does not call a provider for a forbidden model", async () => {
    const f = fixture();
    await expect(
      f.manager.generate("openrouter", { ...request, model: "paid" }),
    ).rejects.toMatchObject({ code: "MODEL_NOT_APPROVED" });
    expect(f.providers.openrouter.generate).not.toHaveBeenCalled();
  });
  it("caches duplicate requests without spending another request", async () => {
    const f = fixture();
    await f.manager.generate("openrouter", request, { test: true });
    expect(
      (await f.manager.generate("openrouter", request, { test: true })).cached,
    ).toBe(true);
    expect(f.ledger.counter("openrouter").requests).toBe(1);
    expect(f.ledger.counter("openrouter").tokens).toBe(4);
  });
  it("persists quotas across restart and fails closed at daily cap", () => {
    const f = fixture();
    for (let i = 0; i < env.OPENROUTER_DAILY_REQUEST_LIMIT; i++)
      f.ledger.reserve("openrouter");
    const restarted = new UsageLedger(f.path);
    expect(() => restarted.reserve("openrouter")).toThrow("daily");
  });
  it("uses separate free-provider budgets without rewriting historical counts", () => {
    const f = fixture();
    for (let i = 0; i < 20; i++) { f.ledger.reserve("gemini"); f.ledger.reserve("groq"); }
    const restarted = new UsageLedger(f.path);
    expect(restarted.counter("gemini").requests).toBe(20);
    expect(restarted.counter("groq").requests).toBe(20);
    expect(restarted.limits("gemini").requests).toBeGreaterThan(20);
    expect(restarted.limits("groq").requests).toBe(1000);
    expect(restarted.limits("openrouter").requests).toBe(50);
    expect(() => restarted.reserve("groq", 200001)).toThrow("token budget");
  });
  it("persists provider retry-after cooldown and distinguishes it from local caps", () => {
    const f = fixture();
    const e = normalizeError({ status: 429, headers: { "retry-after": "3" } });
    expect(e.code).toBe("RATE_LIMITED");
    expect(e.retryAfterMs).toBe(3000);
    f.ledger.pauseProvider("groq", Date.now() + e.retryAfterMs!);
    expect(() => new UsageLedger(f.path).reserve("groq")).toThrow("cooldown");
    expect(f.ledger.counter("groq").requests).toBe(0);
  });
  it("blocks concurrent requests before a second upstream call", async () => {
    const f = fixture();
    let resolve!: (value: any) => void;
    vi.mocked(f.providers.openrouter.generate).mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const first = f.manager.generate("openrouter", request);
    await expect(
      f.manager.generate("openrouter", request),
    ).rejects.toMatchObject({ code: "TEST_IN_PROGRESS" });
    resolve({ provider: "openrouter", model: "openrouter/free", text: "ok" });
    await first;
  });
  it("preserves explicit provider failure instead of silently falling back", async () => {
    const f = fixture();
    vi.mocked(f.providers.openrouter.generate).mockRejectedValue({
      status: 401,
    });
    await expect(
      f.manager.generate("openrouter", request, { test: true }),
    ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    expect(f.providers.groq.generate).not.toHaveBeenCalled();
    expect(f.manager.status().find((s) => s.id === "openrouter")?.state).toBe(
      "authentication_failed",
    );
  });
  it("opens circuit after three failed requests", async () => {
    const f = fixture();
    vi.mocked(f.providers.openrouter.generate).mockRejectedValue(
      new AppError("FAIL", "Unavailable"),
    );
    for (let i = 0; i < 3; i++)
      await expect(f.manager.generate("openrouter", request)).rejects.toThrow();
    await expect(
      f.manager.generate("openrouter", request),
    ).rejects.toMatchObject({ code: "CIRCUIT_OPEN" });
    expect(f.providers.openrouter.generate).toHaveBeenCalledTimes(3);
  });
  it("does not declare a configured provider online before testing", () => {
    const f = fixture();
    expect(
      f.manager.status().every((s) => s.state === "configured_not_tested"),
    ).toBe(true);
  });
  it("falls back only when explicitly requested, while preserving actual provider identity", async () => {
    const f = fixture();
    const previous = env.GEMINI_FREE_ACCOUNT_CONFIRMED;
    env.GEMINI_FREE_ACCOUNT_CONFIRMED = true;
    try {
      vi.mocked(f.providers.openrouter.generate).mockRejectedValue({
        status: 401,
      });
      const r = await f.manager.generate("openrouter", request, {
        fallback: true,
      });
      expect(r.provider).toBe("gemini");
      expect(f.ledger.counter("openrouter").failures).toBe(1);
      expect(f.ledger.counter("gemini").successes).toBe(1);
    } finally {
      env.GEMINI_FREE_ACCOUNT_CONFIRMED = previous;
    }
  });
  it("returns a clear error when every approved free provider is unavailable", async () => {
    const f = fixture();
    const previous = [
      env.GEMINI_FREE_ACCOUNT_CONFIRMED,
      env.GROQ_FREE_ACCOUNT_CONFIRMED,
      env.AI_MAX_RETRIES,
    ] as const;
    env.GEMINI_FREE_ACCOUNT_CONFIRMED = true;
    env.GROQ_FREE_ACCOUNT_CONFIRMED = true;
    env.AI_MAX_RETRIES = 0;
    try {
      for (const id of ["gemini", "groq", "openrouter"] as ProviderId[])
        vi.mocked(f.providers[id].generate).mockRejectedValue({ status: 429 });
      await expect(
        f.manager.generate("groq", request, { fallback: true }),
      ).rejects.toMatchObject({ code: "NO_FREE_PROVIDER", status: 503 });
      for (const id of ["gemini", "groq", "openrouter"] as ProviderId[])
        expect(f.providers[id].generate).toHaveBeenCalledTimes(1);
    } finally {
      [
        env.GEMINI_FREE_ACCOUNT_CONFIRMED,
        env.GROQ_FREE_ACCOUNT_CONFIRMED,
        env.AI_MAX_RETRIES,
      ] = previous;
    }
  });
  it("counts bounded transient retries as separate attempts", async () => {
    const f = fixture();
    const previous = env.AI_MAX_RETRIES;
    env.AI_MAX_RETRIES = 1;
    try {
      vi.mocked(f.providers.openrouter.generate).mockRejectedValueOnce({
        status: 503,
      });
      await f.manager.generate("openrouter", request);
      expect(f.providers.openrouter.generate).toHaveBeenCalledTimes(2);
      expect(f.ledger.counter("openrouter").requests).toBe(2);
      expect(f.ledger.counter("openrouter").failures).toBe(1);
    } finally {
      env.AI_MAX_RETRIES = previous;
    }
  });
  it("does not retry rate limits", async () => {
    const f = fixture();
    vi.mocked(f.providers.openrouter.generate).mockRejectedValue({
      status: 429,
    });
    await expect(
      f.manager.generate("openrouter", request),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(f.providers.openrouter.generate).toHaveBeenCalledTimes(1);
  });
  it("never invokes upstream after caller cancellation", async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(
      f.manager.generate("openrouter", {
        ...request,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(f.providers.openrouter.generate).not.toHaveBeenCalled();
  });
  it("enforces monthly Tavily credit reservations", () => {
    const f = fixture();
    const previous = env.TAVILY_MONTHLY_CREDIT_LIMIT;
    env.TAVILY_MONTHLY_CREDIT_LIMIT = 1;
    try {
      f.ledger.reserve("tavily");
      expect(() => f.ledger.reserve("tavily")).toThrow("monthly");
      expect(new UsageLedger(f.path).credits()).toBe(1);
    } finally {
      env.TAVILY_MONTHLY_CREDIT_LIMIT = previous;
    }
  });
  it("applies cooldown to changed prompts and persists it", () => {
    const f = fixture();
    f.ledger.cooldown("tavily");
    expect(() => new UsageLedger(f.path).cooldown("tavily")).toThrow("wait");
  });
  it("bounds cache entries and expires entries", () => {
    vi.useFakeTimers();
    const cache = new ResponseCache<number>(2, 100);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(2);
    vi.advanceTimersByTime(101);
    expect(cache.get("b")).toBeUndefined();
    vi.useRealTimers();
  });
  it("normalizes auth, rate limit, quota, model and timeout errors safely", () => {
    expect(
      normalizeError({ status: 401, message: "secret" }).message,
    ).not.toContain("secret");
    expect(normalizeError({ status: 429 }).state).toBe("rate_limited");
    expect(normalizeError({ status: 402 }).state).toBe("quota_exceeded");
    expect(normalizeError({ status: 404 }).code).toBe("MODEL_UNAVAILABLE");
    expect(normalizeError({ name: "TimeoutError" }).code).toBe("TIMEOUT");
  });
});
