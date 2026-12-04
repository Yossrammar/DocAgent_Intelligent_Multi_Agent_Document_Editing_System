// Live end-to-end verification of the Phase 2 pipeline against the running
// backend (http://127.0.0.1:3000) and the real MongoDB Atlas database.
// Usage: npm run verify:documents   (add --keep to leave demo documents)
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";
import * as F from "../fixtures/generate.js";

const BASE = process.env.DOCPULSE_API ?? "http://127.0.0.1:3000";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const storageDir = join(root, "backend", ".data", "documents");
const keep = process.argv.includes("--keep");
const results: { check: string; ok: boolean; detail?: unknown }[] = [];
const record = (check: string, ok: boolean, detail?: unknown) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${check}${detail !== undefined && !ok ? `  → ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
};
const sha = (b: Buffer | ArrayBuffer) => createHash("sha256").update(Buffer.from(b as ArrayBuffer)).digest("hex");
const storedFiles = () => {
  try {
    return readdirSync(storageDir).filter((f) => !f.startsWith(".tmp")).length;
  } catch {
    return 0;
  }
};

async function api(path: string, init: RequestInit = {}) {
  const r = await fetch(BASE + path, init);
  const type = r.headers.get("content-type") ?? "";
  const body = type.includes("json") ? await r.json() : r.status === 204 ? null : Buffer.from(await r.arrayBuffer());
  return { status: r.status, body: body as any, headers: r.headers };
}
const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
async function upload(name: string, data: Buffer, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)]), name);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return api("/api/documents/upload", { method: "POST", body: form });
}
async function waitFor(id: string, timeoutMs = 180000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const s = await api(`/api/documents/${id}/status`);
    if (["completed", "failed", "cancelled"].includes(s.body.status)) return s.body;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timeout waiting for ${id}`);
}

const events = new Map<string, string[]>();
const socket = io(BASE, { transports: ["websocket"] });
socket.on("document:status", (e: { id: string; status: string; progress?: unknown }) => {
  const list = events.get(e.id) ?? [];
  if (list[list.length - 1] !== e.status) list.push(e.status);
  events.set(e.id, list);
});
await new Promise<void>((resolve) => socket.on("connect", () => resolve()));

const health = await api("/api/health/database");
record("MongoDB Atlas online", health.body.state === "online", health.body);
if (health.body.state !== "online") process.exit(1);

// Clean leftovers from earlier runs so duplicate checks are deterministic.
for (const doc of (await api("/api/documents?q=e2e-&limit=50")).body.items ?? []) await api(`/api/documents/${doc.id}`, { method: "DELETE" });
const baselineFiles = storedFiles();
const created: string[] = [];

