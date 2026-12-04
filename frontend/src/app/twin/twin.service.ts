import { inject, Injectable, signal } from "@angular/core";
import { HttpClient, HttpParams } from "@angular/common/http";
import { firstValueFrom } from "rxjs";
import { ApiService } from "../api.service";
import type { Finding } from "../analysis/analysis.service";

export type NodeType =
  | "fact"
  | "person"
  | "organization"
  | "location"
  | "date"
  | "quantity"
  | "financial_value"
  | "concept"
  | "event"
  | "claim"
  | "calculated_value";
export type Verification =
  | "source_verified"
  | "consistent"
  | "contradicted"
  | "confirmed"
  | "disputed"
  | "unresolved"
  | "externally_supported"
  | "externally_refuted"
  | "unverified";

export interface Source {
  blockId: string;
  quote: string;
  label: string;
  page?: number;
  passage: string;
  documentVersion: number;
  currentState?: "unchanged" | "quote_present" | "edited" | "removed";
}
export interface TwinNode {
  nodeId: string;
  type: NodeType;
  label: string;
  value?: number | string;
  unit?: string;
  normalized?: string;
  subject?: string;
  aliases: string[];
  sources: Source[];
  findingIds: string[];
  verification: Verification;
  origin: "explicit" | "inferred";
  derivation: string;
  calculation?: { cid: string; label: string; operation: string; operands: string[]; operandValues: number[]; declared: string; expected: number; declaredValue: number; unit?: string; consistent: boolean };
}
export interface NodeRef {
  nodeId: string;
  label: string;
  type: NodeType;
  normalized?: string;
  verification?: Verification;
}
export interface TwinEdge {
  edgeId: string;
  type: string;
  source: string;
  target: string;
  evidence: { blockId: string; quote: string; label: string }[];
  findingIds: string[];
  verification: Verification;
  origin: "explicit" | "inferred";
  derivation: string;
  calculation?: { cid: string; operation: string; operandIndex: number; operandCount: number };
  note?: string;
  sourceNode?: NodeRef | null;
  targetNode?: NodeRef | null;
}
export interface Statistics {
  nodes: number;
  edges: number;
  facts: number;
  entities: number;
  relationships: number;
  contradictions: number;
  calculations: number;
  calculationDependencies: number;
  verified: number;
  unresolved: number;
  sourceVerifiedOnly: number;
  explicitEdges: number;
  inferredEdges: number;
  enrichedEdges: number;
  sources: number;
  byNodeType: Record<string, number>;
  byEdgeType: Record<string, number>;
  byVerification: Record<string, number>;
}
export interface Issue {
  code: string;
  message: string;
  nodes?: string[];
}
export interface Integrity {
  valid: boolean;
  errors: Issue[];
  warnings: Issue[];
  checks: Record<string, boolean>;
  cycles: string[][];
}
export interface Twin {
  id: string;
  documentId: string;
  documentTitle?: string;
  documentVersion: number;
  version: number;
  status: "generating" | "completed" | "failed";
  analysisRunId: string;
  analysis?: { id: string; mode: string; status: string; completedAt?: string };
  coverage?: { complete: boolean; factsUsed: number; findingsUsed: number; calculations: number; dateOrders: number; calculationsAvailable: boolean; unresolvedEntities: number; notes: string[]; analysis?: { blocks: number; analyzedBlocks: number; complete: boolean } | null };
  statistics?: Statistics;
  integrity?: Integrity;
  enrichment?: { enabled: boolean; status: string; note: string; requests: number; model?: string } | null;
  error?: { code: string; message: string };
  generatedAt?: string;
  durationMs?: number;
  createdAt: string;
  stale?: boolean;
}
export interface Freshness {
  stale: boolean;
  reasons: string[];
  currentDocumentVersion: number | null;
  newerAnalysisId: string | null;
}
export interface NodeDetail {
  node: TwinNode & { sources: Source[] };
  relationships: (TwinEdge & { direction: "incoming" | "outgoing"; other: NodeRef | null })[];
  findings: Finding[];
  dependencies: { upstream: NodeRef[]; downstream: NodeRef[] };
}
export interface Comparison {
  from: { id: string; version: number; documentVersion: number };
  to: { id: string; version: number; documentVersion: number };
  summary: { added: number; removed: number; modified: number; unchanged: number; edgesAdded: number; edgesRemoved: number; verificationChanged: number };
  added: TwinNode[];
  removed: TwinNode[];
  modified: { label: string; type: string; before: TwinNode; after: TwinNode }[];
  verificationChanged: { nodeId: string; label: string; before: string; after: string }[];
}
export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}
export interface TwinProgress {
  twinId: string;
  documentId: string;
  version: number;
  stage: string;
  message: string;
  status: string;
}

