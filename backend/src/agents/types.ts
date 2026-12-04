import { z } from "zod";
import type { ProviderId } from "../types/ai.js";

export const AGENT_IDS = ["analysis", "writing", "devils_advocate", "completion", "research", "verification", "consensus", "synthesis"] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export const ANALYSIS_MODES = ["quick", "deep", "targeted"] as const;
export type AnalysisMode = (typeof ANALYSIS_MODES)[number];
/** Targeted-mode tasks; dependencies are added by the orchestrator. */
export const ANALYSIS_TASKS = ["facts", "writing", "contradictions", "missing", "research", "verification", "summary"] as const;
export type AnalysisTask = (typeof ANALYSIS_TASKS)[number];

export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const CATEGORIES = [
  "grammar",
  "spelling",
  "readability",
  "reformulation",
  "contradiction",
  "date",
  "numerical",
  "unit",
  "logic",
  "missing_information",
  "external_verification",
  "security",
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Evidence {
  blockId: string;
  quote: string;
  label: string;
}
export interface Calculation {
  operation: string;
  operands: { value: number; unit?: string; evidence: Evidence }[];
  expected: number;
  declared: number;
  difference: number;
  unit?: string;
  declaredEvidence: Evidence;
}
export interface Finding {
  fid: string;
  agents: AgentId[];
  category: Category;
  severity: Severity;
  title: string;
  explanation: string;
  evidence: Evidence[];
  original?: string;
  proposed?: string;
  resolution?: string;
  question?: string;
  calculation?: Calculation;
  verification?: { status: "confirmed" | "rejected" | "uncertain"; agent: AgentId; provider?: string; model?: string; note: string };
  research?: { verdict: "supported" | "contradicted" | "insufficient"; note: string; citations: { title: string; url: string }[] };
  disagreement?: { positions: { agent: AgentId; view: string }[]; decision?: string; resolvedBy?: string };
  status: "open" | "confirmed" | "disputed" | "dismissed";
}
export interface Fact {
  fid: string;
  type: string;
  text: string;
  value?: number;
  unit?: string;
  date?: string;
  subject?: string;
  publicClaim?: boolean;
  /** Entity kind as stated by the Analysis agent (person, organization, location, event, concept). */
  kind?: string;
  /** Relationship facts: the related item and a short relation word, both as written. */
  object?: string;
  relation?: string;
  evidence: Evidence[];
}

export interface AgentDefinition {
  id: AgentId;
  name: string;
  provider: ProviderId | "tavily+gemini" | "deterministic";
  role: string;
}
export const AGENTS: AgentDefinition[] = [
  { id: "analysis", name: "Analysis", provider: "gemini", role: "Facts, entities, dates, quantities and relationships" },
  { id: "writing", name: "Writing", provider: "groq", role: "Grammar, spelling, readability and reformulation" },
  { id: "devils_advocate", name: "Devil's Advocate", provider: "groq", role: "Contradictions, numerical and logical inconsistencies" },
  { id: "completion", name: "Completion", provider: "groq", role: "Missing information and questions for the author" },
  { id: "research", name: "Research", provider: "tavily+gemini", role: "Optional external fact-checking with real citations" },
  { id: "verification", name: "Verification", provider: "openrouter", role: "Independent review of important findings" },
  { id: "consensus", name: "Consensus", provider: "deterministic", role: "Deduplicates findings and preserves disagreements" },
  { id: "synthesis", name: "Synthesis", provider: "gemini", role: "Structured summary and recommended actions" },
];

// ---------- LLM output schemas (compact keys; refs are B1, B2… ) ----------
const str = (max = 600) => z.preprocess((v) => (v === null || v === undefined ? "" : String(v)), z.string().max(4000)).transform((s) => s.slice(0, max));
const optNum = z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v.replace(/[^\d.-]/g, "")) : v), z.number().finite().nullable().optional());
const ref = z.preprocess((v) => String(v ?? ""), z.string().max(12));
const sev = z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(SEVERITIES).catch("medium"));
const list = <T extends z.ZodTypeAny>(item: T, max: number) =>
  z.preprocess((v) => (Array.isArray(v) ? v.slice(0, max) : []), z.array(z.unknown())).transform((items) =>
    items.flatMap((i) => {
      const r = item.safeParse(i);
      return r.success ? [r.data as z.infer<T>] : [];
    }),
  );
const quoteRef = z.object({ b: ref, q: str(400) });
const numRef = z.object({ v: optNum, b: ref, q: str(400), u: str(16).optional(), l: str(80).optional() });

export const analysisOutput = z.object({
  summary: str(800),
  facts: list(
    z.object({
      t: z.preprocess((v) => String(v ?? "claim").toLowerCase(), z.enum(["entity", "date", "quantity", "money", "percentage", "claim", "relationship"]).catch("claim")),
      text: str(300),
      v: optNum,
      u: str(16).optional(),
      d: str(10).optional(),
      s: str(120).optional(),
      b: ref,
      q: str(400),
      pub: z.boolean().optional().catch(false),
      k: z.preprocess((v) => (v == null || v === "" ? undefined : String(v).toLowerCase()), z.enum(["person", "organization", "location", "event", "concept"]).optional().catch(undefined)),
      o: str(120).optional(),
      r: str(60).optional(),
    }),
    80,
  ),
  checks: list(
    z.object({
      op: z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(["sum", "difference", "product", "quotient", "average", "percentage", "percent_of"])),
      label: str(160),
      operands: list(numRef, 20),
      declared: numRef,
    }),
    20,
  ),
  order: list(z.object({ label: str(160), first: z.object({ d: str(10), b: ref, q: str(400) }), second: z.object({ d: str(10), b: ref, q: str(400) }) }), 15),
});
export type AnalysisOutput = z.infer<typeof analysisOutput>;

export const reviewOutput = z.object({
  writing: list(
    z.object({
      b: ref,
      kind: z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(["grammar", "spelling", "readability", "reformulation"]).catch("grammar")),
      orig: str(400),
      fix: str(500),
      why: str(300),
      sev: sev.optional(),
    }),
    40,
  ),
  issues: list(
    z.object({
      kind: z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(["contradiction", "numerical", "logic", "date"]).catch("logic")),
      title: str(160),
      why: str(600),
      ev: list(quoteRef, 6),
      sev,
      fix: str(400).optional(),
    }),
    25,
  ),
  missing: list(z.object({ what: str(200), why: str(400), b: z.array(ref).max(6).optional().catch([]), question: str(300), sev: sev.optional() }), 15),
});
export type ReviewOutput = z.infer<typeof reviewOutput>;

export const verificationOutput = z.object({
  v: list(z.object({ id: str(12), verdict: z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(["confirmed", "rejected", "uncertain"]).catch("uncertain")), why: str(400) }), 20),
});
export const researchOutput = z.object({
  r: list(
    z.object({
      id: str(12),
      verdict: z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(["supported", "contradicted", "insufficient"]).catch("insufficient")),
      why: str(400),
      cites: z.array(z.coerce.number().int()).max(5).optional().catch([]),
    }),
    5,
  ),
});
export const consensusOutput = z.object({
  d: list(z.object({ id: str(12), decision: z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(["keep", "dismiss", "unresolved"]).catch("unresolved")), why: str(400) }), 10),
});
export const synthesisOutput = z.object({
  summary: str(1200),
  keyPoints: list(str(300), 8),
  actions: list(z.object({ text: str(300), priority: z.preprocess((v) => String(v ?? "").toLowerCase(), z.enum(["high", "medium", "low"]).catch("medium")), f: z.array(str(12)).max(10).optional().catch([]) }), 8),
});