const jpg = F.makeTextImage(F.OCR_LINES, "jpeg");
const fixtures: { name: string; data: Buffer; kind: string; expect: (doc: any, blocks: any[]) => [string, boolean, unknown?][] }[] = [
  {
    name: "e2e-rapport-bilingue.pdf",
    data: F.makeTextPdf(F.PDF_PAGES, "e2e PDF"),
    kind: "pdf",
    expect: (d, b) => [
      ["PDF multi-page: 2 pages, native", d.pageCount === 2 && d.extractionMethod === "native"],
      ["PDF headings from font size", b.filter((x) => x.type === "heading").length === 3],
      ["PDF source references carry real page numbers", b.some((x) => x.source.label.startsWith("Page 2"))],
      ["PDF French + English text", b.some((x) => x.text.includes("unanimité")) && b.some((x) => x.text.includes("Revenue"))],
    ],
  },
  {
    name: "e2e-scan.pdf",
    data: F.makeImagePdf([jpg]),
    kind: "pdf",
    expect: (d, b) => [
      ["Scanned PDF extracted with OCR", d.extractionMethod === "ocr" && d.quality.ocrPages.join() === "1"],
      ["Scanned PDF OCR confidence from Tesseract", typeof b[0]?.ocrConfidence === "number", b[0]?.ocrConfidence],
      ["Scanned PDF source label", b[0]?.source.label === "OCR page 1, text region 1", b[0]?.source],
    ],
  },
  {
    name: "e2e-plan-mobilité.docx",
    data: await F.makeDocx({ macro: true }),
    kind: "docx",
    expect: (d, b) => [
      ["DOCX headings, list, table, caption", ["heading", "list_item", "table", "caption"].every((t) => b.some((x) => x.type === t))],
      ["DOCX sources use sections (no fabricated pages)", b.every((x) => !x.page) && b.some((x) => /^Section \d+, block \d+$/.test(x.source.label))],
      ["DOCX macros reported, never executed", d.quality.unsupportedContent.some((u: string) => /Macros/.test(u))],
      ["DOCX language detected (French)", d.language?.code === "fr", d.language],
    ],
  },
  { name: "e2e-notes.txt", data: Buffer.from(F.SAMPLE_TEXT), kind: "txt", expect: (_d, b) => [["TXT paragraphs + list items with line sources", b.filter((x) => x.type === "list_item").length === 2 && b[0].source.line === 1]] },
  { name: "e2e-guide.md", data: Buffer.from(F.SAMPLE_MARKDOWN), kind: "markdown", expect: (d, b) => [["Markdown structure, raw HTML dropped", b.some((x) => x.type === "table") && !b.some((x) => /script/.test(x.text)) && d.quality.unsupportedContent.length > 0]] },
  ...(["png", "jpeg", "webp"] as const).map((format) => ({
    name: `e2e-image.${format === "jpeg" ? "jpg" : format}`,
    data: F.makeTextImage([...F.OCR_LINES, `Format ${format}`], format).data,
    kind: "image",
    expect: (d: any, b: any[]): [string, boolean, unknown?][] => [
      [`${format.toUpperCase()} OCR text recognised`, b.map((x) => x.text).join(" ").includes("recognized locally"), b.map((x) => x.text)],
      [`${format.toUpperCase()} OCR region + confidence`, !!b[0]?.source.region && b[0].ocrConfidence > 60 && d.quality.ocrMeanConfidence > 60],
    ],
  })),
];

