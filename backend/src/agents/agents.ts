import type { AIProviderManager } from "../services/ai/provider-manager/manager.js";
import type { TavilySearchService } from "../services/research/tavily.js";
import { BaseAgent, type CallResult, type RunBudget } from "./base-agent.js";
import { clean, norm, relevantBlocks, safeQuery, stableId, verifyEvidence, type AgentContext } from "./context.js";
import { dateInQuote, isoDate, numberCandidates, verifiedNumber } from "./deterministic.js";
import {
  analysisOutput,
  consensusOutput,
  researchOutput,
  reviewOutput,
  synthesisOutput,
  verificationOutput,
  type AgentId,
  type AnalysisOutput,
  type Evidence,
  type Fact,
  type Finding,
  type ReviewOutput,
  type Severity,
} from "./types.js";

type Opts = { budget: RunBudget; signal: AbortSignal };
const doc = (text: string) => `<doc>\n${text}\n</doc>`;
const SEV_RANK: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
export const maxSeverity = (a: Severity, b: Severity) => (SEV_RANK[a] >= SEV_RANK[b] ? a : b);
export const severityRank = (s: Severity) => SEV_RANK[s];

// ---------------------------------------------------------------- Analysis (Gemini)
export class AnalysisAgent extends BaseAgent {
  readonly id = "analysis" as const;
  readonly preferred = "gemini" as const;
  static SYSTEM =
    'You are the Analysis agent. Blocks are "[ref] text". Extract:\n' +
    "facts: t entity|date|quantity|money|percentage|claim|relationship; text short statement; v number as written or null; u unit/currency; d ISO date YYYY-MM-DD or YYYY-MM (dates only); " +
    "s short subject/event label, worded identically for the same event or item everywhere; b ref; q exact quote (<=120 chars) containing the value; pub true only for general public-knowledge claims checkable on the web with no personal or confidential data; k (entities only) person|organization|location|event|concept — include every named person, organization, place and event as an entity fact; relationship facts: s and o = the two related items named as in other facts, r = short relation word.\n" +
    "checks: arithmetic the text states (a total of listed amounts, a share of a total, a product such as quantity × unit price, a difference such as revenue − expenses). op sum|difference|product|quotient (dividend, divisor)|average|percentage (operands part, whole; declared %)|percent_of (operands percent, base). operands and declared = numbers written in the text, never computed by you; l = short name of each value (e.g. participants, revenue). Do not judge correctness.\n" +
    "order: date pairs that must be chronological (start/end, before/after).\nsummary: 2 sentences. Max 40 facts.\n" +
    'Schema: {"summary":"","facts":[{"t":"","text":"","v":null,"u":"","d":"","s":"","k":"","o":"","r":"","b":"B1","q":"","pub":false}],"checks":[{"op":"sum","label":"","operands":[{"v":0,"b":"B1","q":"","u":"","l":""}],"declared":{"v":0,"b":"B1","q":"","u":"","l":""}}],"order":[{"label":"","first":{"d":"","b":"B1","q":""},"second":{"d":"","b":"B1","q":""}}]}';

  async run(ctx: AgentContext, chunk: string, opts: Opts): Promise<CallResult<AnalysisOutput>> {
    return this.call(analysisOutput, AnalysisAgent.SYSTEM, doc(chunk), opts);
  }
  /** Keeps only facts whose quote (and value/date) is verifiable in the cited block. */
  static facts(ctx: AgentContext, out: AnalysisOutput): { facts: Fact[]; rejected: number } {
    const facts: Fact[] = [];
    let rejected = 0;
    for (const f of out.facts) {
      const ev = verifyEvidence(ctx, f.b, f.q);
      if (!ev || !f.text) {
        rejected++;
        continue;
      }
      const value = f.v !== null && f.v !== undefined && verifiedNumber(ctx, f.b, f.q, f.v) ? f.v : undefined;
      const iso = isoDate(f.d);
      const date = iso && dateInQuote(iso, ev.quote) ? iso : undefined;
      facts.push({
        fid: stableId("x", f.t, norm(f.text), ev.blockId),
        type: f.t,
        text: clean(f.text, 300),
        ...(value !== undefined ? { value } : {}),
        ...(f.u ? { unit: clean(f.u, 16) } : {}),
        ...(date ? { date } : {}),
        ...(f.s ? { subject: clean(f.s, 120) } : {}),
        publicClaim: !!f.pub,
        ...(f.t === "entity" && f.k ? { kind: f.k } : {}),
        ...(f.t === "relationship" && f.o ? { object: clean(f.o, 120) } : {}),
        ...(f.t === "relationship" && f.r ? { relation: clean(f.r, 60) } : {}),
        evidence: [ev],
      });
    }
    return { facts: facts.filter((f, i) => facts.findIndex((o) => o.fid === f.fid) === i), rejected };
  }
}

