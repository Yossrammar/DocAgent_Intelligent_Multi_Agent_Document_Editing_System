import type { HealthState } from "../types/ai.js";
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 503,
    public state: HealthState = "service_unavailable",
    public retryable = false,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}
export function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const e = error as {
    status?: number;
    code?: number;
    message?: string;
    name?: string;
    headers?: Headers | Record<string, string>;
    retryAfterMs?: number;
  };
  const status = e?.status ?? e?.code;
  const detail = (e?.message ?? "").toLowerCase();
  const header = (name: string) => e?.headers instanceof Headers ? e.headers.get(name) : e?.headers?.[name] ?? e?.headers?.[name.toLowerCase()];
  const rawRetry = header("retry-after");
  const reset = header("x-ratelimit-reset-requests") ?? header("x-ratelimit-reset-tokens");
  const duration = (raw: string | null | undefined) => {
    if (!raw) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw) * 1000;
    const date = Date.parse(raw);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
    const parts = [...raw.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)];
    return parts.length ? parts.reduce((n, x) => n + Number(x[1]) * ({ h: 3600000, m: 60000, s: 1000, ms: 1 }[x[2]] ?? 0), 0) : undefined;
  };
  const retryAfterMs = e?.retryAfterMs ?? duration(rawRetry) ?? duration(reset);
  if (
    status === 401 ||
    status === 403 ||
    /api.key.not.valid|invalid.api.key/.test(detail)
  )
    return new AppError(
      "AUTHENTICATION_FAILED",
      "Provider rejected the credential or project permissions.",
      502,
      "authentication_failed",
    );
  if (
    status === 402 ||
    status === 432 ||
    /insufficient.quota|credit.balance|quota.*(exceed|exhaust)|limit: 0/.test(
      detail,
    )
  )
    return new AppError(
      "QUOTA_EXCEEDED",
      "Provider reported that its quota or credit allowance is exhausted.",
      429,
      "quota_exceeded",
      false,
      retryAfterMs,
    );
  if (status === 429)
    return new AppError(
      "RATE_LIMITED",
      "Provider returned HTTP 429. Wait for its retry time or use another approved free provider.",
      429,
      "rate_limited",
      false,
      retryAfterMs,
    );
  if (
    status === 504 ||
    e?.name === "AbortError" ||
    e?.name === "TimeoutError" ||
    /timeout|aborted|deadline/.test(detail)
  )
    return new AppError(
      "TIMEOUT",
      "Provider request timed out or was cancelled.",
      504,
    );
  if (status === 404)
    return new AppError(
      "MODEL_UNAVAILABLE",
      "Approved model is unavailable for this account. No paid model was selected.",
      503,
    );
  return new AppError(
    "SERVICE_UNAVAILABLE",
    "External service unavailable. Check connectivity and provider status.",
    503,
    "service_unavailable",
    typeof status === "number" && status >= 500,
  );
}
