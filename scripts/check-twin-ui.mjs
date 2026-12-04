// Browser QA for Phase 4 (Digital Twin dashboard + Studio overview) with Chrome, desktop and mobile.
// Setup: facts-only analysis of the fixture for two versions (≤2 free AI requests; usually served from the 15-min cache).
// Requires `npm start`. Keeps the demo document "Démo jumeau numérique".
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = "http://127.0.0.1:4200";
const TITLE = "Démo jumeau numérique";
const TEXT = /TWIN_DOCUMENT = `([\s\S]*?)`;/.exec(readFileSync("backend/test/e2e/verify-twin.ts", "utf8"))[1];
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
const until = async (fn, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(150)) if (await fn().catch(() => false)) return true;
  return false;
};
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const H = { Origin: BASE };
const api = async (path, method = "GET", data) => {
  const r = await page.request.fetch(BASE + path, { method, headers: H, ...(data ? { data } : {}) });
  return r.json().catch(() => null);
};
const analyze = async (id) => {
  const r = await api("/api/analyses", "POST", { documentId: id, mode: "targeted", tasks: ["facts"], consent: true });
  for (let i = 0; i < 60; i++) {
    const d = await api(`/api/analyses/${r.run.id}`);
    if (!["queued", "running"].includes(d.run.status)) return d;
    await page.waitForTimeout(2000); // stays well inside the API rate limit (120 requests/min)
  }
};

// ---------- setup: document v1 → twin v1 → edit → v2 analysis → twin v2 ----------
for (const d of (await api(`/api/documents?q=${encodeURIComponent(TITLE)}&limit=50`)).items ?? []) await page.request.delete(`${BASE}/api/documents/${d.id}`, { headers: H });
const usage0 = (await api("/api/ai/usage")).totalRequests;
const id = (await api("/api/documents/text", "POST", { title: TITLE, content: TEXT, allowDuplicate: true })).document.id;
for (let i = 0; i < 40 && (await api(`/api/documents/${id}/status`)).status !== "completed"; i++) await page.waitForTimeout(500);
await analyze(id);

// ---------- Studio overview: generate from the Studio ----------
await page.goto(`${BASE}/studio/${id}`);
await page.waitForSelector(".twin-mini");
check("Studio offers Generate Digital Twin for an analyzed document", await until(() => page.getByRole("button", { name: "Generate Digital Twin" }).isVisible()));
await page.getByRole("button", { name: "Generate Digital Twin" }).click();
check("Studio overview shows the generated twin", await until(() => page.locator(".twin-mini-stats").isVisible(), 20000));
check("Overview metrics from real data (contradiction counted)", /contradictions\s*1/i.test(await page.locator(".twin-mini-stats").innerText()), await page.locator(".twin-mini-stats").innerText());
await page.locator(".twin-mini").screenshot({ path: ".cache/ui/twin-studio-card.png" });

await page.goto(`${BASE}/digital-twin?doc=${id}`);
await page.waitForSelector(".twin-identity");

// ---------- dashboard ----------
const metrics = await page.locator(".twin-metrics").first().innerText();
check("Dashboard metrics: facts, entities, relationships, contradictions, calculations, verified, unresolved, coverage", ["Facts", "Entities", "Relationships", "Contradictions", "Calculations", "Verified", "Unresolved", "coverage"].every((w) => metrics.includes(w)), metrics);
check("Integrity status and generation timestamp shown", /Integrity valid/.test(await page.locator(".twin-identity").innerText()) && /generated/.test(await page.locator(".twin-identity").innerText()));
await shot("twin-dashboard-desktop");
await until(async () => (await page.locator(".node-list li button").count()) > 0);
const nodeCount = await page.locator(".node-list li button").count();
check("Fact explorer lists nodes", nodeCount > 5, nodeCount);
await page.getByLabel("Search facts").fill("participants");
check("Search filters facts", await until(async () => (await page.locator(".node-list li button").count()) >= 1 && (await page.locator(".node-list li button").count()) < nodeCount));
await page.getByLabel("Search facts").fill("");
await until(async () => (await page.locator(".node-list li button").count()) === nodeCount);
await page.getByRole("group", { name: "Node type" }).getByRole("button", { name: /^Financial value/ }).click();
check("Node type filter", await until(async () => (await page.locator(".node-list .node-type").allInnerTexts()).every((t) => /financial value/i.test(t))));
await page.getByRole("group", { name: "Node type" }).getByRole("button", { name: /^Quantity/ }).click();
await until(async () => (await page.locator(".node-list .node-type").allInnerTexts()).every((t) => /quantity/i.test(t)));
await page.locator(".node-list li button", { hasText: "Contradicted" }).first().click();
check("Fact details: sources with Studio link and page/state", await until(() => page.locator(".twin-detail .source-list li").first().isVisible()) && (await page.locator(".twin-detail .source-head a").first().getAttribute("href"))?.includes("block="));
check("Contradiction visible in fact details", await until(async () => /contradicts/.test(await page.locator(".twin-detail").innerText())));
check("Calculation dependencies shown", /Affects:/.test(await page.locator(".twin-detail").innerText()));
await shot("twin-fact-detail-desktop");
await page.locator(".twin-detail .source-head a").first().click();
const navOk = await until(async () => (await page.locator(".blk.flash").count()) > 0, 12000);
check("Original source navigation opens the Studio at the cited block", navOk, { url: page.url(), blocks: await page.locator(".blk").count() });
await page.goBack();
await page.waitForSelector(".twin-identity");