// ------------------------------------------- Writing + Devil's Advocate + Completion (Groq)
export type ReviewSection = "writing" | "issues" | "missing";
export class ReviewAgents extends BaseAgent {
  readonly id = "writing" as const;
  readonly preferred = "groq" as const;
  static SECTIONS: Record<ReviewSection, { agent: AgentId; rule: string; schema: string }> = {
    writing: {
      agent: "writing",
      rule: "writing (Writing agent): grammar, spelling, readability, reformulation. orig = exact erroneous text copied from block b (short); fix = corrected text, same language and meaning.",
      schema: '"writing":[{"b":"B1","kind":"grammar|spelling|readability|reformulation","orig":"","fix":"","why":"","sev":"low"}]',
    },
    issues: {
      agent: "devils_advocate",
      rule: "issues (Devil's Advocate): contradictions between statements, including across sections (use FACTS), and logical, date or numerical inconsistencies. ev = exact supporting quotes with refs. Arithmetic is recomputed separately; report it only when statements contradict each other.",
      schema: '"issues":[{"kind":"contradiction|numerical|logic|date","title":"","why":"","ev":[{"b":"B1","q":""}],"sev":"medium","fix":""}]',
    },
    missing: {
      agent: "completion",
      rule: "missing (Completion agent): information a reader needs but the document lacks (owner, deadline, budget, units, scope, sources…), with a question for the author. Never invent the missing content.",
      schema: '"missing":[{"what":"","why":"","b":["B1"],"question":"","sev":"low"}]',
    },
  };

  async run(sections: ReviewSection[], chunk: string, factsDigest: string, opts: Opts): Promise<CallResult<ReviewOutput>> {
    const system =
      `You are ${sections.length > 1 ? "independent reviewers sharing one request; keep each list separate" : "a document reviewer"}. Blocks are "[ref] text".\n` +
      sections.map((s) => ReviewAgents.SECTIONS[s].rule).join("\n") +
      "\nsev: info|low|medium|high|critical. Max 15 items per list.\nSchema: {" +
      sections.map((s) => ReviewAgents.SECTIONS[s].schema).join(",") +
      "}";
    const user = `${factsDigest ? `FACTS (all sections, extracted earlier):\n${factsDigest}\n` : ""}${doc(chunk)}`;
    return this.call(reviewOutput, system, user, opts);
  }

  static findings(ctx: AgentContext, out: ReviewOutput) {
    const findings: Finding[] = [];
    const rejected: Record<string, number> = { writing: 0, devils_advocate: 0, completion: 0 };
    for (const w of out.writing) {
      const ev = verifyEvidence(ctx, w.b, w.orig);
      if (!ev || !w.orig || !w.fix || norm(w.orig) === norm(w.fix)) {
        rejected.writing++;
        continue;
      }
      findings.push({
        fid: stableId("f", "writing", ev.blockId, norm(w.orig)),
        agents: ["writing"],
        category: w.kind,
        severity: w.sev && SEV_RANK[w.sev] <= SEV_RANK.medium ? w.sev : "low",
        title: `${w.kind[0].toUpperCase()}${w.kind.slice(1)}: “${clean(w.orig, 60)}”`,
        explanation: clean(w.why, 300),
        evidence: [ev],
        original: clean(w.orig, 400),
        proposed: clean(w.fix, 500),
        status: "open",
      });
    }
    for (const i of out.issues) {
      const evidence = i.ev.map((e) => verifyEvidence(ctx, e.b, e.q)).filter((e): e is Evidence => !!e);
      if (!evidence.length || !i.title) {
        rejected.devils_advocate++;
        continue;
      }
      findings.push({
        fid: stableId("f", i.kind, evidence.map((e) => e.blockId).sort(), norm(i.title)),
        agents: ["devils_advocate"],
        category: i.kind === "date" ? "date" : i.kind,
        severity: i.sev,
        title: clean(i.title, 160),
        explanation: clean(i.why, 600),
        evidence,
        ...(i.fix ? { resolution: clean(i.fix, 400) } : {}),
        status: "open",
      });
    }
    for (const m of out.missing) {
      if (!m.what) {
        rejected.completion++;
        continue;
      }
      const evidence = (m.b ?? []).map((r) => verifyEvidence(ctx, r, "")).filter((e): e is Evidence => !!e);
      findings.push({
        fid: stableId("f", "missing", norm(m.what)),
        agents: ["completion"],
        category: "missing_information",
        severity: m.sev && SEV_RANK[m.sev] <= SEV_RANK.high ? m.sev : "medium",
        title: `Missing: ${clean(m.what, 140)}`,
        explanation: clean(m.why, 400),
        evidence,
        question: clean(m.question, 300),
        status: "open",
      });
    }
    return { findings, rejected };
  }
}

