// Browser QA for Phase 3 (Studio AI analysis, Verification Center, AI Agents) with Chrome.
// Runs ONE genuine Quick analysis (~2 free AI requests) through the real UI and consent flow.
// Requires `npm start`. Keeps the demo document "Démo analyse multi-agents".
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:4200";
const TITLE = "Démo analyse multi-agents";
const TEXT = /TEST_DOCUMENT = `([\s\S]*?)`;/.exec(readFileSync("backend/test/e2e/verify-analysis.ts", "utf8"))[1];
mkdirSync(".cache/ui", { recursive: true });
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `  → ${JSON.stringify(detail).slice(0, 300)}`}`);
};
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1512, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${new URL(r.url()).pathname}`));
const shot = (name) => page.screenshot({ path: `.cache/ui/${name}.png`, fullPage: true });
const until = async (fn, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(150)) if (await fn().catch(() => false)) return true;
  return false;
};
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const headers = { Origin: BASE };

// Fresh demo document.
for (const d of (await (await page.request.get(`${BASE}/api/documents?q=${encodeURIComponent(TITLE)}&limit=50`)).json()).items ?? [])
  await page.request.delete(`${BASE}/api/documents/${d.id}`, { headers });
const created = await (await page.request.post(`${BASE}/api/documents/text`, { headers, data: { title: TITLE, content: TEXT, allowDuplicate: true } })).json();
const id = created.document.id;
for (let i = 0; i < 40; i++) {
  if ((await (await page.request.get(`${BASE}/api/documents/${id}/status`)).json()).status === "completed") break;
  await page.waitForTimeout(500);
}

// ---------- Studio: consent + live analysis ----------
await page.goto(`${BASE}/studio/${id}`);
await page.waitForSelector(".blk");
await page.locator(".center-tabs").getByRole("tab", { name: "AI analysis" }).click();
await page.waitForSelector(".analysis-config");
const startBtn = page.getByRole("button", { name: "Start analysis" });
check("Analysis cannot start without explicit consent", await startBtn.isDisabled());
await shot("analysis-config-desktop");
await page.getByLabel("I confirm this document may be sent to these providers.").check();
check("Consent enables the start button", await until(() => startBtn.isEnabled()));
await startBtn.click();
check("Live agent progress shown while running", await until(async () => (await page.locator('.agent-track li[data-status="running"], .agent-track li[data-status="completed"]').count()) > 0, 20000));
check("Analysis completes in the UI", await until(async () => /completed|partial/.test(await page.locator(".run-head .badge").first().innerText()), 180000), await page.locator(".run-head").innerText().catch(() => ""));
await page.waitForSelector("app-finding-card");
check("Findings rendered with severity and sources", (await page.locator("app-finding-card .evidence li").count()) > 0);
check("Incorrect total shown with calculation", await until(() => page.locator(".calc").first().isVisible()));
check("Original vs proposed text shown", await until(() => page.locator(".diff ins").first().isVisible()));
check("Quality indicators shown", (await page.locator(".quality-grid div").count()) === 6);
check("Summary shown", await page.locator(".summary-card").isVisible());
await shot("analysis-results-desktop");
await page.locator("app-finding-card .evidence button").first().click();
check("Evidence link navigates to the source block", await until(() => page.locator(".blk.flash").isVisible()));
await page.locator(".center-tabs").getByRole("tab", { name: "AI analysis" }).click();
await page.getByRole("tab", { name: /^Numerical/ }).click();
check("Finding category filter", await until(async () => (await page.locator("app-finding-card .cat").allInnerTexts()).every((t) => /numerical|units/i.test(t))));

// ---------- Verification Center ----------
await page.goto(`${BASE}/verification`);
await page.waitForSelector("app-finding-card");
check("Verification Center lists real findings", (await page.locator("app-finding-card").count()) > 0);
await page.getByRole("button", { name: /^high/ }).click();
check("Severity filter", await until(async () => (await page.locator("app-finding-card .sev").allInnerTexts()).every((t) => /high/i.test(t))));
await page.getByRole("button", { name: /^high/ }).click();
await page.getByRole("tab", { name: /Missing info/ }).click();
check("Missing-information tab", await until(async () => (await page.locator("app-finding-card .cat").allInnerTexts()).every((t) => /missing/i.test(t)) && (await page.locator("app-finding-card").count()) > 0));
await page.getByRole("tab", { name: /^All/ }).click();
await shot("verification-desktop");
await page.locator("app-finding-card .evidence a").first().click();
check("Verification link opens the Studio at the cited block", await until(() => page.locator(".blk.flash").isVisible(), 10000));

// ---------- AI Agents ----------
await page.goto(`${BASE}/agents`);
await page.waitForSelector(".agent-card");
check("Eight agent cards", (await page.locator(".agent-card").count()) === 8);
check("Actual provider/model shown from real executions", await until(async () => /gemini|groq|openrouter/i.test(await page.locator(".agent-card").first().innerText())));
check("Execution pipeline shows the run", await until(async () => (await page.locator(".flow-agent").count()) === 8));
await shot("agents-desktop");

// ---------- mobile ----------
await page.setViewportSize({ width: 390, height: 844 });
for (const [path, name] of [["/agents", "agents"], ["/verification", "verification"], [`/studio/${id}`, "studio"]]) {
  await page.goto(BASE + path);
  await page.waitForTimeout(1500);
  if (name === "studio") {
    await page.waitForSelector(".center-tabs", { timeout: 60000 });
    await page.locator(".center-tabs").getByRole("tab", { name: "AI analysis" }).click();
    await page.waitForSelector("app-finding-card", { timeout: 60000 });
  }
  check(`Mobile ${name}: no horizontal overflow`, await noOverflow());
  await shot(`${name}-mobile`);
}
check("No browser errors or failed requests", errors.length === 0, errors);
await browser.close();
writeFileSync(".cache/ui/analysis-results.json", JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} browser checks passed.`);
process.exit(failed ? 1 : 0);
