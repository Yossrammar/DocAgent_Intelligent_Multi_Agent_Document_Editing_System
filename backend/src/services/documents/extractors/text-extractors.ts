import type { ExtractionResult, Extractor } from "../../../types/documents.js";
import { decodeText } from "../file-validation.js";
import { normalizeText, parseMarkdown, parsePlainText } from "../structure.js";

const base = (): Pick<ExtractionResult, "pages" | "warnings" | "unsupportedContent" | "formattingLoss"> => ({
  pages: [],
  warnings: [],
  unsupportedContent: [],
  formattingLoss: [],
});

export class PlainTextExtractor implements Extractor {
  readonly kinds = ["txt"] as const;
  async extract(input: Buffer): Promise<ExtractionResult> {
    const { text, encoding } = decodeText(input);
    const result: ExtractionResult = {
      ...base(),
      method: "native",
      blocks: parsePlainText(normalizeText(text), "txt"),
      metadata: { encoding, lines: text.split(/\r?\n/).length },
    };
    if (encoding !== "utf-8")
      result.warnings.push({ code: "ENCODING_FALLBACK", message: "The file is not valid UTF-8; it was decoded as Windows-1252. Check accented characters." });
    result.formattingLoss.push("Plain text carries no headings or styles; none were inferred.");
    return result;
  }
}

export class MarkdownExtractor implements Extractor {
  readonly kinds = ["markdown"] as const;
  async extract(input: Buffer): Promise<ExtractionResult> {
    const { text, encoding } = decodeText(input);
    const parsed = parseMarkdown(normalizeText(text), "markdown");
    const result: ExtractionResult = {
      ...base(),
      method: "native",
      blocks: parsed.blocks,
      metadata: { encoding, lines: text.split(/\r?\n/).length, codeBlocks: parsed.codeBlocks },
    };
    if (parsed.droppedHtml)
      result.unsupportedContent.push(`${parsed.droppedHtml} raw HTML fragment(s) were ignored for safety.`);
    if (parsed.codeBlocks)
      result.formattingLoss.push(`${parsed.codeBlocks} code block(s) kept as unformatted text.`);
    if (/!\[[^\]]*\]\(/.test(text)) result.unsupportedContent.push("Images referenced in Markdown are not fetched; their alt text is kept.");
    result.formattingLoss.push("Inline emphasis, links and code spans are reduced to plain text.");
    if (encoding !== "utf-8")
      result.warnings.push({ code: "ENCODING_FALLBACK", message: "The file is not valid UTF-8; it was decoded as Windows-1252." });
    return result;
  }
}

/** Direct text input: light Markdown support (# headings, lists, tables). */
export class DirectTextExtractor implements Extractor {
  readonly kinds = ["text_input"] as const;
  async extract(input: Buffer): Promise<ExtractionResult> {
    const parsed = parseMarkdown(normalizeText(input.toString("utf8")), "text_input");
    const result: ExtractionResult = {
      ...base(),
      method: "direct_input",
      blocks: parsed.blocks,
      metadata: { input: "direct text" },
    };
    if (parsed.droppedHtml)
      result.unsupportedContent.push(`${parsed.droppedHtml} raw HTML fragment(s) were ignored for safety.`);
    return result;
  }
}