// ------------------------------------------------------- Research (Tavily + Gemini)
export class ResearchAgent extends BaseAgent {
  readonly id = "research" as const;
  readonly preferred = "gemini" as const;
  constructor(
    manager: AIProviderManager,
    private research: TavilySearchService,
  ) {
    super(manager);
  }
  async run(claims: Fact[], maxQueries: number, opts: Opts) {
    const searched: { claim: Fact; id: string; query: string }[] = [];
    const sources: { n: number; claim: string; title: string; url: string; content: string }[] = [];
    const notes: string[] = [];
    let searches = 0;
    for (const claim of claims) {
      if (searched.length >= maxQueries) break;
      const query = safeQuery(claim.text);
      if (query.length < 12) continue;
      opts.signal.throwIfAborted();
      try {
        searches++;
        const result = await this.research.search(query, opts.signal, { cooldown: false });
        const id = `C${searched.length + 1}`;
        searched.push({ claim, id, query });
        for (const s of result.sources.slice(0, 3))
          sources.push({ n: sources.length + 1, claim: id, title: clean(s.title, 160), url: s.url, content: clean(s.content, 500) });
      } catch (error) {
        notes.push(`Search skipped: ${(error as Error).message}`);
      }
    }
    if (!searched.length) return { findings: [] as Finding[], searches, notes, call: null };
    const system =
      'You are the Research agent. Fact-check each claim using only the numbered web results in <src>. verdict supported|contradicted|insufficient; cites = result numbers used (only results of that claim).\nSchema: {"r":[{"id":"C1","verdict":"","why":"","cites":[1]}]}';
    const user =
      `CLAIMS:\n${searched.map((s) => `${s.id}: ${s.claim.text}`).join("\n")}\n<src>\n` +
      sources.map((s) => `[${s.n}] (${s.claim}) ${s.title} — ${s.url}\n${s.content.replace(/<\/?src>/gi, "")}`).join("\n") +
      "\n</src>";
    const call = await this.call(researchOutput, system, user, { ...opts, maxTokens: 1200 });
    const findings: Finding[] = [];
    for (const r of call.data.r) {
      const s = searched.find((x) => x.id === r.id.trim().toUpperCase());
      if (!s) continue;
      const citations = (r.cites ?? [])
        .map((n) => sources.find((src) => src.n === n && src.claim === s.id))
        .filter((src): src is (typeof sources)[number] => !!src)
        .map((src) => ({ title: src.title, url: src.url }));
      const verdict = citations.length ? r.verdict : "insufficient"; // no citation, no verdict
      findings.push({
        fid: stableId("f", "research", s.claim.fid),
        agents: ["research"],
        category: "external_verification",
        severity: verdict === "contradicted" ? "high" : "info",
        title: `${verdict === "supported" ? "Supported" : verdict === "contradicted" ? "Contradicted by sources" : "Not verifiable"}: ${clean(s.claim.text, 120)}`,
        explanation: clean(r.why, 400),
        evidence: s.claim.evidence,
        research: { verdict, note: `Query: “${s.query}”`, citations },
        status: verdict === "supported" ? "confirmed" : "open",
      });
    }
    return { findings, searches, notes, call };
  }
}