for (const f of fixtures) {
  const t = Date.now();
  // allowDuplicate: library documents (e.g. the UI samples) may share these bytes; duplicate
  // detection itself is verified explicitly below.
  const r = await upload(f.name, f.data, { allowDuplicate: "true" });
  if (r.status !== 202) {
    record(`Upload ${f.name}`, false, r.body);
    continue;
  }
  const id = r.body.document.id;
  created.push(id);
  const final = await waitFor(id);
  record(`${f.name} → completed (${Date.now() - t} ms)`, final.status === "completed", final);
  if (final.status !== "completed") continue;
  const { body: detail } = await api(`/api/documents/${id}`);
  const { body: blocks } = await api(`/api/documents/${id}/blocks`);
  for (const [check, ok, extra] of f.expect(detail.document, blocks.blocks)) record(check, ok, extra);
  record(`${f.name} original bytes identical (SHA-256)`, detail.document.checksum === sha(f.data) && sha((await api(`/api/documents/${id}/original`)).body) === sha(f.data));
  record(`${f.name} no internal paths exposed`, !JSON.stringify(detail).match(/storageKey|\.data|[A-Z]:\\\\|\/Users\//));
}

await new Promise((r) => setTimeout(r, 300));
const stages = events.get(created[1]) ?? [];
record("Socket.IO real stages for scanned PDF (queued→extracting→ocr→…→completed)", ["queued", "extracting", "ocr", "structuring", "saving", "completed"].every((s) => stages.includes(s)), stages);

// ----- direct text, duplicates, rejections -----
const text = "# Compte rendu e2e\n\nLe conseil a validé le projet de rénovation de la médiathèque pour les habitants.\n\nThe English summary confirms the decision.";
const t1 = await api("/api/documents/text", json("POST", { title: "e2e-direct-text", content: text }));
record("Direct text accepted (202)", t1.status === 202, t1.body);
const textId = t1.body.document?.id;
if (textId) created.push(textId);
if (textId) record("Direct text completed", (await waitFor(textId)).status === "completed");
const dup = await api("/api/documents/text", json("POST", { title: "e2e-direct-text again", content: text }));
record("Duplicate detected with existing document details (409)", dup.status === 409 && dup.body.error.code === "DUPLICATE_DOCUMENT" && dup.body.error.details.duplicate.id === textId, dup.body);
const copy = await api("/api/documents/text", json("POST", { title: "e2e-direct-text copy", content: text, allowDuplicate: true }));
record("Intentional copy imported, linked to original", copy.status === 202 && copy.body.document.duplicateOf === textId, copy.body);
if (copy.body.document?.id) created.push(copy.body.document.id), await waitFor(copy.body.document.id);
const pdfDup = await upload("e2e-renamed-copy.pdf", fixtures[0].data);
record("Duplicate file detected by fingerprint despite different name", pdfDup.status === 409, pdfDup.body?.error?.code);

record("Empty text rejected (400)", (await api("/api/documents/text", json("POST", { title: "e2e-empty", content: "   \n " }))).status === 400);
record("Invalid file type rejected (415)", (await upload("e2e-tool.exe", Buffer.from("MZ\x90\x00binary"))).status === 415);
const mismatch = await upload("e2e-fake.pdf", Buffer.from("just text pretending to be a pdf"));
record("Invalid signature rejected (415 SIGNATURE_MISMATCH)", mismatch.status === 415 && mismatch.body.error.code === "SIGNATURE_MISMATCH", mismatch.body);
const big = await upload("e2e-big.txt", Buffer.alloc(16 * 1024 * 1024, 65));
record("Oversized file rejected (413)", big.status === 413 && big.body.error.code === "FILE_TOO_LARGE", big.body);
record("Rejected uploads leave no stored files", storedFiles() === baselineFiles + created.length, { files: storedFiles(), expected: baselineFiles + created.length });

// ----- search & filters -----
const search = await api("/api/documents?q=e2e-rapport&limit=50");
record("Search by title", search.body.items?.length === 1 && search.body.items[0].kind === "pdf", search.body.total);
const images = await api("/api/documents?q=e2e-&kind=image&limit=50");
record("Filter by type (3 images)", images.body.total === 3, images.body.total);
const done = await api("/api/documents?q=e2e-&status=completed&sort=title&order=asc&limit=50");
record("Filter by status + sort", done.body.total >= 10 && done.body.items[0].title <= done.body.items[1].title, done.body.total);

// ----- editing & traceability -----
const pdfId = created[0];
const before = (await api(`/api/documents/${pdfId}`)).body;
const originalBlocks = (await api(`/api/documents/${pdfId}/blocks?version=original`)).body.blocks;
const edited = before.content.currentText.replace("unanimité en séance publique", "unanimité en séance publique du 3 décembre") + "\n\nNouveau paragraphe ajouté pendant le test.";
const save = await api(`/api/documents/${pdfId}/content`, json("PUT", { baseVersion: before.document.version, content: edited }));
record("Edit saved, version incremented", save.status === 200 && save.body.document.version === before.document.version + 1, save.body);
record("Edit summary: edited block keeps id, new block gets new id", save.body.summary?.edited === 1 && save.body.summary?.added === 1, save.body.summary);
const current = (await api(`/api/documents/${pdfId}/blocks`)).body.blocks;
const changed = current.find((b: any) => b.text.includes("3 décembre"));
const source = originalBlocks.find((b: any) => b.id === changed?.id);
record("Edited block traceable to original page/paragraph", !!source && changed.status === "edited" && changed.source.label === source.source.label, changed?.source);
const after = (await api(`/api/documents/${pdfId}/blocks?version=original`)).body.blocks;
record("Original extraction preserved (immutable)", JSON.stringify(after) === JSON.stringify(originalBlocks));
const stale = await api(`/api/documents/${pdfId}/content`, json("PUT", { baseVersion: before.document.version, content: "x" }));
record("Stale edit rejected (409 VERSION_CONFLICT)", stale.status === 409 && stale.body.error.code === "VERSION_CONFLICT");
const restore = await api(`/api/documents/${pdfId}/content`, json("PUT", { baseVersion: before.document.version + 1, restoreOriginal: true }));
record("Restore original", restore.status === 200 && restore.body.content.currentText === before.content.originalText);
const renamed = await api(`/api/documents/${pdfId}`, json("PATCH", { title: "e2e-rapport (renamed)" }));
record("Rename", renamed.body.document?.title === "e2e-rapport (renamed)");

// ----- original file serving -----
const orig = await api(`/api/documents/${created[3]}/original`);
record("Original served sandboxed: text/plain + nosniff + CSP sandbox", (orig.headers.get("content-type") ?? "").startsWith("text/plain") && orig.headers.get("x-content-type-options") === "nosniff" && /sandbox/.test(orig.headers.get("content-security-policy") ?? ""));
const dl = await api(`/api/documents/${created[2]}/original?download=1`);
record("Download uses attachment with safe UTF-8 filename", /^attachment;.*filename\*=UTF-8''e2e-plan-mobilit%C3%A9\.docx/.test(dl.headers.get("content-disposition") ?? ""), dl.headers.get("content-disposition"));

// ----- PDF page previews (server-rendered PNG) -----
const pageImg = await api(`/api/documents/${created[1]}/pages/1/image`);
record("PDF page preview rendered to PNG", pageImg.status === 200 && pageImg.headers.get("content-type") === "image/png" && Buffer.from(pageImg.body).subarray(1, 4).toString() === "PNG");
const scanPages = (await api(`/api/documents/${created[1]}`)).body.document.pages;
record("PDF pages carry their size for OCR overlays", scanPages[0]?.width > 0 && scanPages[0]?.height > 0, scanPages[0]);
record("Page preview out of range → 404", (await api(`/api/documents/${created[1]}/pages/9/image`)).status === 404);
record("Page preview of a non-PDF → 400", (await api(`/api/documents/${created[2]}/pages/1/image`)).status === 400);
record("Invalid page number rejected → 400", (await api(`/api/documents/${created[1]}/pages/..%2F1/image`)).status === 400);

// ----- failure, cancellation, retry -----
const broken = await upload("e2e-broken.pdf", Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> broken stream without xref\n"));
if (broken.body.document) created.push(broken.body.document.id);
const brokenFinal = broken.body.document ? await waitFor(broken.body.document.id) : null;
record("Malformed PDF fails safely with a clear error", brokenFinal?.status === "failed" && brokenFinal.error?.code === "MALFORMED_FILE", brokenFinal);
const retryBroken = broken.body.document ? await api(`/api/documents/${broken.body.document.id}/retry`, { method: "POST" }) : null;
record("Retry of failed extraction re-queues (202)", retryBroken?.status === 202);
if (broken.body.document) record("Retried malformed file fails again (no fake success)", (await waitFor(broken.body.document.id)).status === "failed");

const pages = Array.from({ length: 4 }, (_, n) => F.makeTextImage([`Page ${n + 1} cancellation test`, ...F.OCR_LINES], "jpeg"));
const slow = await upload("e2e-cancel.pdf", F.makeImagePdf(pages));
const slowId = slow.body.document?.id;
if (slowId) created.push(slowId);
await new Promise((r) => setTimeout(r, 150));
const cancel = slowId ? await api(`/api/documents/${slowId}/cancel`, { method: "POST" }) : null;
const cancelled = slowId ? await waitFor(slowId) : null;
record("Cancellation during processing", cancel?.status === 200 && cancelled?.status === "cancelled", cancelled);
const retry = slowId ? await api(`/api/documents/${slowId}/retry`, { method: "POST" }) : null;
const retried = slowId ? await waitFor(slowId) : null;
record("Retry after cancellation completes (4 OCR pages)", retry?.status === 202 && retried?.status === "completed", retried);

// ----- deletion & storage cleanup -----
const filesBefore = storedFiles();
const toDelete = keep ? created.filter((id) => id === created[created.length - 1]) : created;
let deleted = 0;
for (const id of toDelete) if ((await api(`/api/documents/${id}`, { method: "DELETE" })).status === 204) deleted++;
record("Delete documents (204)", deleted === toDelete.length, { deleted, expected: toDelete.length });
record("Deleted documents return 404", (await api(`/api/documents/${toDelete[0]}`)).status === 404);
record("Stored original files removed", storedFiles() === filesBefore - toDelete.length, { before: filesBefore, after: storedFiles() });

socket.close();
const failed = results.filter((r) => !r.ok);
mkdirSync(join(root, ".cache"), { recursive: true });
writeFileSync(join(root, ".cache", "documents-verification.json"), JSON.stringify({ at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed${keep ? " (demo documents kept)" : ""}.`);
process.exit(failed.length ? 1 : 0);
