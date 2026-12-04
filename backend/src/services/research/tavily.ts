import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError, normalizeError } from "../../utils/errors.js";
import { postJson } from "../ai/providers/providers.js";
import {
  assertBilling,
  billingConfirmed,
} from "../ai/provider-manager/policy.js";
import { AIProviderManager } from "../ai/provider-manager/manager.js";
import { ResponseCache } from "../ai/cache/response-cache.js";
interface SearchResult {
  query: string;
  sources: { title: string; url: string; content: string }[];
  cached: boolean;
}
export class TavilySearchService {
  private busy = false;
  private cache = new ResponseCache<SearchResult>(50, env.AI_CACHE_TTL_MS);
  constructor(private manager: AIProviderManager) {}
  status() {
    return {
      id: "tavily",
      configured: !!env.TAVILY_API_KEY,
      billingConfirmed: billingConfirmed("tavily"),
      ...this.manager.getHealth("tavily", !!env.TAVILY_API_KEY),
      credits: this.manager.ledger.credits(),
      monthlyLimit: env.TAVILY_MONTHLY_CREDIT_LIMIT,
      searchDepth: "basic",
    };
  }
  async search(query: string, signal?: AbortSignal, options: { cooldown?: boolean } = {}): Promise<SearchResult> {
    if (!env.TAVILY_API_KEY)
      throw new AppError(
        "NOT_CONFIGURED",
        "Tavily credential is not configured.",
        503,
        "not_configured",
      );
    assertBilling("tavily");
    const key = createHash("sha256")
      .update(query.trim().toLowerCase())
      .digest("hex");
    const cached = this.cache.get(key);
    if (cached) return { ...cached, cached: true };
    if (this.busy)
      throw new AppError(
        "TEST_IN_PROGRESS",
        "A research request is in progress.",
        429,
        "rate_limited",
      );
    // The cooldown protects manual connection tests; orchestrated analyses use their own query limit.
    if (options.cooldown !== false) await this.manager.ledger.cooldown("tavily");
    await this.manager.ledger.reserve("tavily");
    this.busy = true;
    const start = Date.now();
    try {
      const data = await postJson(
        "https://api.tavily.com/search",
        {
          query,
          search_depth: "basic",
          max_results: 3,
          include_answer: false,
          include_raw_content: false,
          auto_parameters: false,
        },
        { Authorization: `Bearer ${env.TAVILY_API_KEY}` },
        AbortSignal.any([
          AbortSignal.timeout(env.AI_TIMEOUT_MS),
          ...(signal ? [signal] : []),
        ]),
      );
      if (!Array.isArray(data.results) || !data.results.length)
        throw new AppError(
          "EMPTY_RESPONSE",
          "Search returned no verifiable sources.",
          502,
        );
      const result: SearchResult = {
        query,
        sources: data.results
          .filter((r: any) => /^https?:\/\//.test(r.url))
          .map((r: any) => ({
            title: String(r.title),
            url: String(r.url),
            content: String(r.content ?? "").slice(0, 1500),
          })),
        cached: false,
      };
      if (!result.sources.length)
        throw new AppError(
          "EMPTY_RESPONSE",
          "Search returned no valid HTTP sources.",
          502,
        );
      await this.manager.ledger.finish("tavily", true);
      this.manager.recordHealth("tavily", {
        state: "online",
        lastTestAt: new Date().toISOString(),
        message: "Genuine search sources verified.",
        latencyMs: Date.now() - start,
      });
      this.manager.recordUsage("tavily", "basic", "online");
      this.cache.set(key, result);
      return result;
    } catch (error) {
      const e = normalizeError(error);
      await this.manager.ledger.finish("tavily", false);
      this.manager.recordUsage("tavily", "basic", e.code);
      this.manager.recordHealth("tavily", {
        state: e.state,
        lastTestAt: new Date().toISOString(),
        message: e.message,
      });
      throw e;
    } finally {
      this.busy = false;
    }
  }
}
