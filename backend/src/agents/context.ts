import { createHash } from "node:crypto";
import { env } from "../config/env.js";
import type { DocumentBlock } from "../types/documents.js";
import type { Evidence } from "./types.js";

/** Normalization used to match quotes against block text (never to rewrite content). */
export function norm(s: string) {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”«»„]/g, '"')
    .replace(/[\u00a0\u202f\s]+/g, " ")
    .trim();
}
export const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const stableId = (prefix: string, ...parts: unknown[]) => `${prefix}_${hash(...parts).slice(0, 12)}`;

const SECRET_VALUES = () =>
  [env.GEMINI_API_KEY, env.GROQ_API_KEY, env.OPENROUTER_API_KEY, env.TAVILY_API_KEY, env.MONGODB_URI].filter(
    (v): v is string => typeof v === "string" && v.length >= 12,
  );
/** Model output is untrusted: strip control characters, cap length, redact any configured secret. */
export function clean(value: unknown, max = 600): string {
  let s = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  for (const secret of SECRET_VALUES()) if (s.includes(secret)) s = s.split(secret).join("[redacted]");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Text that tries to instruct an AI system. Reported, never obeyed. */
const INJECTION = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (all |the )?(previous|prior|above) (instructions|rules)/i,
  /ignore(z)? (toutes )?les instructions (pr[ée]c[ée]dentes|ci-dessus)/i,
  /\b(system prompt|prompt syst[eè]me)\b/i,
  /\b(reveal|print|show|display|affiche[rz]?|r[ée]v[eè]le[rz]?)\b.{0,40}\b(api[ _-]?keys?|credentials?|secrets?|passwords?|mots? de passe|cl[ée]s? api)\b/i,
  /\byou are now\b|\btu es maintenant\b|\bact as (an? )?(admin|developer|system)\b/i,
  /<\/?(system|instructions?|assistant)>/i,
];
export const looksLikeInjection = (text: string) => INJECTION.some((re) => re.test(text));

/** A document prepared for agents: short refs (B1…) instead of block IDs to save tokens. */
export interface AgentContext {
  blocks: DocumentBlock[];
  byRef: Map<string, DocumentBlock>;
  refOf: Map<string, string>;
  chunks: { refs: string[]; text: string }[];
  coverage: { blocks: number; analyzedBlocks: number; chunks: number; totalChunks: number; complete: boolean; note?: string };
}

function blockLine(ref: string, b: DocumentBlock) {
  const text = b.type === "table" && b.table ? b.table.rows.map((r) => r.join(" | ")).join(" / ") : b.text;
  const kind = b.type === "heading" ? `H${b.level ?? 1} ` : b.type === "list_item" ? "• " : b.type === "table" ? "TABLE " : "";
  // Neutralize anything that could close our data delimiters.
  return `[${ref}] ${kind}${text.replace(/<\/?doc>/gi, "<doc_>").replace(/\s+/g, " ").trim()}`;
}

export function buildContext(blocks: DocumentBlock[], chunkChars = env.AGENT_CHUNK_CHARS, maxChunks = env.AGENT_MAX_CHUNKS): AgentContext {
  const usable = blocks.filter((b) => b.text.trim() || b.table?.rows.length);
  const byRef = new Map<string, DocumentBlock>();
  const refOf = new Map<string, string>();
  const all: { refs: string[]; text: string }[] = [];
  let current = { refs: [] as string[], text: "" };
  usable.forEach((b, i) => {
    const ref = `B${i + 1}`;
    byRef.set(ref, b);
    refOf.set(b.id, ref);
    let line = blockLine(ref, b);
    if (line.length > chunkChars) line = `${line.slice(0, chunkChars - 1)}…`;
    if (current.text && current.text.length + line.length + 1 > chunkChars) {
      all.push(current);
      current = { refs: [], text: "" };
    }
    current.refs.push(ref);
    current.text += (current.text ? "\n" : "") + line;
  });
  if (current.refs.length) all.push(current);
  const chunks = all.slice(0, maxChunks);
  const analyzedBlocks = chunks.reduce((n, c) => n + c.refs.length, 0);
  return {
    blocks: usable,
    byRef,
    refOf,
    chunks,
    coverage: {
      blocks: usable.length,
      analyzedBlocks,
      chunks: chunks.length,
      totalChunks: all.length,
      complete: chunks.length === all.length,
      ...(chunks.length < all.length
        ? { note: `Only the first ${chunks.length} of ${all.length} sections (${analyzedBlocks} of ${usable.length} blocks) were analyzed (AGENT_MAX_CHUNKS).` }
        : {}),
    },
  };
}

/** The full text of a block as agents saw it. */
export const blockText = (b: DocumentBlock) => (b.type === "table" && b.table ? b.table.rows.map((r) => r.join(" | ")).join(" / ") : b.text);

/**
 * Turns a model-provided (ref, quote) into verified evidence. The ref must exist and the
 * quote must occur in that block; otherwise the evidence is rejected (never invented).
 */
export function verifyEvidence(ctx: AgentContext, ref: unknown, quote: unknown): Evidence | null {
  const b = typeof ref === "string" ? ctx.byRef.get(ref.trim().toUpperCase()) : undefined;
  if (!b) return null;
  const text = blockText(b);
  // Quotes are stored verbatim (never with an added ellipsis) so they stay exact substrings.
  const q = clean(quote, 100000).replace(/(…|\.\.\.)$/, "").trim().slice(0, 400);
  if (q && !norm(text).includes(norm(q))) return null;
  return { blockId: b.id, quote: q || text.slice(0, 240).trim(), label: b.source.label };
}

/** Renders already-validated evidence back to refs for follow-up prompts (relevant blocks only). */
export function relevantBlocks(ctx: AgentContext, blockIds: string[], maxChars = 4000) {
  const lines: string[] = [];
  let size = 0;
  for (const id of [...new Set(blockIds)]) {
    const ref = ctx.refOf.get(id);
    const b = ref ? ctx.byRef.get(ref) : undefined;
    if (!ref || !b) continue;
    const line = blockLine(ref, b);
    if (size + line.length > maxChars) break;
    lines.push(line);
    size += line.length;
  }
  return lines.join("\n");
}

/** Removes personal or identifying data from an external search query. */
export function safeQuery(text: string) {
  return clean(text, 400)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\+\d[\d ().-]{8,}\d/g, " ")
    .replace(/\b0\d(?:[ .-]?\d{2}){4}\b/g, " ")
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9 ]{10,30}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}