await page.getByRole("tab", { name: "Relationships" }).click();
check("Relationship explorer", await until(async () => (await page.locator(".edge-list li").count()) > 3));
await page.getByRole("group", { name: "Relationship type" }).getByRole("button", { name: /^contradicts/ }).click();
check("Relationship type filter", await until(async () => (await page.locator(".edge-list .rel-type").allInnerTexts()).every((t) => /contradicts/.test(t))));
await page.getByRole("tab", { name: "Calculations" }).click();
check("Calculations: Participants × Frais d'inscription → Recettes", await until(async () => /Recettes = Participants × Frais d.inscription/.test(await page.locator(".calc-grid").innerText())));
await shot("twin-calculations-desktop");
// v2: edit + re-analysis, then the Studio warns and regenerates.
const detail = await api(`/api/documents/${id}`);
await api(`/api/documents/${id}/content`, "PUT", { baseVersion: detail.document.version, content: detail.content.currentText.replace("Dépenses : 1500 TND. Bénéfice : 500 TND", "Dépenses : 1200 TND. Bénéfice : 800 TND") });
await page.goto(`${BASE}/digital-twin?doc=${id}`);
await page.waitForSelector(".twin-identity");
check("Stale twin warning after the edit", await until(() => page.locator(".twin-banner.warn").isVisible()));
check("Stale twin offers analysis of the current version (no analysis yet)", await page.getByRole("link", { name: "Analyze the current version" }).isVisible());
await analyze(id);
await page.reload();
await page.waitForSelector(".twin-banner.warn");
await page.getByRole("button", { name: "Regenerate" }).click();
check("Regenerated: twin v2, no stale warning", await until(async () => (await page.locator(".twin-identity").innerText()).includes("Twin v2") && !(await page.locator(".twin-banner.warn").isVisible()), 20000));

await page.getByRole("tab", { name: "Versions" }).click();
await page.waitForSelector(".version-list li");
check("Version history (2 versions)", await until(async () => (await page.locator(".version-list li").count()) === 2));
for (const box of await page.locator(".version-list input[type=checkbox]").all()) await box.check();
await page.getByRole("button", { name: "Compare selected versions" }).click();
check("Version comparison: modified facts", await until(async () => /Dépenses/.test(await page.locator(".diff-list").first().innerText())));
await shot("twin-versions-desktop");
await page.getByRole("tab", { name: "Integrity" }).click();
check("Integrity checks all pass", await until(async () => (await page.locator(".check-list li.ok").count()) === 10 && (await page.locator(".check-list li.bad").count()) === 0));

const usage1 = (await api("/api/ai/usage")).totalRequests;
// ---------- mobile ----------
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${BASE}/digital-twin?doc=${id}`);
await page.waitForSelector(".node-list li");
check("Mobile dashboard: no horizontal overflow", await noOverflow());
await shot("twin-dashboard-mobile");
await page.goto(`${BASE}/studio/${id}`);
await page.waitForSelector(".blk");
check("Mobile Studio: no horizontal overflow", await noOverflow());
check("No browser errors or failed requests", errors.length === 0, errors);
check(`AI requests for the whole UI check: ${usage1 - usage0} (twin generation itself makes none)`, usage1 - usage0 <= 2);
await browser.close();
writeFileSync(".cache/ui/twin-results.json", JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} browser checks passed.`);
process.exit(failed ? 1 : 0);
