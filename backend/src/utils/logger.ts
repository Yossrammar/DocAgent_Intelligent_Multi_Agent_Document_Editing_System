import pino from "pino";
import { env } from "../config/env.js";
export function redact(value: string) {
  const secrets = [
    env.GEMINI_API_KEY,
    env.GROQ_API_KEY,
    env.OPENROUTER_API_KEY,
    env.TAVILY_API_KEY,
    env.MONGODB_URI,
  ].filter(Boolean);
  return secrets
    .reduce((s, key) => s.split(key).join("[REDACTED]"), value)
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"']+/gi, "[REDACTED_URI]");
}
export const logger = pino({
  level: "info",
  redact: ["authorization", "apiKey", "password", "token"],
  hooks: {
    logMethod(args, method) {
      const safe = args.map((v) =>
        typeof v === "string"
          ? redact(v)
          : JSON.parse(redact(JSON.stringify(v))),
      );
      method.apply(this, safe as Parameters<typeof method>);
    },
  },
});
