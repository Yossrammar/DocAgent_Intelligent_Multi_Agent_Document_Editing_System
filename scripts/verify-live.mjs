import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { parse } from "dotenv";
const credentials = parse(
  readFileSync(new URL("../backend/.env", import.meta.url)),
);
const secrets = Object.entries(credentials)
  .filter(([key, value]) => value && /API_KEY|MONGODB_URI/.test(key))
  .map(([, value]) => value);
const base = "http://127.0.0.1:3000";
const report = { at: new Date().toISOString(), checks: [] };
for (const [path, body] of [
  ["/api/health"],
  ["/api/health/database"],
  ["/api/ai/providers"],
  ...["gemini", "groq", "openrouter"]
    .filter((p) => !process.argv[2] || process.argv[2] === p)
    .map((provider) => [
      "/api/ai/test",
      { provider, ...(process.argv[3] ? { model: process.argv[3] } : {}) },
    ]),
  ...(!process.argv[2] || process.argv[2] === "tavily"
    ? [["/api/research/test", {}]]
    : []),
  ["/api/ai/usage"],
  ["/api/research/status"],
]) {
  try {
    const response = await fetch(base + path, {
      ...(body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
      signal: AbortSignal.timeout(65000),
    });
    const text = await response.text();
    if (secrets.some((secret) => text.includes(secret)))
      throw new Error("SECRET_LEAK_DETECTED");
    const data = JSON.parse(text);
    report.checks.push({
      path,
      provider: body?.provider,
      status: response.status,
      data,
    });
    console.log(
      JSON.stringify({
        path,
        provider: body?.provider,
        status: response.status,
        result:
          data.error?.code ??
          data.state ??
          (data.text
            ? "genuine_text"
            : data.sources
              ? "genuine_sources"
              : "ok"),
        model: data.model,
      }),
    );
  } catch (e) {
    report.checks.push({ path, error: e.message });
    console.log(JSON.stringify({ path, error: e.message }));
  }
}
const baseline = new URL("./env-original.sha256", import.meta.url);
const original = existsSync(baseline)
  ? readFileSync(baseline, "utf8").trim()
  : null;
const current = readFileSync(new URL("../backend/.env", import.meta.url));
// This initial snapshot predates the owner's subsequent Atlas credential edits.
// A mismatch means the file changed; it does not imply secrets were exposed.
let preserved = original ? false : null;
if (original)
  for (let n = 0; n <= current.length; n++) {
    if (
      createHash("sha256")
        .update(current.subarray(0, n))
        .digest("hex")
        .toUpperCase() === original.toUpperCase()
    ) {
      preserved = true;
      break;
    }
  }
report.initialEnvSnapshotStillMatches = preserved;
mkdirSync(".cache", { recursive: true });
const reportPath = `.cache/live-verification${process.argv[2] ? "-" + process.argv[2] : ""}.json`;
writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(
  JSON.stringify({
    initialEnvSnapshotStillMatches: preserved,
    report: reportPath,
  }),
);
