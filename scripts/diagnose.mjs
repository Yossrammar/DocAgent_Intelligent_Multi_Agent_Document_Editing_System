import { env } from "../backend/dist/config/env.js";
import { redact } from "../backend/dist/utils/logger.js";
import { GoogleGenAI } from "@google/genai";
const uri = env.MONGODB_URI;
console.log(
  JSON.stringify({
    mongodb: {
      configured: !!uri,
      scheme: uri.startsWith("mongodb+srv://")
        ? "srv"
        : uri.startsWith("mongodb://")
          ? "standard"
          : "unrecognized",
      hasWhitespace: /\s/.test(uri),
      hasOuterQuotes: /^["']/.test(uri),
    },
  }),
);
try {
  new URL(uri);
  console.log("URI parse valid");
} catch (e) {
  console.log(JSON.stringify({ uriParse: e.name, code: e.code }));
}
// Read-only discovery, no generation and no credentials in output.
try {
  const sdk = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  const page = await sdk.models.list({
    config: {
      pageSize: 100,
      httpOptions: { timeout: 15000, retryOptions: { attempts: 1 } },
    },
  });
  console.log(
    JSON.stringify({
      geminiModels: page.page
        .map((m) => m.name)
        .filter((n) => /flash|pro/.test(n ?? "")),
    }),
  );
} catch (e) {
  console.log(redact(JSON.stringify({ discoveryError: e.message })));
}
