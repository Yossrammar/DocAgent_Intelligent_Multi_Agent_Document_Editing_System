import type { Evidence } from "../agents/types.js";

export const NODE_TYPES = [
  "fact",
  "person",
  "organization",
  "location",
  "date",
  "quantity",
  "financial_value",
  "concept",
  "event",
  "claim",
  "calculated_value",
] as const;
export const EDGE_TYPES = [
  "depends_on",
  "calculated_from",
  "contradicts",
  "supports",
  "references",
  "belongs_to",
  "occurs_before",
  "occurs_after",
  "equivalent_to",
  "related_to",
] as const;
export const ENTITY_TYPES = ["person", "organization", "location", "event", "concept"] as const;
/**
 * source_verified: the quote exists in the document (says nothing about truth).
 * consistent: passes a deterministic check. contradicted: conflicts with another value or a check.
 * confirmed / disputed: an independent model agreed / disagreed — never factual proof.
 * externally_supported / externally_refuted: web sources returned by Tavily.
 * unverified: proposed by optional AI enrichment; the quote exists, the relation is a model judgment.
 */
export const VERIFICATION = [
  "source_verified",
  "consistent",
  "contradicted",
  "confirmed",
  "disputed",
  "unresolved",
  "externally_supported",
  "externally_refuted",
  "unverified",
] as const;
export const ORIGINS = ["explicit", "inferred"] as const;
/** What produced an element: the Analysis agent's verified extraction, DocPulse's own rules, or optional AI enrichment. */
export type Derivation = "analysis" | "deterministic" | "enrichment";

export type NodeType = (typeof NODE_TYPES)[number];
export type EdgeType = (typeof EDGE_TYPES)[number];
export type Verification = (typeof VERIFICATION)[number];
export type Origin = (typeof ORIGINS)[number];

export interface Source extends Evidence {
  page?: number;
  /** Source passage as it was at generation time (snapshots stay readable after edits). */
  passage: string;
  documentVersion: number;
}
export interface CalculationMeta {
  cid: string;
  label: string;
  operation: string;
  operands: string[];
  /** Operand values as written (before unit scaling), in operation order. */
  operandValues: number[];
  declared: string;
  expected: number;
  declaredValue: number;
  unit?: string;
  consistent: boolean;
}
export interface TwinNode {
  nodeId: string;
  type: NodeType;
  label: string;
  value?: number | string;
  unit?: string;
  normalized?: string;
  /** Identity without the value, used to report modified facts between versions. */
  matchKey: string;
  subject?: string;
  aliases: string[];
  sources: Source[];
  factIds: string[];
  findingIds: string[];
  verification: Verification;
  origin: Origin;
  derivation: Derivation;
  calculation?: CalculationMeta;
}
export interface TwinEdge {
  edgeId: string;
  type: EdgeType;
  source: string;
  target: string;
  evidence: Evidence[];
  findingIds: string[];
  verification: Verification;
  origin: Origin;
  derivation: Derivation;
  calculation?: { cid: string; operation: string; operandIndex: number; operandCount: number };
  note?: string;
}
export interface IntegrityIssue {
  code: string;
  message: string;
  nodes?: string[];
  edges?: string[];
}
export interface IntegrityReport {
  valid: boolean;
  errors: IntegrityIssue[];
  warnings: IntegrityIssue[];
  checks: Record<string, boolean>;
  cycles: string[][];
}
