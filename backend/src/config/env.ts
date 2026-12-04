import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";
export const backendRoot = fileURLToPath(new URL("../../", import.meta.url));
config({
  path: fileURLToPath(new URL("../../.env", import.meta.url)),
  quiet: true,
});
const bool = (value: boolean) =>
  z
    .enum(["true", "false"])
    .default(String(value) as "true" | "false")
    .transform((v) => v === "true");
const integer = (value: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(value);
const schema = z.object({
  PORT: integer(3000, 1, 65535),
  HOST: z.string().default("0.0.0.0"),
  SESSION_SECRET: z.string().default(""),
  CORS_ORIGIN: z
    .string()
    .default("http://localhost:4200,http://127.0.0.1:4200"),
  MONGODB_URI: z.string().default(""),
  GEMINI_API_KEY: z.string().default(""),
  GROQ_API_KEY: z.string().default(""),
  OPENROUTER_API_KEY: z.string().default(""),
  TAVILY_API_KEY: z.string().default(""),
  AI_FREE_ONLY: z
    .literal("true")
    .default("true")
    .transform(() => true),
  GEMINI_FREE_ACCOUNT_CONFIRMED: bool(false),
  GROQ_FREE_ACCOUNT_CONFIRMED: bool(false),
  TAVILY_FREE_ACCOUNT_CONFIRMED: bool(false),
  GEMINI_MODEL: z.string().default("gemini-3.5-flash-lite"),
  GROQ_MODEL: z.string().default("openai/gpt-oss-120b"),
  OPENROUTER_MODEL: z.string().default("openrouter/free"),
  AI_DAILY_REQUEST_LIMIT: integer(20, 1, 50),
  GEMINI_DAILY_REQUEST_LIMIT: integer(100, 1, 100000),
  GEMINI_DAILY_TOKEN_LIMIT: integer(0, 0, 100000000),
  GROQ_DAILY_REQUEST_LIMIT: integer(1000, 1, 100000),
  GROQ_DAILY_TOKEN_LIMIT: integer(200000, 0, 100000000),
  OPENROUTER_DAILY_REQUEST_LIMIT: integer(50, 1, 100000),
  OPENROUTER_DAILY_TOKEN_LIMIT: integer(0, 0, 100000000),
  AI_TIMEOUT_MS: integer(30000, 1000, 60000),
  AI_MAX_RETRIES: integer(1, 0, 2),
  AI_FALLBACK_ENABLED: bool(true),
  AI_CACHE_TTL_MS: integer(900000, 1000, 3600000),
  AI_CACHE_MAX_ENTRIES: integer(100, 1, 1000),
  TEST_COOLDOWN_MS: integer(60000, 1000, 3600000),
  TAVILY_MONTHLY_CREDIT_LIMIT: integer(1000, 1, 1000),
  // Phase 2 — document ingestion (all local, no external services).
  DOC_STORAGE_DIR: z.string().default(""),
  DOC_MAX_FILE_MB: integer(15, 1, 100),
  DOC_MAX_PAGES: integer(200, 1, 2000),
  DOC_MAX_OCR_PAGES: integer(15, 0, 200),
  DOC_OCR_LANGUAGES: z
    .string()
    .regex(/^(eng|fra)(\+(eng|fra))?$/)
    .default("eng+fra"),
  DOC_OCR_MIN_PAGE_CHARS: integer(25, 0, 10000),
  DOC_MAX_IMAGE_PIXELS: integer(40_000_000, 1_000_000, 100_000_000),
  DOC_MAX_TEXT_CHARS: integer(1_000_000, 1000, 3_000_000),
  DOC_DOCX_MAX_UNCOMPRESSED_MB: integer(100, 5, 500),
  DOC_DOCX_MAX_ENTRIES: integer(3000, 50, 20000),
  DOC_EXTRACTION_TIMEOUT_MS: integer(180000, 5000, 1800000),
  DOC_PROCESSING_CONCURRENCY: integer(2, 1, 8),
  DOC_QUEUE_LIMIT: integer(20, 1, 200),
  // Phase 3 — multi-agent analysis budgets (free tier only).
  AGENT_MAX_REQUESTS_QUICK: integer(3, 2, 10),
  AGENT_MAX_REQUESTS_DEEP: integer(8, 3, 20),
  AGENT_MAX_TOKENS_PER_RUN: integer(60000, 5000, 500000),
  AGENT_CHUNK_CHARS: integer(12000, 2000, 60000),
  AGENT_MAX_CHUNKS: integer(3, 1, 10),
  AGENT_MAX_OUTPUT_TOKENS: integer(3000, 512, 4096),
  AGENT_TIMEOUT_MS: integer(90000, 10000, 120000),
  AGENT_MAX_RESEARCH_QUERIES: integer(2, 0, 5),
});
const parsed = schema.safeParse(process.env);
if (!parsed.success)
  throw new Error(
    `Invalid configuration fields: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
  );
export const env = parsed.data;
export const origins = env.CORS_ORIGIN.split(",").map((v) => v.trim());
