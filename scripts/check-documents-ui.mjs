// Browser QA for Phase 2 (Documents, Import, Document Studio). Requires the
// dev servers (npm start) and the samples (npm run samples). Uses local Chrome.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const BASE = "http://127.0.0.1:4200";
const SAMPLES = ["rapport-annuel-2026.pdf", "plan-mobilite-durable.docx", "rapport-inspection-scanne.pdf", "affiche-ocr.png", "guide-demarrage.md", "notes-de-reunion.txt"];
mkdirSync(".cache/ui", { recursive: true });
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `  → ${JSON.stringify(detail).slice(0, 200)}`}`);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1512, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/409|Conflict/.test(m.text()) && errors.push(m.text()));
page.on("response", (r) => {
  if (r.status() >= 400 && r.status() !== 409) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
});
const shot = (name) => page.screenshot({ path: `.cache/ui/${name}.png`, fullPage: true });
// Angular is zoneless: rendering happens just after the event, so poll briefly.
const until = async (fn, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn().catch(() => false)) return true;
  return false;
};
const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

// The API allows 120 requests/min per client; start with a fresh budget (e.g. after verify:documents).
const budget = await page.request.get(`${BASE}/api/health`);
const remaining = /r=(\d+)/.exec(budget.headers()["ratelimit"] ?? "")?.[1];
const reset = Number(/t=(\d+)/.exec(budget.headers()["ratelimit"] ?? "")?.[1] ?? 0);
if (remaining !== undefined && Number(remaining) < 100) {
  console.log(`Waiting ${reset}s for the API rate-limit window to reset…`);
  await page.waitForTimeout((reset + 1) * 1000);
}

// Remove earlier copies of the samples only (never other user documents).
const existing = await (await page.request.get(`${BASE}/api/documents?limit=50`)).json();
for (const d of existing.items ?? [])
  if (SAMPLES.includes(d.originalName) || d.title === "Compte rendu — test navigateur") await page.request.delete(`${BASE}/api/documents/${d.id}`, { headers: { Origin: BASE } });

// ---------- empty library ----------
await page.goto(`${BASE}/documents`);
await page.getByRole("heading", { name: "Documents." }).waitFor();
await page.waitForSelector(".empty-state, .doc-card:not(.skeleton)");
await shot("documents-library-initial");

// ---------- import via the real UI ----------
await page.goto(`${BASE}/documents/import`);
await shot("documents-import-desktop");
for (const name of SAMPLES) {
  const t = Date.now();
  await page.locator('input[type="file"]').setInputFiles(resolve("samples", name));
  await page.getByRole("button", { name: "Import and extract" }).click();
  await page.getByRole("link", { name: "Open in Document Studio" }).waitFor({ timeout: 120000 });
  const steps = await page.locator(".steps li.done").count();
  check(`UI import ${name} completed (${Date.now() - t} ms, ${steps} stages done)`, steps >= 6);
  if (name === "rapport-inspection-scanne.pdf") await shot("documents-import-completed");
  await page.getByRole("button", { name: "Import another document" }).click();
}

// Direct text with live counters.
await page.getByRole("tab", { name: "Paste or write text" }).click();
await page.getByLabel("Document title").fill("Compte rendu — test navigateur");
await page.locator("textarea.text-editor").fill("# Compte rendu\n\nLe comité a validé le budget de la médiathèque.\n\n- Action 1\n- Action 2");
check("Live word counter", await until(async () => /1[0-9] words/.test(await page.locator(".text-meta").innerText())), await page.locator(".text-meta").innerText());
await page.getByRole("button", { name: "Create document" }).click();
await page.getByRole("link", { name: "Open in Document Studio" }).waitFor({ timeout: 60000 });
check("UI direct text document completed", true);

// Duplicate warning.
await page.getByRole("button", { name: "Import another document" }).click();
await page.getByRole("tab", { name: "Upload a file" }).click();
await page.locator('input[type="file"]').setInputFiles(resolve("samples", SAMPLES[0]));
await page.getByRole("button", { name: "Import and extract" }).click();
await page.getByText("This exact document is already in your library").waitFor({ timeout: 30000 });
check("Duplicate warning with open/import-copy choices", (await page.getByRole("button", { name: "Import a new copy" }).count()) === 1);
await shot("documents-duplicate-warning");

// Client-side validation.
await page.getByRole("button", { name: "Remove selected file" }).click().catch(() => undefined);
await page.goto(`${BASE}/documents/import`);
await page.locator('input[type="file"]').setInputFiles({ name: "script.exe", mimeType: "application/octet-stream", buffer: Buffer.from("MZ") });
check("Unsupported type rejected in UI", await until(() => page.getByText("is not supported").isVisible()));

// ---------- library ----------
await page.goto(`${BASE}/documents`);
await page.waitForFunction(() => document.querySelectorAll(".doc-card:not(.skeleton)").length >= 7);
check("Library lists real documents", (await page.locator(".doc-card").count()) >= 7);
await shot("documents-library-grid");
await page.getByRole("button", { name: "List view" }).click();
await shot("documents-library-list");
await page.getByRole("button", { name: "Grid view" }).click();
await page.getByPlaceholder("Search by title or file name").fill("mobilit");
await page.waitForFunction(() => document.querySelectorAll(".doc-card").length === 1);
check("Search filters the library", (await page.locator(".doc-card").count()) === 1);
await page.getByPlaceholder("Search by title or file name").fill("");
await page.getByLabel("File type").selectOption("image");
check("Type filter", await until(async () => (await page.locator(".doc-card h3").allInnerTexts()).join() === "affiche-ocr"), await page.locator(".doc-card h3").allInnerTexts());
await page.getByLabel("File type").selectOption("");

// Rename via dialog.
await page.waitForFunction(() => document.querySelectorAll(".doc-card").length >= 7);
await page.locator(".doc-card", { hasText: "notes-de-reunion" }).getByRole("button", { name: "Rename" }).click();
await page.locator("dialog[open] input").fill("Notes de réunion (renommé)");
await page.getByRole("button", { name: "Save title" }).click();
await page.getByText("Notes de réunion (renommé)").waitFor();
check("Rename dialog", true);

// ---------- studio: DOCX ----------
await page.locator(".doc-card", { hasText: "plan-mobilite-durable" }).getByRole("link", { name: "Open in Document Studio" }).click();
await page.waitForSelector(".blk");
await page.locator(".toc button", { hasText: "Budget" }).click();
await page.waitForSelector(".blk.flash");
check("TOC heading navigates to block", (await page.locator(".blk.flash").innerText()).includes("Budget"));
check("Source reference shown", (await page.locator(".blk.flash .blk-source").innerText()).includes("Section 3"));
check("AI analysis entry point available (Phase 3)", await until(() => page.getByRole("tab", { name: "AI analysis" }).isVisible()));
await shot("studio-desktop-docx");
await page.getByRole("tab", { name: "Original" }).click();
check("DOCX sanitized original preview", await until(() => page.locator(".docx-preview table").isVisible()));
await page.getByRole("tab", { name: "Edit" }).click();
const editor = page.locator("#studio-editor");
await editor.fill((await editor.inputValue()) + "\n\nParagraphe ajouté depuis le Studio.");
check("Unsaved changes indicator", await until(() => page.getByText("Unsaved changes").isVisible()));
await page.getByRole("button", { name: "Save changes" }).click();
await page.getByText(/Saved version 2/).waitFor();
check("Save creates version 2 with traceability summary", /1 new block/.test(await page.locator(".toast").innerText()), await page.locator(".toast").innerText());
await page.getByRole("tab", { name: "Extracted" }).click();
check("New block marked as new", await until(async () => (await page.locator(".blk.added").count()) === 1));
check("Saved state clears unsaved indicator", await until(async () => !(await page.getByText("Unsaved changes").isVisible())));

// ---------- studio: image OCR regions ----------
await page.goto(`${BASE}/documents`);
await page.locator(".doc-card", { hasText: "affiche-ocr" }).getByRole("link", { name: "Open in Document Studio" }).click();
await page.waitForSelector(".blk");
await page.getByRole("tab", { name: "Original" }).click();
await page.waitForSelector(".ocr-box");
await page.locator(".ocr-box").first().click();
check("OCR region overlay links to block", await until(async () => (await page.locator(".ocr-box.active").count()) === 1));
await shot("studio-desktop-image-ocr");

// ---------- studio: scanned PDF ----------
await page.goto(`${BASE}/documents`);
await page.locator(".doc-card", { hasText: "rapport-inspection-scanne" }).getByRole("link", { name: "Open in Document Studio" }).click();
await page.waitForSelector(".blk");
check("OCR confidence shown in overview", await until(() => page.getByText("OCR confidence").isVisible()));
await shot("studio-desktop-scanned-pdf");
await page.getByRole("tab", { name: "Original" }).click();
check("PDF page rendered by the server", await until(() => page.locator(".pdf-page img").first().evaluate((img) => img.complete && img.naturalWidth > 0), 15000));
check("Scanned PDF: OCR regions outlined on the page", await until(async () => (await page.locator(".pdf-page .ocr-box").count()) >= 1));
await shot("studio-desktop-pdf-original");

// ---------- request budget ----------
let libraryRequests = 0;
const countList = (r) => /\/api\/documents\?/.test(r.url()) && libraryRequests++;
page.on("request", countList);
await page.goto(`${BASE}/documents`);
await page.waitForSelector(".doc-card:not(.skeleton)");
await page.waitForTimeout(1200);
page.off("request", countList);

// ---------- mobile ----------
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${BASE}/documents`);
await page.waitForSelector(".doc-card:not(.skeleton)");
check("Mobile library: no horizontal overflow", await noOverflow());
await shot("documents-library-mobile");
await page.goto(`${BASE}/documents/import`);
check("Mobile import: no horizontal overflow", await noOverflow());
await shot("documents-import-mobile");
await page.goto(`${BASE}/documents`);
await page.locator(".doc-card", { hasText: "plan-mobilite-durable" }).getByRole("link", { name: "Open in Document Studio" }).click();
await page.waitForSelector(".blk");
check("Mobile studio: panel tabs visible", await until(() => page.locator(".studio-tabs").isVisible()));
check("Mobile studio: no horizontal overflow", await noOverflow());
await shot("studio-mobile-content");
await page.locator(".studio-tabs").getByRole("tab", { name: "Structure" }).click();
check("Mobile studio: structure panel", await until(() => page.locator(".studio-panel.structure").isVisible()));
await shot("studio-mobile-structure");
await page.locator(".studio-tabs").getByRole("tab", { name: "Overview" }).click();
await shot("studio-mobile-overview");

check("Library uses a single request per load", libraryRequests <= 2, libraryRequests);
check("No browser errors or failed requests", errors.length === 0, errors);
await browser.close();
writeFileSync(".cache/ui/documents-results.json", JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} browser checks passed.`);
process.exit(failed ? 1 : 0);