// ------------------------------------------------------ Verification (OpenRouter)
export class VerificationAgent extends BaseAgent {
  readonly id = "verification" as const;
  readonly preferred = "openrouter" as const;
  async run(ctx: AgentContext, findings: Finding[], opts: Opts) {
    const items = findings.map((f, i) => ({ id: `F${i + 1}`, f }));
    const system =
      'You are an independent Verification agent. For each finding decide, using ONLY the quoted blocks, whether it is correct: confirmed|rejected|uncertain, with a one-sentence why.\nSchema: {"v":[{"id":"F1","verdict":"","why":""}]}';
    const user =
      items.map(({ id, f }) => `${id} [${f.category}] ${f.title}: ${f.explanation}${f.calculation ? ` (computed ${f.calculation.expected}, stated ${f.calculation.declared})` : ""}`).join("\n") +
      `\n${doc(relevantBlocks(ctx, findings.flatMap((f) => f.evidence.map((e) => e.blockId)), 6000))}`;
    // Free reasoning models spend part of the budget on reasoning; leave room for the JSON.
    const call = await this.call(verificationOutput, system, user, { ...opts, maxTokens: 2500 });
    let applied = 0;
    for (const v of call.data.v) {
      const item = items.find((x) => x.id === v.id.trim().toUpperCase());
      if (!item) continue;
      applied++;
      item.f.verification = { status: v.verdict, agent: "verification", provider: call.provider, model: call.model, note: clean(v.why, 400) };
      if (!item.f.agents.includes("verification") && v.verdict === "confirmed") item.f.agents.push("verification");
      if (v.verdict === "confirmed") item.f.status = "confirmed";
      if (v.verdict === "rejected") {
        item.f.status = "disputed";
        item.f.disagreement = {
          positions: [
            { agent: item.f.agents[0], view: item.f.explanation || item.f.title },
            { agent: "verification", view: clean(v.why, 400) },
          ],
        };
      }
    }
    return { call, applied };
  }
}

// --------------------------------------------- Consensus (deterministic, AI if needed)
const bigrams = (s: string) => {
  const t = norm(s).replace(/[^\p{L}\p{N} ]/gu, "");
  const out = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) ?? 0) + 1);
  return out;
};
export function similarity(a: string, b: string) {
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  let total = 0;
  for (const [k, n] of A) {
    inter += Math.min(n, B.get(k) ?? 0);
    total += n;
  }
  for (const n of B.values()) total += n;
  return total ? (2 * inter) / total : 0;
}
const GROUP: Record<string, string> = { contradiction: "c", date: "c", numerical: "c", unit: "c", logic: "c", grammar: "w", spelling: "w", readability: "w", reformulation: "w" };

export class ConsensusAgent extends BaseAgent {
  readonly id = "consensus" as const;
  readonly preferred = "groq" as const;

  /** Merges duplicates reported by several agents; agreement is recorded, nothing is lost. */
  static deduplicate(findings: Finding[]) {
    const merged: Finding[] = [];
    let duplicates = 0;
    for (const f of findings) {
      const g = GROUP[f.category] ?? f.category;
      const blocks = new Set(f.evidence.map((e) => e.blockId));
      const match = merged.find((m) => {
        if ((GROUP[m.category] ?? m.category) !== g) return false;
        if (m.fid === f.fid) return true;
        if (g === "w") return !!m.original && !!f.original && m.evidence[0]?.blockId === f.evidence[0]?.blockId && (norm(m.original).includes(norm(f.original)) || norm(f.original).includes(norm(m.original)));
        const overlap = m.evidence.some((e) => blocks.has(e.blockId));
        if (g === "missing_information") return similarity(m.title, f.title) > 0.6;
        if (!overlap) return false;
        // Two calculations are the same issue only for the same operation and declared value
        // (a wrong total and a wrong percentage in the same table stay separate findings).
        if (m.calculation && f.calculation) return m.calculation.operation === f.calculation.operation && m.calculation.declared === f.calculation.declared;
        // An AI finding joins a calculation only if it refers to the declared or computed value.
        const calc = m.calculation ?? f.calculation;
        if (calc) {
          const other = m.calculation ? f : m;
          const nums = numberCandidates(`${other.title} ${other.explanation} ${other.original ?? ""}`);
          return nums.some((n) => Math.abs(n - calc.declared) < 1e-9 || Math.abs(n - calc.expected) < 1e-9);
        }
        return similarity(`${m.title} ${m.explanation}`, `${f.title} ${f.explanation}`) > 0.45;
      });
      if (!match) {
        merged.push({ ...f, agents: [...f.agents], evidence: [...f.evidence] });
        continue;
      }
      duplicates++;
      match.agents = [...new Set([...match.agents, ...f.agents])];
      match.severity = maxSeverity(match.severity, f.severity);
      for (const e of f.evidence) if (!match.evidence.some((x) => x.blockId === e.blockId && x.quote === e.quote)) match.evidence.push(e);
      match.calculation ??= f.calculation;
      match.resolution ??= f.resolution;
      match.question ??= f.question;
    }
    return { findings: merged, duplicates };
  }