export const NODE_TYPE_NAMES: Record<string, string> = {
  fact: "Fact",
  person: "Person",
  organization: "Organization",
  location: "Location",
  date: "Date",
  quantity: "Quantity",
  financial_value: "Financial value",
  concept: "Concept",
  event: "Event",
  claim: "Claim",
  calculated_value: "Calculated value",
};
export const EDGE_TYPE_NAMES: Record<string, string> = {
  depends_on: "depends on",
  calculated_from: "calculated from",
  contradicts: "contradicts",
  supports: "supports",
  references: "references",
  belongs_to: "belongs to",
  occurs_before: "occurs before",
  occurs_after: "occurs after",
  equivalent_to: "equivalent to",
  related_to: "related to",
};
export const VERIFICATION_NAMES: Record<string, string> = {
  source_verified: "Source-verified",
  consistent: "Consistent",
  contradicted: "Contradicted",
  confirmed: "Model-confirmed",
  disputed: "Disputed",
  unresolved: "Unresolved",
  externally_supported: "Web-supported",
  externally_refuted: "Web-refuted",
  unverified: "Unverified (AI)",
};
export const VERIFICATION_TONE: Record<string, "ok" | "warn" | "bad" | "muted"> = {
  source_verified: "muted",
  consistent: "ok",
  contradicted: "bad",
  confirmed: "ok",
  disputed: "warn",
  unresolved: "warn",
  externally_supported: "ok",
  externally_refuted: "bad",
  unverified: "muted",
};
export const OPERATION_SYMBOL: Record<string, string> = { sum: "+", difference: "−", product: "×", quotient: "÷", average: "avg", percentage: "÷ (%)", percent_of: "% of" };

/** Client for the Digital Twin API plus genuine generation progress over Socket.IO. */
@Injectable({ providedIn: "root" })
export class TwinService {
  private http = inject(HttpClient);
  private api = inject(ApiService);
  readonly progress = signal<Record<string, TwinProgress>>({});
  readonly changes = signal(0);

  constructor() {
    this.api.socket.on("twin:progress", (e: TwinProgress) => {
      this.progress.update((all) => ({ ...all, [e.documentId]: e }));
      if (e.status !== "generating") this.changes.update((n) => n + 1);
    });
    this.api.socket.on("analysis:outdated", () => this.changes.update((n) => n + 1));
  }
  latest() {
    return firstValueFrom(this.http.get<{ items: Twin[] }>("/api/twins"));
  }
  generate(documentId: string, body: { enrich: boolean; consent?: boolean; analysisId?: string }) {
    return firstValueFrom(this.http.post<{ twin: Twin; reused: boolean }>(`/api/documents/${encodeURIComponent(documentId)}/twin`, body));
  }
  current(documentId: string) {
    return firstValueFrom(this.http.get<{ twin: Twin | null; freshness: Freshness | null }>(`/api/documents/${encodeURIComponent(documentId)}/twin`));
  }
  versions(documentId: string) {
    return firstValueFrom(this.http.get<{ items: Twin[] }>(`/api/documents/${encodeURIComponent(documentId)}/twins`));
  }
  get(id: string) {
    return firstValueFrom(this.http.get<{ twin: Twin; freshness: Freshness }>(`/api/twins/${encodeURIComponent(id)}`));
  }
  nodes(id: string, q: { type?: string; verification?: string; q?: string; page?: number; limit?: number }) {
    return firstValueFrom(this.http.get<Page<TwinNode>>(`/api/twins/${encodeURIComponent(id)}/nodes`, { params: params(q) }));
  }
  edges(id: string, q: { type?: string; origin?: string; node?: string; page?: number; limit?: number }) {
    return firstValueFrom(this.http.get<Page<TwinEdge>>(`/api/twins/${encodeURIComponent(id)}/edges`, { params: params(q) }));
  }
  node(id: string, nodeId: string) {
    return firstValueFrom(this.http.get<NodeDetail>(`/api/twins/${encodeURIComponent(id)}/nodes/${encodeURIComponent(nodeId)}`));
  }
  validate(id: string) {
    return firstValueFrom(this.http.get<Integrity & { checkedAt: string }>(`/api/twins/${encodeURIComponent(id)}/validate`));
  }
  compare(id: string, other: string) {
    return firstValueFrom(this.http.get<Comparison>(`/api/twins/${encodeURIComponent(id)}/compare/${encodeURIComponent(other)}`));
  }
}
function params(q: Record<string, string | number | undefined>) {
  let p = new HttpParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p = p.set(k, v);
  return p;
}
