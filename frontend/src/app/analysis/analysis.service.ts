import { inject, Injectable, signal } from "@angular/core";
import { HttpClient, HttpParams } from "@angular/common/http";
import { firstValueFrom } from "rxjs";
import { ApiService } from "../api.service";

export type Mode = "quick" | "deep" | "targeted";
export type Task = "facts" | "writing" | "contradictions" | "missing" | "research" | "verification" | "summary";
export type Severity = "info" | "low" | "medium" | "high" | "critical";
export type RunStatus = "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";

export interface Evidence {
  blockId: string;
  quote: string;
  label: string;
}
export interface Finding {
  id: string;
  fid: string;
  documentId: string;
  agents: string[];
  category: string;
  severity: Severity;
  title: string;
  explanation: string;
  evidence: Evidence[];
  original?: string;
  proposed?: string;
  resolution?: string;
  question?: string;
  calculation?: { operation: string; operands: { value: number; unit?: string; evidence: Evidence }[]; expected: number; declared: number; difference: number; unit?: string; declaredEvidence?: Evidence };
  verification?: { status: "confirmed" | "rejected" | "uncertain"; provider?: string; model?: string; note: string };
  research?: { verdict: string; note: string; citations: { title: string; url: string }[] };
  disagreement?: { positions: { agent: string; view: string }[]; decision?: string; resolvedBy?: string };
  status: "open" | "confirmed" | "disputed" | "dismissed";
}
export interface Run {
  id: string;
  documentId: string;
  documentTitle?: string;
  documentVersion: number;
  mode: Mode;
  tasks: Task[];
  research: boolean;
  status: RunStatus;
  stage?: string;
  message?: string;
  progress?: { done: number; total: number };
  outdated: boolean;
  coverage?: { blocks: number; analyzedBlocks: number; chunks: number; totalChunks: number; complete: boolean; note?: string };
  budget?: { requests: number; maxRequests: number; inputTokens: number; outputTokens: number; totalTokens: number; maxTokens: number; cachedResponses: number };
  quality?: {
    findings: number;
    bySeverity: Partial<Record<string, number>>;
    byCategory: Record<string, number>;
    confirmed: number;
    disputed: number;
    dismissed: number;
    facts: number;
    rejectedUnverifiable: number;
    duplicatesMerged: number;
    deterministicChecks: { total: number; consistent: number; inconsistent: number; skipped: number } | null;
    agents: { completed: number; failed: number; skipped: number };
  };
  error?: { code: string; message: string };
  attempts?: number;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
}
export interface Execution {
  agent: string;
  status: "pending" | "running" | "completed" | "failed" | "skipped" | "cancelled";
  provider?: string;
  model?: string;
  requests: number;
  sharedRequest?: string;
  cached?: boolean;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  findings: number;
  note?: string;
  error?: { code: string; message: string };
  durationMs?: number;
  startedAt?: string;
  runId?: string;
}
export interface RunDetail {
  run: Run & { documentExists: boolean };
  agents: Execution[];
  summary: { summary: string; keyPoints: string[]; actions: { text: string; priority: string; findingIds: string[] }[]; generatedBy: { provider?: string; model?: string; deterministic?: boolean } } | null;
}
export interface AgentCard {
  id: string;
  name: string;
  provider: string;
  role: string;
  stats: { runs: number; completed: number; failed: number; findings: number; last: Execution | null } | null;
}
export interface ProgressEvent {
  runId: string;
  documentId: string;
  status: string;
  message: string;
  stage?: string;
  agent?: string;
  agentStatus?: string;
  provider?: string;
  model?: string;
  findings?: number;
  progress?: { done: number; total: number };
  at: string;
}

export const AGENT_NAMES: Record<string, string> = {
  analysis: "Analysis",
  writing: "Writing",
  devils_advocate: "Devil's Advocate",
  completion: "Completion",
  research: "Research",
  verification: "Verification",
  consensus: "Consensus",
  synthesis: "Synthesis",
};
export const CATEGORY_NAMES: Record<string, string> = {
  grammar: "Grammar",
  spelling: "Spelling",
  readability: "Readability",
  reformulation: "Reformulation",
  contradiction: "Contradiction",
  date: "Date inconsistency",
  numerical: "Numerical",
  unit: "Units",
  logic: "Logic",
  missing_information: "Missing information",
  external_verification: "External verification",
  security: "Prompt-injection text",
};
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
export const ACTIVE_RUN = ["queued", "running"];

/** Client for /api/analyses plus live agent progress over Socket.IO. */
@Injectable({ providedIn: "root" })
export class AnalysisService {
  private http = inject(HttpClient);
  private api = inject(ApiService);
  /** Latest genuine progress event per run. */
  readonly live = signal<Record<string, ProgressEvent>>({});
  /** Per-run agent status as reported by the orchestrator. */
  readonly agentLive = signal<Record<string, Record<string, ProgressEvent>>>({});
  readonly changes = signal(0);

  constructor() {
    this.api.socket.on("analysis:progress", (e: ProgressEvent) => {
      this.live.update((all) => ({ ...all, [e.runId]: e }));
      if (e.agent) this.agentLive.update((all) => ({ ...all, [e.runId]: { ...(all[e.runId] ?? {}), [e.agent!]: e } }));
      if (e.agentStatus && e.agentStatus !== "running") this.changes.update((n) => n + 1);
      if (!["running"].includes(e.status)) this.changes.update((n) => n + 1);
    });
    this.api.socket.on("analysis:outdated", () => this.changes.update((n) => n + 1));
  }

  start(body: { documentId: string; mode: Mode; tasks?: Task[]; research: boolean; consent: true; force?: boolean }) {
    return firstValueFrom(this.http.post<{ run: Run; reused: boolean }>("/api/analyses", body));
  }
  list(documentId?: string, limit = 20) {
    let p = new HttpParams().set("limit", limit);
    if (documentId) p = p.set("documentId", documentId);
    return firstValueFrom(this.http.get<{ items: Run[] }>("/api/analyses", { params: p }));
  }
  get(runId: string) {
    return firstValueFrom(this.http.get<RunDetail>(`/api/analyses/${encodeURIComponent(runId)}`));
  }
  findings(runId: string) {
    return firstValueFrom(this.http.get<{ items: Finding[] }>(`/api/analyses/${encodeURIComponent(runId)}/findings`));
  }
  agents() {
    return firstValueFrom(this.http.get<{ items: AgentCard[] }>("/api/analyses/agents"));
  }
  cancel(runId: string) {
    return firstValueFrom(this.http.post<{ run: Run }>(`/api/analyses/${encodeURIComponent(runId)}/cancel`, {}));
  }
  retry(runId: string) {
    return firstValueFrom(this.http.post<{ run: Run }>(`/api/analyses/${encodeURIComponent(runId)}/retry`, {}));
  }
}