  /** AI arbitration only for disputed high-severity findings. */
  async arbitrate(ctx: AgentContext, disputed: Finding[], opts: Opts) {
    const items = disputed.map((f, i) => ({ id: `F${i + 1}`, f }));
    const system =
      'You are the Consensus agent. Two agents disagree on each finding. Using ONLY the quoted blocks decide: keep (finding is valid) | dismiss (invalid) | unresolved.\nSchema: {"d":[{"id":"F1","decision":"","why":""}]}';
    const user =
      items.map(({ id, f }) => `${id} ${f.title}\n  ${f.disagreement?.positions.map((p) => `${p.agent}: ${p.view}`).join("\n  ")}`).join("\n") +
      `\n${doc(relevantBlocks(ctx, disputed.flatMap((f) => f.evidence.map((e) => e.blockId)), 4000))}`;
    const call = await this.call(consensusOutput, system, user, { ...opts, maxTokens: 800 });
    for (const d of call.data.d) {
      const item = items.find((x) => x.id === d.id.trim().toUpperCase());
      if (!item?.f.disagreement) continue;
      item.f.disagreement.decision = d.decision;
      item.f.disagreement.resolvedBy = `${call.provider}/${call.model}`;
      item.f.disagreement.positions.push({ agent: "consensus", view: clean(d.why, 400) });
      item.f.status = d.decision === "keep" ? "open" : d.decision === "dismiss" ? "dismissed" : "disputed";
    }
    return call;
  }
}

// ------------------------------------------------------------- Synthesis (Gemini)
export class SynthesisAgent extends BaseAgent {
  readonly id = "synthesis" as const;
  readonly preferred = "gemini" as const;
  async run(analysisSummary: string, facts: Fact[], findings: Finding[], opts: Opts) {
    const ids = new Map(findings.map((f, i) => [`F${i + 1}`, f.fid]));
    const system =
      'You are the Synthesis agent. Using ONLY the validated findings and facts given, write a structured summary of the document and recommended actions for its author (same language as the document). Reference finding ids in f. Never add new issues.\nSchema: {"summary":"","keyPoints":[""],"actions":[{"text":"","priority":"high|medium|low","f":["F1"]}]}';
    const user =
      `DOCUMENT SUMMARY: ${analysisSummary || "(none)"}\nFACTS:\n${facts.slice(0, 25).map((f) => `- ${f.text}`).join("\n")}\nFINDINGS:\n` +
      [...ids.entries()].map(([id], i) => `${id} [${findings[i].severity}/${findings[i].category}${findings[i].status === "disputed" ? "/disputed" : ""}] ${findings[i].title}`).join("\n");
    const call = await this.call(synthesisOutput, system, user, { ...opts, maxTokens: 1500 });
    return {
      call,
      summary: {
        summary: clean(call.data.summary, 1200),
        keyPoints: call.data.keyPoints.map((k) => clean(k, 300)).filter(Boolean),
        actions: call.data.actions.map((a) => ({ text: clean(a.text, 300), priority: a.priority, findingIds: (a.f ?? []).map((f) => ids.get(f.trim().toUpperCase())).filter((f): f is string => !!f) })),
      },
    };
  }
  /** Quick mode: no extra request; the summary is assembled from validated results. */
  static deterministic(analysisSummary: string, findings: Finding[]) {
    const open = findings.filter((f) => f.status !== "dismissed").sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity]);
    const count = (cats: string[]) => open.filter((f) => cats.includes(f.category)).length;
    const keyPoints = [
      `${count(["contradiction", "date", "logic"])} contradiction(s), ${count(["numerical", "unit"])} numerical issue(s)`,
      `${count(["grammar", "spelling", "readability", "reformulation"])} writing suggestion(s)`,
      `${count(["missing_information"])} missing-information question(s)`,
    ];
    return {
      summary: analysisSummary,
      keyPoints,
      actions: open
        .filter((f) => SEV_RANK[f.severity] >= SEV_RANK.medium)
        .slice(0, 6)
        .map((f) => ({ text: f.question || f.resolution || f.title, priority: SEV_RANK[f.severity] >= SEV_RANK.high ? "high" : "medium", findingIds: [f.fid] })),
    };
  }
}
