import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { decodeText, sanitizeFileName, validateUpload } from "../../src/services/documents/file-validation.js";
import { LocalFileStorage } from "../../src/services/documents/storage.js";
import { reconcileEdit, finalizeBlocks, parseMarkdown, serializeBlocks } from "../../src/services/documents/structure.js";
import { sanitizePreview } from "../../src/services/documents/extractors/docx-extractor.js";
import * as F from "../fixtures/generate.js";

describe("upload validation", () => {
  it("accepts every supported format by signature", async () => {
    expect((await validateUpload(F.makeTextPdf(F.PDF_PAGES), "a.pdf")).kind).toBe("pdf");
    expect((await validateUpload(await F.makeDocx(), "a.docx")).kind).toBe("docx");
    expect((await validateUpload(Buffer.from("Bonjour"), "a.txt")).kind).toBe("txt");
    expect((await validateUpload(Buffer.from("# T"), "a.markdown")).kind).toBe("markdown");
    expect((await validateUpload(F.makeTextImage(["x"], "png").data, "a.png")).kind).toBe("image");
    expect((await validateUpload(F.makeTextImage(["x"], "jpeg").data, "a.jpeg")).mimeType).toBe("image/jpeg");
    expect((await validateUpload(F.makeTextImage(["x"], "webp").data, "a.webp")).mimeType).toBe("image/webp");
  });
  it("rejects empty files and whitespace-only text", async () => {
    await expect(validateUpload(Buffer.alloc(0), "a.txt")).rejects.toMatchObject({ code: "EMPTY_FILE", status: 400 });
    await expect(validateUpload(Buffer.from("  \n \n"), "a.txt")).rejects.toMatchObject({ code: "EMPTY_DOCUMENT" });
  });
  it("rejects unsupported types", async () => {
    await expect(validateUpload(Buffer.from("MZ\x90\x00binary"), "tool.exe")).rejects.toMatchObject({ code: "UNSUPPORTED_TYPE", status: 415 });
    await expect(validateUpload(Buffer.from("<svg/>"), "x.svg")).rejects.toMatchObject({ code: "UNSUPPORTED_TYPE" });
  });
  it("rejects content that does not match its extension", async () => {
    await expect(validateUpload(Buffer.from("plain text pretending"), "fake.pdf")).rejects.toMatchObject({ code: "SIGNATURE_MISMATCH" });
    await expect(validateUpload(F.makeTextImage(["x"], "png").data, "photo.jpg")).rejects.toMatchObject({ code: "SIGNATURE_MISMATCH" });
    await expect(validateUpload(F.makeTextPdf(F.PDF_PAGES), "notes.txt")).rejects.toMatchObject({ code: "SIGNATURE_MISMATCH" });
    await expect(validateUpload(Buffer.from([0x41, 0x00, 0x42, 0x43]), "binary.txt")).rejects.toMatchObject({ code: "SIGNATURE_MISMATCH" });
    const zip = await new JSZip().file("hello.txt", "hi").generateAsync({ type: "nodebuffer" });
    await expect(validateUpload(zip, "archive.docx")).rejects.toMatchObject({ code: "SIGNATURE_MISMATCH" });
  });
  it("rejects oversized files", async () => {
    const previous = env.DOC_MAX_FILE_MB;
    env.DOC_MAX_FILE_MB = 1;
    try {
      await expect(validateUpload(Buffer.alloc(1024 * 1024 + 1, 65), "big.txt")).rejects.toMatchObject({ code: "FILE_TOO_LARGE", status: 413 });
    } finally {
      env.DOC_MAX_FILE_MB = previous;
    }
  });
  it("rejects DOCX zip bombs before inflating them", async () => {
    const zip = new JSZip();
    const source = await JSZip.loadAsync(await F.makeDocx());
    for (const name of Object.keys(source.files)) zip.file(name, await source.files[name].async("nodebuffer"));
    zip.file("word/media/bomb.bin", Buffer.alloc(30 * 1024 * 1024));
    const bomb = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    await expect(validateUpload(bomb, "bomb.docx")).rejects.toMatchObject({ code: "ARCHIVE_LIMIT" });
  });
  it("sanitizes file names and decodes Windows-1252 text", () => {
    expect(sanitizeFileName("..\\..\\windows/system32/<evil>:name?.pdf")).toBe("evilname.pdf");
    expect(sanitizeFileName("   ")).toBe("document");
    expect(decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9])).text).toBe("café");
  });
});

describe("storage safety", () => {
  const dir = mkdtempSync(join(tmpdir(), "docpulse-storage-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it("stores under random keys, refuses traversal and deletes cleanly", async () => {
    const storage = new LocalFileStorage(dir);
    const key = await storage.put(Buffer.from("x"), "txt");
    expect(key).toMatch(/^[0-9a-f-]{36}\.txt$/);
    expect((await storage.get(key)).toString()).toBe("x");
    for (const bad of ["../../.env", "..\\x.txt", "a/b.txt", "x.exe"])
      await expect(storage.get(bad)).rejects.toMatchObject({ code: "STORAGE_KEY_INVALID" });
    await storage.delete(key);
    expect(readdirSync(dir)).toEqual([]);
    await expect(storage.get(key)).rejects.toMatchObject({ code: "ORIGINAL_MISSING" });
  });
});

describe("traceable editing", () => {
  const original = finalizeBlocks(
    parseMarkdown("# Titre\n\nPremier paragraphe inchangé.\n\nLe budget a été voté à l'unanimité en séance publique.\n\n- point un\n- point deux", "markdown").blocks,
    "seed",
  );
  it("round-trips without changing any id", () => {
    const same = reconcileEdit(serializeBlocks(original), original);
    expect(same.map((b) => b.id)).toEqual(original.map((b) => b.id));
    expect(same.every((b) => b.status === "extracted")).toBe(true);
    expect(same[1].source).toEqual(original[1].source);
  });
  it("keeps ids for edited blocks, creates new ids for new blocks", () => {
    const text = serializeBlocks(original)
      .replace("voté à l'unanimité en séance publique", "voté à l'unanimité en séance publique hier soir")
      .concat("\n\nUn paragraphe entièrement nouveau.");
    const edited = reconcileEdit(text, original);
    const changed = edited.find((b) => b.text.includes("hier soir"));
    expect(changed).toMatchObject({ id: original[2].id, status: "edited", originId: original[2].id });
    expect(changed?.source).toEqual(original[2].source);
    const added = edited[edited.length - 1];
    expect(added.id).toMatch(/^n_[0-9a-f]{12}$/);
    expect(added.status).toBe("new");
    expect(edited[1].parentId).toBe(original[0].id);
  });
});

describe("preview sanitization", () => {
  it("removes scripts, handlers, images and javascript: links", () => {
    const html = sanitizePreview('<p onclick="x()">Hi<script>alert(1)</script><img src=x onerror=y><a href="javascript:alert(1)">l</a><a href="https://example.org">ok</a></p>');
    expect(html).not.toMatch(/script|onclick|onerror|<img|javascript:/i);
    expect(html).toContain('href="https://example.org"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });
});
