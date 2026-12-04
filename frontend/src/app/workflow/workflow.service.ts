import { Injectable, inject } from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { firstValueFrom } from "rxjs";
import type { Evidence, Finding } from "../analysis/analysis.service";
import type { TwinEdge, TwinNode, Twin, Freshness } from "../twin/twin.service";

export type ProposalStatus = "pending" | "applied" | "rejected" | "stale";
export interface Proposal {
  id: string;
  documentId: string;
  baseVersion: number;
  blockId: string;
  kind: "replace" | "insert";
  original: string;
  proposed: string;
  source: "finding" | "assistant" | "simulation" | "manual";
  runId?: string;
  fid?: string;
  reason?: string;
  status: ProposalStatus;
  appliedVersion?: number;
  note?: string;
  createdAt: string;
}
export type ReviewFinding = Finding & { runId: string; action: "correction" | "contradiction" | "missing" | "note"; review: { decision: string; note?: string; at: string; appliedVersion?: number } | null };
export interface ReviewOverview {
  document: { id: string; version: number; title: string };
  run: { id: string; status: string; documentVersion: number; outdated: boolean; completedAt?: string } | null;
  findings: ReviewFinding[];
  proposals: Proposal[];
}
export type NewProposal = Pick<Proposal, "blockId" | "kind" | "proposed" | "source"> & Partial<Pick<Proposal, "original" | "runId" | "fid" | "reason">>;
export interface Revision {
  version: number;
  source: string;
  note?: string;
  createdAt: string;
  summary?: { edited: number; added: number };
}

export const ASSISTANT_MODES = [
  { id: "ask", label: "Ask", hint: "Question about the document" },
  { id: "grammar", label: "Grammar", hint: "Correct grammar and spelling" },
  { id: "rephrase", label: "Rephrase", hint: "Clearer, professional wording" },
  { id: "simplify", label: "Simplify", hint: "Plain language" },
  { id: "contradictions", label: "Contradictions", hint: "Explain detected conflicts" },
  { id: "missing", label: "Missing info", hint: "What the document lacks" },
  { id: "summary", label: "Summary", hint: "Structured summary" },
  { id: "improve", label: "Improve", hint: "Improvement suggestions" },
] as const;
export type AssistantMode = (typeof ASSISTANT_MODES)[number]["id"];
export interface StructuredSummary {
  title: string;
  purpose: string;
  keyPoints: string[];
  figures: string[];
  dates: string[];
  openIssues: string[];
}
export interface AssistantReply {
  answer: string;
  citations: Evidence[];
  edits: { blockId: string; label: string; original: string; proposed: string; reason: string }[];
  questions: string[];
  summary: StructuredSummary | null;
  refs: Record<string, string>;
  context: { version: number; blocks: number; totalBlocks: number; facts: number; findings: number; analysisVersion: number | null };
  provider: string;
  model: string;
  cached: boolean;
  dropped: number;
}
export interface Passport {
  generatedAt: string;
  disclaimer: string;
  document: { id: string; title: string; version: number; kind: string; language: string | null; checksum: string; importedAt: string; editedAt: string | null };
  status: string;
  analysis: { id: string; date: string; mode: string; status: string; documentVersion: number; outdated: boolean } | null;
  issues: { detected: number; byCategory: Record<string, number>; resolved: number; rejected: number; open: number };
  remaining: { contradictions: { title: string; severity: string }[]; missingInformation: { title: string; question: string | null }[] };
  verification: { findings: Record<string, number>; twin: { version: number; documentVersion: number; integrityValid: boolean | null; contradictions: number | null } | null };
  modifications: { proposals: number; applied: number; rejected: number; pending: number; stale: number; history: Revision[] };
  limitations: string[];
}
export const PASSPORT_STATUS: Record<string, { text: string; tone: string }> = {
  not_analyzed: { text: "Not analyzed", tone: "muted" },
  analysis_outdated: { text: "Analysis outdated", tone: "warn" },
  open_critical_issues: { text: "High-severity issues open", tone: "bad" },
  open_issues: { text: "Open issues remain", tone: "warn" },
  all_findings_reviewed: { text: "All findings reviewed", tone: "ok" },
  no_findings: { text: "No issues detected by the checks that ran", tone: "ok" },
};
export interface SimulationChange {
  nodeId: string;
  label: string;
  type: string;
  role: "input" | "calculated" | "stated";
  unit?: string;
  before: number;
  after: number;
  formula?: string;
}
export interface Simulation {
  twinId: string;
  documentId: string;
  documentVersion: number;
  freshness: Freshness;
  input: { nodeId: string; label: string; before: number; after: number; unit?: string };
  changes: SimulationChange[];
  passages: { nodeId: string; blockId: string; label: string; original: string; proposed: string }[];
  affectedNodeIds: string[];
  issues: { code: string; message: string; nodeId?: string }[];
  proposals: Proposal[];
  rejected: string[];
}
export interface Graph {
  twin: Twin;
  freshness: Freshness;
  nodes: TwinNode[];
  edges: TwinEdge[];
  truncated: boolean;
}

