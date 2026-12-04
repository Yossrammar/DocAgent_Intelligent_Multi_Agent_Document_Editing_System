import mammoth from "mammoth";
import sanitizeHtml from "sanitize-html";
import { parseDocument, DomUtils } from "htmlparser2";
import type { Element, ChildNode } from "domhandler";
import { AppError } from "../../../utils/errors.js";
import type { ExtractionResult, Extractor, RawBlock } from "../../../types/documents.js";
import { listZipEntries, readZipEntry } from "../zip-inspector.js";
import { collapse } from "../structure.js";

export const PREVIEW_MAX_BYTES = 2_000_000;

/** Only structural, inert markup survives; no scripts, styles, images or event handlers. */
export function sanitizePreview(html: string) {
  return sanitizeHtml(html, {
    allowedTags: ["h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li", "table", "thead", "tbody", "tr", "td", "th", "strong", "em", "b", "i", "u", "s", "sup", "sub", "br", "a", "blockquote"],
    allowedAttributes: { a: ["href", "rel", "target"], p: ["class"], td: ["colspan", "rowspan"], th: ["colspan", "rowspan"] },
    allowedClasses: { p: ["caption"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
    transformTags: { a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer nofollow", target: "_blank" }) },
  });
}

function coreProperties(buffer: Buffer) {
  const entries = listZipEntries(buffer);
  const core = entries.find((e) => e.name === "docProps/core.xml");
  const xml = core ? readZipEntry(buffer, core) : undefined;
  const pick = (tag: string) => {
    const m = xml?.match(new RegExp(`<${tag}[^>]*>([^<]{1,300})</${tag}>`));
    return m ? collapse(m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")) : undefined;
  };
  const meta: Record<string, string> = {};
  for (const [key, tag] of [["title", "dc:title"], ["author", "dc:creator"], ["subject", "dc:subject"], ["created", "dcterms:created"], ["modified", "dcterms:modified"]] as const) {
    const value = pick(tag);
    if (value) meta[key] = value;
  }
  return {
    meta,
    macros: entries.some((e) => /vbaProject\.bin$/i.test(e.name)),
    embedded: entries.filter((e) => e.name.startsWith("word/embeddings/")).length,
    media: entries.filter((e) => e.name.startsWith("word/media/")).length,
    headersFooters: entries.filter((e) => /^word\/(header|footer)\d*\.xml$/.test(e.name)).length,
  };
}

export class DocxExtractor implements Extractor {
  readonly kinds = ["docx"] as const;
  async extract(input: Buffer): Promise<ExtractionResult> {
    const info = coreProperties(input);
    let images = 0;
    let converted: { value: string; messages: { type: string; message: string }[] };
    try {
      converted = await mammoth.convertToHtml(
        { buffer: input },
        {
          styleMap: ["p[style-name='Caption'] => p.caption:fresh", "p[style-name='Légende'] => p.caption:fresh"],
          ignoreEmptyParagraphs: true,
          convertImage: mammoth.images.imgElement(async () => {
            images += 1;
            return { src: "" };
          }),
        },
      );
    } catch {
      throw new AppError("MALFORMED_FILE", "The DOCX file could not be read. It may be corrupted.", 422);
    }
    const html = sanitizePreview(converted.value);
    const blocks: RawBlock[] = [];
    let section = 0;
    const add = (block: Omit<RawBlock, "source">) => {
      const text = block.type === "table" ? block.text.trim() : collapse(block.text);
      if (!text) return;
      const index = blocks.length + 1;
      blocks.push({
        ...block,
        text,
        source: {
          origin: "docx",
          blockIndex: index,
          ...(section ? { section } : {}),
          label: section ? `Section ${section}, block ${index}` : `Block ${index}`,
        },
      });
    };
    const visitList = (list: Element, depth: number) => {
      let n = 0;
      for (const li of list.children.filter((c): c is Element => c.type === "tag" && c.name === "li")) {
        n += 1;
        const own = li.children.filter((c) => !(c.type === "tag" && ["ul", "ol"].includes((c as Element).name)));
        add({ type: "list_item", text: own.map((c) => DomUtils.textContent(c)).join(" "), ordered: list.name === "ol", marker: list.name === "ol" ? `${n}.` : "-", level: depth });
        for (const nested of li.children.filter((c): c is Element => c.type === "tag" && ["ul", "ol"].includes(c.name))) visitList(nested, depth + 1);
      }
    };
    const visit = (nodes: ChildNode[]) => {
      for (const node of nodes) {
        if (node.type !== "tag") continue;
        const el = node as Element;
        const heading = /^h([1-6])$/.exec(el.name);
        if (heading) {
          section += 1;
          add({ type: "heading", level: Number(heading[1]), text: DomUtils.textContent(el) });
        } else if (el.name === "p")
          add({ type: el.attribs.class === "caption" ? "caption" : "paragraph", text: DomUtils.textContent(el) });
        else if (el.name === "ul" || el.name === "ol") visitList(el, 1);
        else if (el.name === "table") {
          const rows = DomUtils.findAll((n) => n.name === "tr", el.children).map((tr) =>
            tr.children.filter((c): c is Element => c.type === "tag" && (c.name === "td" || c.name === "th")).map((c) => collapse(DomUtils.textContent(c))),
          );
          if (rows.some((r) => r.some(Boolean))) add({ type: "table", text: rows.map((r) => r.join(" | ")).join("\n"), table: { rows } });
        } else if (el.name === "blockquote") visit(el.children);
        else add({ type: "unknown", text: DomUtils.textContent(el) });
      }
    };
    visit(parseDocument(html).children);

    const result: ExtractionResult = {
      method: "native",
      blocks,
      pages: [],
      metadata: { ...info.meta, embeddedImages: images },
      warnings: [],
      unsupportedContent: [],
      formattingLoss: ["DOCX has no fixed pages: page numbers are not available; sources use section and block positions.", "Fonts, colours, page layout and text boxes are not preserved."],
    };
    if (Buffer.byteLength(html) <= PREVIEW_MAX_BYTES) result.previewHtml = html;
    else result.warnings.push({ code: "PREVIEW_TOO_LARGE", message: "The formatted preview is too large to store; the extracted text is complete." });
    if (images) result.unsupportedContent.push(`${images} embedded image(s) were not extracted (no OCR on images inside DOCX).`);
    if (info.macros) result.unsupportedContent.push("Macros were detected and ignored. They are never executed.");
    if (info.embedded) result.unsupportedContent.push(`${info.embedded} embedded object(s) (e.g. spreadsheets) were ignored.`);
    if (info.headersFooters) result.formattingLoss.push("Headers and footers are not included in the extracted text.");
    if (blocks.some((b) => b.type === "table" && new Set(b.table?.rows.map((r) => r.length)).size > 1))
      result.warnings.push({ code: "TABLE_IRREGULAR", message: "At least one table has merged or irregular cells; review it manually." });
    for (const m of converted.messages.slice(0, 10))
      result.warnings.push({ code: m.type === "error" ? "DOCX_ERROR" : "DOCX_NOTICE", message: collapse(m.message).slice(0, 240) });
    return result;
  }
}
