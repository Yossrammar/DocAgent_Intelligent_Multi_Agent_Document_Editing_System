import { createHash, randomBytes } from "node:crypto";
import { Lexer, type Token, type Tokens } from "marked";
import type {
  DocumentBlock,
  DocumentStats,
  ExtractionResult,
  QualityReport,
  RawBlock,
  SourceOrigin,
} from "../../types/documents.js";

export const LOW_OCR_CONFIDENCE = 60;
export const QUALITY_DISCLAIMER =
  "Extraction quality describes how faithfully text was read from the file. It says nothing about whether the document's content is factually accurate.";

/** Unicode NFC, LF line endings, no trailing spaces, collapsed blank runs. */
export function normalizeText(text: string) {
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/ /g, " ")
    .replace(/[\t\f\v ]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
export const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

const BULLET = /^\s*([•●▪◦‣∙·*+\-–—]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s+(?=\S)/;
export function listMarker(line: string) {
  const m = BULLET.exec(line);
  if (!m) return undefined;
  const marker = m[1];
  return {
    marker,
    ordered: /\d|[a-zA-Z]/.test(marker),
    text: line.slice(m[0].length).trim(),
  };
}

/** Plain text: paragraphs split on blank lines, bullet lines become list items. Headings are never guessed. */
export function parsePlainText(text: string, origin: SourceOrigin): RawBlock[] {
  const blocks: RawBlock[] = [];
  const lines = text.split("\n");
  let buffer: string[] = [];
  let startLine = 0;
  const flush = () => {
    if (!buffer.length) return;
    const index = blocks.length + 1;
    blocks.push({
      type: "paragraph",
      text: collapse(buffer.join(" ")),
      source: { origin, line: startLine, blockIndex: index, label: `Line ${startLine}, paragraph ${index}` },
    });
    buffer = [];
  };
  lines.forEach((line, i) => {
    if (!line.trim()) return flush();
    const item = listMarker(line);
    if (item) {
      flush();
      const index = blocks.length + 1;
      blocks.push({
        type: "list_item",
        text: item.text,
        ordered: item.ordered,
        marker: item.marker,
        source: { origin, line: i + 1, blockIndex: index, label: `Line ${i + 1}, list item ${index}` },
      });
      return;
    }
    if (!buffer.length) startLine = i + 1;
    buffer.push(line);
  });
  flush();
  return blocks;
}

function inlineText(tokens: Token[] | undefined, fallback: string): string {
  if (!tokens) return fallback;
  return tokens
    .map((t) => {
      if (t.type === "html") return "";
      if (t.type === "br") return "\n";
      if (t.type === "image") return (t as Tokens.Image).text;
      if ("tokens" in t && t.tokens) return inlineText(t.tokens, (t as Tokens.Text).text);
      return (t as Tokens.Text).text ?? "";
    })
    .join("");
}

/**
 * Markdown (files, direct input and user edits). Uses marked's lexer only:
 * nothing is rendered to HTML, raw HTML is dropped and reported.
 */
export function parseMarkdown(
  text: string,
  origin: SourceOrigin,
  labelPrefix = "Line",
): { blocks: RawBlock[]; droppedHtml: number; codeBlocks: number } {
  const tokens = new Lexer({ gfm: true }).lex(text);
  const blocks: RawBlock[] = [];
  let section = 0;
  let droppedHtml = 0;
  let codeBlocks = 0;
  const push = (block: Omit<RawBlock, "source">, at: number) => {
    const index = blocks.length + 1;
    const label =
      origin === "text_input"
        ? `Direct text input, paragraph ${index}`
        : origin === "user_edit"
          ? `User edit, block ${index}`
          : `${labelPrefix} ${at}${section ? `, section ${section}` : ""}, block ${index}`;
    blocks.push({
      ...block,
      text: block.text.trim(),
      source: { origin, line: at, blockIndex: index, ...(section ? { section } : {}), label },
    });
  };
  const walk = (list: Token[], startLine: number) => {
    let current = startLine;
    for (const token of list) {
      const at = current + (token.raw.match(/^\n*/)?.[0].length ?? 0);
      switch (token.type) {
        case "heading": {
          section += 1;
          const h = token as Tokens.Heading;
          push({ type: "heading", level: h.depth, text: collapse(inlineText(h.tokens, h.text)) }, at);
          break;
        }
        case "paragraph": {
          const p = token as Tokens.Paragraph;
          const value = collapse(inlineText(p.tokens, p.text));
          if (value) push({ type: "paragraph", text: value }, at);
          break;
        }
        case "text": {
          const value = collapse((token as Tokens.Text).text);
          if (value) push({ type: "paragraph", text: value }, at);
          break;
        }
        case "list": {
          const l = token as Tokens.List;
          let itemLine = at;
          l.items.forEach((item, i) => {
            const value = collapse(
              inlineText(item.tokens.filter((t) => t.type !== "list"), item.text.split("\n")[0]),
            );
            if (value)
              push(
                {
                  type: "list_item",
                  text: value,
                  ordered: l.ordered,
                  marker: l.ordered ? `${(Number(l.start) || 1) + i}.` : "-",
                },
                itemLine,
              );
            const nested = item.tokens.filter((t) => t.type === "list");
            if (nested.length) walk(nested, itemLine + 1);
            itemLine += (item.raw.match(/\n/g) ?? []).length;
          });
          break;
        }
        case "table": {
          const t = token as Tokens.Table;
          const rows = [
            t.header.map((c) => collapse(inlineText(c.tokens, c.text))),
            ...t.rows.map((r) => r.map((c) => collapse(inlineText(c.tokens, c.text)))),
          ];
          push({ type: "table", text: rows.map((r) => r.join(" | ")).join("\n"), table: { rows } }, at);
          break;
        }
        case "blockquote": {
          const b = token as Tokens.Blockquote;
          walk(b.tokens, at);
          break;
        }
        case "code": {
          codeBlocks += 1;
          const c = token as Tokens.Code;
          if (c.text.trim()) push({ type: "unknown", text: c.text }, at);
          break;
        }
        case "html":
          droppedHtml += 1;
          break;
        default:
          break;
      }
      current += (token.raw.match(/\n/g) ?? []).length;
    }
  };
  walk(tokens, 1);
  return { blocks, droppedHtml, codeBlocks };
}

/** Blocks → editable Markdown-like text (headings '#', lists '-', tables '|'). */
export function serializeBlocks(blocks: Pick<RawBlock, "type" | "text" | "level" | "ordered" | "marker" | "table">[]) {
  let out = "";
  blocks.forEach((b, i) => {
    let text: string;
    if (b.type === "heading") text = `${"#".repeat(Math.min(6, Math.max(1, b.level ?? 1)))} ${b.text}`;
    else if (b.type === "list_item")
      text = `${b.ordered ? (/^\d+[.)]$/.test(b.marker ?? "") ? b.marker : "1.") : "-"} ${b.text}`;
    else if (b.type === "table" && b.table?.rows.length) {
      const rows = b.table.rows;
      const width = Math.max(...rows.map((r) => r.length));
      const line = (r: string[]) =>
        `| ${Array.from({ length: width }, (_, k) => (r[k] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
      text = [line(rows[0]), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
    } else text = b.text;
    const previous = blocks[i - 1];
    out += i === 0 ? "" : previous?.type === "list_item" && b.type === "list_item" ? "\n" : "\n\n";
    out += text;
  });
  return out;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 12);

/** Assigns deterministic ids (same file ⇒ same ids), order and parent heading. */
export function finalizeBlocks(raw: RawBlock[], seed: string): DocumentBlock[] {
  const stack: { level: number; id: string }[] = [];
  return raw.map((block, order) => {
    const id = `b_${hash(`${seed}:${order}:${block.type}:${block.text}`)}`;
    let parentId: string | undefined;
    if (block.type === "heading") {
      const level = block.level ?? 1;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      parentId = stack[stack.length - 1]?.id;
      stack.push({ level, id });
    } else parentId = stack[stack.length - 1]?.id;
    return { ...block, id, order, ...(parentId ? { parentId } : {}), status: "extracted" as const };
  });
}

function similarity(a: string, b: string) {
  const grams = (s: string) => {
    const w = s.toLowerCase().split(/\s+/).filter(Boolean);
    const set = new Map<string, number>();
    for (let i = 0; i < Math.max(1, w.length - 1); i++) {
      const g = w.length > 1 ? `${w[i]} ${w[i + 1]}` : (w[0] ?? "");
      set.set(g, (set.get(g) ?? 0) + 1);
    }
    return set;
  };
  const x = grams(a);
  const y = grams(b);
  let overlap = 0;
  let total = 0;
  for (const [g, n] of x) {
    overlap += Math.min(n, y.get(g) ?? 0);
    total += n;
  }
  for (const n of y.values()) total += n;
  return total ? (2 * overlap) / total : 0;
}

/**
 * Re-parses edited text and keeps traceability: unchanged blocks keep their id
 * and source; modified blocks keep the id of the block they derive from
 * (status "edited"); genuinely new blocks receive a fresh "n_" id.
 */
export function reconcileEdit(content: string, previous: DocumentBlock[]): DocumentBlock[] {
  const parsed = parseMarkdown(normalizeText(content), "user_edit").blocks;
  const unused = new Set(previous.map((_, i) => i));
  const key = (b: { type: string; text: string }) => `${b.type === "caption" ? "paragraph" : b.type}\u0000${collapse(b.text)}`;
  const exact = new Map<string, number[]>();
  previous.forEach((b, i) => exact.set(key(b), [...(exact.get(key(b)) ?? []), i]));
  const result: (DocumentBlock | null)[] = parsed.map(() => null);
  // Pass 1: exact matches (also catches moved blocks).
  parsed.forEach((block, i) => {
    const candidates = exact.get(key(block))?.filter((j) => unused.has(j));
    if (!candidates?.length) return;
    const j = candidates[0];
    unused.delete(j);
    const prior = previous[j];
    result[i] = { ...prior, type: prior.type === "caption" && block.type === "paragraph" ? "caption" : block.type, text: block.text, order: i };
  });
  // Pass 2: similar text near the same position ⇒ edited version of that block.
  parsed.forEach((block, i) => {
    if (result[i]) return;
    let best = -1;
    let score = 0.45;
    for (const j of unused) {
      if (Math.abs(j - i) > 25) continue;
      const s = similarity(block.text, previous[j].text);
      if (s > score) {
        score = s;
        best = j;
      }
    }
    if (best >= 0) {
      unused.delete(best);
      const prior = previous[best];
      const { parentId: _p, ...rest } = prior;
      result[i] = {
        ...rest,
        ...block,
        source: prior.source,
        page: prior.page,
        ocrConfidence: undefined,
        id: prior.id,
        order: i,
        status: "edited",
        originId: prior.originId ?? prior.id,
      };
      return;
    }
    result[i] = { ...block, id: `n_${randomBytes(6).toString("hex")}`, order: i, status: "new" };
  });
  // Recompute heading hierarchy for the edited structure.
  const stack: { level: number; id: string }[] = [];
  return (result as DocumentBlock[]).map((b) => {
    const { parentId: _old, ...block } = b;
    let parentId: string | undefined;
    if (block.type === "heading") {
      while (stack.length && stack[stack.length - 1].level >= (block.level ?? 1)) stack.pop();
      parentId = stack[stack.length - 1]?.id;
      stack.push({ level: block.level ?? 1, id: block.id });
    } else parentId = stack[stack.length - 1]?.id;
    return { ...block, ...(parentId ? { parentId } : {}) };
  });
}

export function computeStats(blocks: DocumentBlock[], text: string, result?: ExtractionResult): DocumentStats {
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
  return {
    words,
    characters: text.length,
    charactersNoSpaces: text.replace(/\s/g, "").length,
    paragraphs: blocks.filter((b) => b.type === "paragraph").length,
    headings: blocks.filter((b) => b.type === "heading").length,
    listItems: blocks.filter((b) => b.type === "list_item").length,
    tables: blocks.filter((b) => b.type === "table").length,
    blocks: blocks.length,
    ...(result?.pageCount ? { pages: result.pageCount } : {}),
    ocrPages: result?.pages.filter((p) => p.method === "ocr").length ?? 0,
    readingMinutes: Math.max(words ? 1 : 0, Math.round(words / 230)),
  };
}

const STOP = {
  en: new Set("the and of to in is that for it with as was on are be by this have from or an not which at but they his her their were been has would will can".split(" ")),
  fr: new Set("le la les et des du de un une est que qui dans pour pas sur au aux avec ce cette il elle sont ont par plus ne se nous vous leur été être".split(" ")),
};
/**
 * Conservative stop-word vote between French and English only. Returns
 * undefined unless there is enough text and a clear margin.
 */
export function detectLanguage(text: string): { code: "fr" | "en"; method: string } | undefined {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 30) return undefined;
  let en = 0;
  let fr = 0;
  for (const w of words.slice(0, 20000)) {
    if (STOP.en.has(w)) en++;
    if (STOP.fr.has(w)) fr++;
  }
  const [code, top, other] = en >= fr ? (["en", en, fr] as const) : (["fr", fr, en] as const);
  if (top < words.length * 0.05 || top < 1.5 * other) return undefined;
  return { code, method: "stop-word frequency (French/English only)" };
}

export function qualityReport(blocks: DocumentBlock[], result: ExtractionResult): QualityReport {
  const ocr = result.pages.filter((p) => p.method === "ocr");
  const confidences = blocks.map((b) => b.ocrConfidence).filter((c): c is number => typeof c === "number");
  return {
    readable: blocks.some((b) => /[\p{L}\p{N}]{2,}/u.test(b.text)),
    emptyPages: result.pages.filter((p) => p.method === "empty").map((p) => p.number),
    ocrPages: ocr.map((p) => p.number),
    ...(confidences.length
      ? { ocrMeanConfidence: Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 10) / 10 }
      : {}),
    lowConfidenceBlocks: blocks
      .filter((b) => typeof b.ocrConfidence === "number" && b.ocrConfidence < LOW_OCR_CONFIDENCE)
      .map((b) => ({ blockId: b.id, ...(b.page ? { page: b.page } : {}), confidence: b.ocrConfidence as number })),
    tablesToReview: blocks
      .filter((b) => b.type === "table" && (b.table?.rows ?? []).some((r) => r.length !== b.table?.rows[0].length || r.every((c) => !c)))
      .map((b) => b.id),
    unsupportedContent: result.unsupportedContent,
    formattingLoss: result.formattingLoss,
    ocrWarnings: result.warnings.filter((w) => w.code.startsWith("OCR")).map((w) => w.message),
    disclaimer: QUALITY_DISCLAIMER,
  };
}