@Injectable({ providedIn: "root" })
export class WorkflowService {
  private http = inject(HttpClient);
  private doc = (id: string) => `/api/documents/${encodeURIComponent(id)}`;

  review(id: string) {
    return firstValueFrom(this.http.get<ReviewOverview>(`${this.doc(id)}/review`));
  }
  propose(id: string, p: NewProposal) {
    return firstValueFrom(this.http.post<{ proposal: Proposal }>(`${this.doc(id)}/proposals`, p));
  }
  apply(id: string, ids: string[], baseVersion: number) {
    return firstValueFrom(this.http.post<{ document: { version: number }; applied: number }>(`${this.doc(id)}/proposals/apply`, { ids, baseVersion }));
  }
  reject(id: string, proposalId: string, note?: string) {
    return firstValueFrom(this.http.post<{ proposal: Proposal }>(`${this.doc(id)}/proposals/${encodeURIComponent(proposalId)}/reject`, note ? { note } : {}));
  }
  decide(id: string, runId: string, fid: string, decision: "rejected" | "resolved", note?: string) {
    return firstValueFrom(this.http.post(`${this.doc(id)}/findings/${encodeURIComponent(runId)}/${encodeURIComponent(fid)}/decision`, { decision, ...(note ? { note } : {}) }));
  }
  revisions(id: string) {
    return firstValueFrom(this.http.get<{ current: number; items: Revision[] }>(`${this.doc(id)}/revisions`));
  }
  ask(id: string, body: { message: string; mode: AssistantMode; blockIds?: string[]; history?: { role: "user" | "assistant"; content: string }[] }) {
    return firstValueFrom(this.http.post<AssistantReply>(`${this.doc(id)}/assistant`, { ...body, consent: true }));
  }
  passport(id: string) {
    return firstValueFrom(this.http.get<Passport>(`${this.doc(id)}/passport`));
  }
  summaries(id: string) {
    return firstValueFrom(this.http.get<{ items: { id: string; version: number; data: StructuredSummary; createdAt: string }[] }>(`${this.doc(id)}/summaries`));
  }
  exportUrl(id: string, format: "pdf" | "json", opts: { summary?: boolean; passport?: boolean } = {}) {
    const q = new URLSearchParams();
    if (opts.summary !== undefined) q.set("summary", String(opts.summary));
    if (format === "pdf" && opts.passport !== undefined) q.set("passport", String(opts.passport));
    return `${this.doc(id)}/export.${format}${q.size ? `?${q}` : ""}`;
  }
  graph(twinId: string) {
    return firstValueFrom(this.http.get<Graph>(`/api/twins/${encodeURIComponent(twinId)}/graph`));
  }
  simulate(twinId: string, nodeId: string, value: number, propose = false) {
    return firstValueFrom(this.http.post<Simulation>(`/api/twins/${encodeURIComponent(twinId)}/simulate`, { nodeId, value, propose }));
  }
}

/** Word-level difference (LCS) for readable original/proposed comparisons. */
export function wordDiff(a: string, b: string): { t: "same" | "del" | "ins"; s: string }[] {
  const x = a.split(/(\s+)/);
  const y = b.split(/(\s+)/);
  if (x.length * y.length > 250000) return [{ t: "del", s: a }, { t: "ins", s: b }];
  const dp = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { t: "same" | "del" | "ins"; s: string }[] = [];
  const push = (t: "same" | "del" | "ins", s: string) => (out.at(-1)?.t === t ? (out.at(-1)!.s += s) : out.push({ t, s }));
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { push("same", x[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) push("del", x[i++]);
    else push("ins", y[j++]);
  }
  while (i < x.length) push("del", x[i++]);
  while (j < y.length) push("ins", y[j++]);
  return out;
}
