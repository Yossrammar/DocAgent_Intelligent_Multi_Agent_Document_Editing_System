// Deterministic graph construction from validated Phase 3 results: entity resolution,
// relationship extraction, calculation dependencies and source traceability. No AI calls.
import { blockText, norm, stableId } from "../agents/context.js";
import { dateInQuote, numberCandidates, type CalculationStructure, type OrderStructure } from "../agents/deterministic.js";
import type { Evidence, Fact, Finding } from "../agents/types.js";
import type { DocumentBlock } from "../types/documents.js";
import { documentLabel, entityKey, entityKind, formatValue, initials, namedEntities, normalizeFact, normalizeValue, textKey, valueKey } from "./normalize.js";
import type { Derivation, EdgeType, NodeType, Origin, Source, TwinEdge, TwinNode, Verification } from "./types.js";

export interface BuildInput {
  documentVersion: number;
  blocks: DocumentBlock[];
  facts: Fact[];
  findings: Finding[];
  structures?: { calculations: CalculationStructure[]; orders: OrderStructure[] } | null;
}
export interface BuildResult {
  nodes: TwinNode[];
  edges: TwinEdge[];
  /** Entities whose kind could not be determined deterministically (optional enrichment candidates). */
  unresolved: string[];
  notes: string[];
}

const ENTITY: NodeType[] = ["person", "organization", "location", "event", "concept"];
const VALUE: NodeType[] = ["quantity", "financial_value", "date", "calculated_value"];
const SYMMETRIC: EdgeType[] = ["contradicts", "equivalent_to", "related_to"];
const ISSUE_CATEGORIES = new Set(["contradiction", "date", "numerical", "logic", "unit"]);
export const OPERATION_SYMBOL: Record<string, string> = {
  sum: "+",
  difference: "−",
  product: "×",
  quotient: "÷",
  average: "avg",
  percentage: "÷ (as %)",
  percent_of: "% of",
};
const RANK: Verification[] = [
  "source_verified",
  "unverified",
  "consistent",
  "externally_supported",
  "confirmed",
  "unresolved",
  "disputed",
  "externally_refuted",
  "contradicted",
];
const stronger = (a: Verification, b: Verification) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a);

/** Maps a relation word written in the document to a supported relationship type. */
export function relationType(word?: string): EdgeType {
  const k = textKey(word ?? "");
  if (/(appartien|belong|part of|partie de|membre|member|filiale|subsidiar|owned|dirige par|managed by|organis)/.test(k)) return "belongs_to";
  if (/(depend|require|necessit|condition)/.test(k)) return "depends_on";
  if (/(cite|refer|mention)/.test(k)) return "references";
  if (/(soutien|support|confirm|justifi|prouve|prove)/.test(k)) return "supports";
  if (/(contredi|contradict|conflict|oppos)/.test(k)) return "contradicts";
  if (/(avant|before|preced)/.test(k)) return "occurs_before";
  if (/(apres|after|follow|suit)/.test(k)) return "occurs_after";
  if (/(equivau|equivalent|same as|alias|egal)/.test(k)) return "equivalent_to";
  return "related_to";
}

export class GraphBuilder {
  readonly nodes = new Map<string, TwinNode>();
  readonly edges = new Map<string, TwinEdge>();
  readonly notes: string[] = [];
  private byIdentity = new Map<string, string[]>();
  private droppedEntities = 0;
  private blocks: Map<string, DocumentBlock>;

  constructor(private input: BuildInput) {
    this.blocks = new Map(input.blocks.map((b) => [b.id, b]));
  }

  /** Source reference with page and passage; null when the block or quote is not in this version. */
  source(ev: Evidence): Source | null {
    const b = this.blocks.get(ev.blockId);
    if (!b) return null;
    const text = blockText(b);
    if (ev.quote && !norm(text).includes(norm(ev.quote))) return null;
    const page = b.source?.page ?? b.page;
    return { blockId: b.id, quote: ev.quote, label: ev.label || b.source?.label || "", ...(page ? { page } : {}), passage: text.slice(0, 1500), documentVersion: this.input.documentVersion };
  }

  addNode(n: Omit<TwinNode, "sources" | "aliases" | "factIds" | "findingIds" | "verification"> & { evidence: Evidence[]; factIds?: string[]; verification?: Verification }, identity?: string) {
    const sources = n.evidence.map((e) => this.source(e)).filter((s): s is Source => !!s);
    if (!sources.length) return null; // never create an element without a verifiable source
    const existing = this.nodes.get(n.nodeId);
    if (existing) {
      for (const s of sources) if (!existing.sources.some((x) => x.blockId === s.blockId && x.quote === s.quote)) existing.sources.push(s);
      for (const f of n.factIds ?? []) if (!existing.factIds.includes(f)) existing.factIds.push(f);
      if (textKey(n.label) !== textKey(existing.label) && !existing.aliases.includes(n.label)) existing.aliases.push(n.label);
      if (existing.type === "concept" && n.type !== "concept") existing.type = n.type;
      if (existing.origin === "inferred" && n.origin === "explicit") existing.origin = "explicit";
      return existing;
    }
    const { evidence: _e, ...rest } = n;
    const node: TwinNode = { ...rest, aliases: [], sources, factIds: n.factIds ?? [], findingIds: [], verification: n.verification ?? "source_verified" };
    node.normalized ??= formatValue(node.value, node.unit);
    this.nodes.set(node.nodeId, node);
    if (identity) this.byIdentity.set(identity, [...(this.byIdentity.get(identity) ?? []), node.nodeId]);
    return node;
  }

  addEdge(
    type: EdgeType,
    source: string,
    target: string,
    o: { evidence?: Evidence[]; origin: Origin; derivation: Derivation; verification?: Verification; findingIds?: string[]; note?: string; calculation?: TwinEdge["calculation"] },
  ) {
    if (!this.nodes.has(source) || !this.nodes.has(target)) return null;
    // Self-references are only meaningful (and then invalid, reported as cycles) for dependencies.
    if (source === target && type !== "calculated_from" && type !== "depends_on") return null;
    const [a, b] = SYMMETRIC.includes(type) && target < source ? [target, source] : [source, target];
    const edgeId = stableId("e", type, a, b, o.calculation?.cid ?? "", o.calculation?.operandIndex ?? "");
    const evidence = (o.evidence ?? []).filter((e) => this.source(e));
    const existing = this.edges.get(edgeId);
    if (existing) {
      for (const e of evidence) if (!existing.evidence.some((x) => x.blockId === e.blockId && x.quote === e.quote)) existing.evidence.push(e);
      for (const f of o.findingIds ?? []) if (!existing.findingIds.includes(f)) existing.findingIds.push(f);
      if (o.verification) existing.verification = stronger(existing.verification, o.verification);
      return existing;
    }
    const edge: TwinEdge = {
      edgeId,
      type,
      source: a,
      target: b,
      evidence,
      findingIds: o.findingIds ?? [],
      verification: o.verification ?? "source_verified",
      origin: o.origin,
      derivation: o.derivation,
      ...(o.calculation ? { calculation: o.calculation } : {}),
      ...(o.note ? { note: o.note } : {}),
    };
    this.edges.set(edgeId, edge);
    return edge;
  }

  /** Full text of a block of this version ("" when absent). */
  textOf(blockId?: string) {
    const b = blockId ? this.blocks.get(blockId) : undefined;
    return b ? blockText(b) : "";
  }
  /** Does this evidence point at (part of) the node's source? */
  overlaps(node: TwinNode, ev: Evidence) {
    return node.sources.some((s) => {
      if (s.blockId !== ev.blockId) return false;
      const a = norm(s.quote);
      const b = norm(ev.quote);
      if (a.includes(b) || b.includes(a)) return true;
      if (typeof node.value === "number") return numberCandidates(ev.quote).some((v) => Math.abs(v - (node.value as number)) < 1e-9);
      if (node.type === "date" && typeof node.value === "string") return dateInQuote(node.value, ev.quote);
      return false;
    });
  }

  private valueNodeAt(ev: Evidence, value: number | string, types: NodeType[]) {
    return [...this.nodes.values()].find((n) => types.includes(n.type) && n.value === value && n.sources.some((s) => s.blockId === ev.blockId));
  }

  build(): BuildResult {
    const { facts, findings, structures } = this.input;
    const unresolved = new Set<string>();

    // 1. Facts → nodes. Equal identity + equal value merge (multiple sources kept); different values never merge.
    // Model-named entities must be written in their quote (identifiers like "participants_actual" or translations are dropped).
    const verbatim = (name: string, quote: string) => {
      const q = new Set(entityKey(quote).split(" "));
      const words = entityKey(name.replace(/_/g, " ")).split(" ").filter(Boolean);
      return !name.includes("_") && words.length > 0 && words.every((w) => q.has(w));
    };
    const normalized = facts
      .map((f) => normalizeFact(f, this.textOf(f.evidence[0]?.blockId)))
      .filter((n) => {
        if (!ENTITY.includes(n.type) || verbatim(n.label, n.fact.evidence[0]?.quote ?? "")) return true;
        this.droppedEntities++;
        return false;
      });
    for (const n of normalized) {
      const isEntity = ENTITY.includes(n.type);
      const nodeId = isEntity ? stableId("n", n.identity) : stableId("n", n.type, n.identity, n.value ?? "");
      if (n.fact.type === "relationship" && n.fact.subject && n.fact.object) continue; // handled in step 3
      const node = this.addNode(
        {
          nodeId,
          type: n.type,
          label: n.label,
          ...(n.value !== undefined ? { value: n.value } : {}),
          ...(n.unit ? { unit: n.unit } : {}),
          matchKey: n.identity,
          ...(n.fact.subject ? { subject: n.fact.subject } : {}),
          origin: "explicit",
          derivation: "analysis",
          evidence: n.fact.evidence,
          factIds: [n.fact.fid],
        },
        n.identity,
      );
      if (node && isEntity && !n.resolved && node.type === "concept") unresolved.add(node.nodeId);
      if (node && isEntity && n.resolved) unresolved.delete(node.nodeId);
    }
    // Named entities written verbatim in verified quotes (conservative keyword rules; never guessed).
    for (const f of facts)
      for (const ev of f.evidence)
        for (const e of namedEntities(ev.quote)) {
          const key = `entity:${entityKey(e.name)}`;
          const n = this.addNode({ nodeId: stableId("n", key), type: e.type, label: e.name, matchKey: key, origin: "explicit", derivation: "deterministic", evidence: [{ blockId: ev.blockId, quote: e.name, label: ev.label }] }, key);
          if (n) unresolved.delete(n.nodeId);
        }
    // Dates and values attached to a named event or entity.
    const entityByKey = () => {
      const m = new Map<string, TwinNode>();
      for (const n of this.nodes.values()) if (ENTITY.includes(n.type)) for (const name of [n.label, ...n.aliases]) m.set(entityKey(name), n);
      return m;
    };
    for (const n of normalized) {
      if (n.type !== "date" || !n.fact.subject) continue;
      // An event node only when its name is written in the source block (never a model paraphrase like "start").
      if (!` ${textKey(this.textOf(n.fact.evidence[0]?.blockId))} `.includes(` ${textKey(n.fact.subject)} `)) continue;
      const date = [...this.nodes.values()].find((x) => x.factIds.includes(n.fact.fid));
      if (!date) continue;
      const ev = this.addNode(
        { nodeId: stableId("n", `entity:${entityKey(n.fact.subject)}`), type: "event", label: n.fact.subject, matchKey: `entity:${entityKey(n.fact.subject)}`, origin: "explicit", derivation: "analysis", evidence: n.fact.evidence },
        `entity:${entityKey(n.fact.subject)}`,
      );
      if (ev) this.addEdge("belongs_to", date.nodeId, ev.nodeId, { evidence: n.fact.evidence, origin: "explicit", derivation: "analysis" });
    }
    const entities = entityByKey();
    for (const node of this.nodes.values()) {
      if (!node.subject || !["quantity", "financial_value"].includes(node.type)) continue;
      const owner = entities.get(entityKey(node.subject));
      if (owner) this.addEdge("belongs_to", node.nodeId, owner.nodeId, { evidence: node.sources, origin: "explicit", derivation: "analysis" });
    }

    // 2. Conflicting statements: same identity, different values → separate nodes linked by `contradicts`.
    for (const [identity, ids] of this.byIdentity) {
      if (identity.startsWith("entity:")) continue;
      const group = [...new Set(ids)].map((id) => this.nodes.get(id)!).filter((n) => n.value !== undefined);
      for (let i = 0; i < group.length; i++)
        for (let j = i + 1; j < group.length; j++)
          if (group[i].value !== group[j].value)
            this.addEdge("contradicts", group[i].nodeId, group[j].nodeId, {
              evidence: [...group[i].sources, ...group[j].sources],
              origin: "inferred",
              derivation: "deterministic",
              note: `Different values for "${group[i].label}": ${group[i].normalized} vs ${group[j].normalized}.`,
            });
    }

    // 3. Relationships stated in the document (subject, object, relation word).
    for (const f of facts.filter((x) => x.type === "relationship")) {
      const ents = entityByKey();
      const find = (name?: string) => (name ? (ents.get(entityKey(name)) ?? [...this.nodes.values()].find((n) => n.subject && textKey(n.subject) === textKey(name))) : undefined);
      // Named endpoints written verbatim in the quote become entities (resolved deterministically).
      const named = (name?: string) => {
        if (!name || !` ${textKey(f.evidence[0]?.quote ?? "")} `.includes(` ${textKey(name)} `) || textKey(name).length < 3) return undefined;
        const { type } = entityKind({ subject: name, text: name });
        const key = `entity:${entityKey(name)}`;
        return this.addNode({ nodeId: stableId("n", key), type, label: name, matchKey: key, origin: "explicit", derivation: "analysis", evidence: f.evidence }, key) ?? undefined;
      };
      const s = find(f.subject) ?? named(f.subject);
      const t = find(f.object) ?? named(f.object);
      if (s && t && s.nodeId !== t.nodeId) {
        this.addEdge(relationType(f.relation ?? f.text), s.nodeId, t.nodeId, { evidence: f.evidence, origin: "explicit", derivation: "analysis", note: f.text });
        continue;
      }
      const node = this.addNode({ nodeId: stableId("n", "fact", textKey(f.text)), type: "fact", label: f.text, matchKey: `fact:${textKey(f.text)}`, origin: "explicit", derivation: "analysis", evidence: f.evidence, factIds: [f.fid] });
      for (const end of [s, t]) if (node && end) this.addEdge("references", node.nodeId, end.nodeId, { evidence: f.evidence, origin: "explicit", derivation: "analysis" });
    }

    // 4. Calculation dependencies validated by the Phase 3 deterministic engine.
    const calcs = structures?.calculations ?? [];
    for (const c of calcs) {
      const operandIds: string[] = [];
      for (const o of [...c.operands, c.declared]) {
        const n = normalizeValue(o.value, o.unit ?? c.unit);
        const type: NodeType = n.financial ? "financial_value" : "quantity";
        let node = this.valueNodeAt(o.evidence, n.value, ["quantity", "financial_value"]);
        if (!node) {
          const docLabel = documentLabel(this.textOf(o.evidence.blockId), o.evidence.quote, o.value);
          const label = docLabel || o.label || o.evidence.quote.slice(0, 80);
          const identity = `num:${valueKey(docLabel, o.label, o.evidence.quote)}|${n.unit ?? ""}`;
          node = this.addNode(
            { nodeId: stableId("n", type, identity, n.value), type, label, value: n.value, ...(n.unit ? { unit: n.unit } : {}), matchKey: identity, ...(o.label ? { subject: o.label } : {}), origin: "explicit", derivation: "analysis", evidence: [o.evidence] },
            identity,
          ) ?? undefined;
        }
        if (!node) break;
        operandIds.push(node.nodeId);
      }
      if (operandIds.length !== c.operands.length + 1) {
        this.notes.push(`Calculation "${c.label}" skipped: a value is no longer traceable to its source block.`);
        continue;
      }
      const declaredId = operandIds.pop()!;
      const declared = this.nodes.get(declaredId)!;
      const names = operandIds.map((id) => this.nodes.get(id)!.label);
      const unit = normalizeValue(c.expected, c.unit).unit;
      const calcNode = this.addNode({
        // Identified by its operation and the (stable) nodes it connects, not by block ids.
        nodeId: stableId("n", "calculated_value", c.operation, operandIds, declaredId),
        type: "calculated_value",
        label: `${declared.label} = ${names.join(` ${OPERATION_SYMBOL[c.operation] ?? c.operation} `)}`,
        value: normalizeValue(c.expected, c.unit).value,
        ...(unit ? { unit } : {}),
        matchKey: `calc:${c.operation}:${declared.matchKey}`,
        origin: "inferred",
        derivation: "deterministic",
        verification: c.consistent ? "consistent" : "contradicted",
        evidence: [...c.operands.map((o) => o.evidence), c.declared.evidence],
        calculation: {
          cid: c.cid,
          label: c.label,
          operation: c.operation,
          operands: operandIds,
          operandValues: c.operands.map((o) => o.value),
          declared: declaredId,
          expected: c.expected,
          declaredValue: c.declared.value,
          ...(c.unit ? { unit: c.unit } : {}),
          consistent: c.consistent,
        },
      })!;
      if (c.findingId) calcNode.findingIds.push(c.findingId);
      operandIds.forEach((id, i) =>
        this.addEdge("calculated_from", calcNode.nodeId, id, {
          evidence: [c.operands[i].evidence],
          origin: "explicit",
          derivation: "deterministic",
          // Operands of a failing calculation are unresolved: which value is wrong cannot be decided automatically.
          verification: c.consistent ? "consistent" : "unresolved",
          calculation: { cid: c.cid, operation: c.operation, operandIndex: i, operandCount: operandIds.length },
        }),
      );
      this.addEdge(c.consistent ? "equivalent_to" : "contradicts", calcNode.nodeId, declaredId, {
        evidence: [c.declared.evidence],
        origin: "inferred",
        derivation: "deterministic",
        verification: c.consistent ? "consistent" : "contradicted",
        findingIds: c.findingId ? [c.findingId] : [],
        note: c.consistent
          ? `Computed ${formatValue(calcNode.value, calcNode.unit)} matches the stated value.`
          : `Computed ${formatValue(calcNode.value, calcNode.unit)}, but the document states ${declared.normalized}.`,
      });
      this.addEdge("depends_on", declaredId, calcNode.nodeId, { evidence: [c.declared.evidence], origin: "inferred", derivation: "deterministic", verification: c.consistent ? "consistent" : "contradicted" });
    }
    if (this.droppedEntities) this.notes.push(`${this.droppedEntities} entity name(s) proposed by the analysis were not written in their source quote and were not added.`);
    if (!structures) this.notes.push("This analysis predates calculation persistence: only inconsistent calculations (as findings) are available. Re-run the analysis to capture all calculation dependencies.");

    // 5. Date order stated in the document; the edge reflects the actual dates.
    for (const o of structures?.orders ?? []) {
      const end = (x: OrderStructure["first"]) =>
        this.valueNodeAt(x.evidence, x.date, ["date"]) ??
        this.addNode(
          { nodeId: stableId("n", "date", `date:${textKey(x.evidence.quote)}`, x.date), type: "date", label: x.evidence.quote.slice(0, 80), value: x.date, matchKey: `date:${textKey(x.evidence.quote)}`, origin: "explicit", derivation: "analysis", evidence: [x.evidence] },
          `date:${textKey(x.evidence.quote)}`,
        );
      const a = end(o.first);
      const b = end(o.second);
      if (!a || !b || a.nodeId === b.nodeId) continue;
      this.addEdge(o.consistent ? "occurs_before" : "occurs_after", a.nodeId, b.nodeId, {
        evidence: [o.first.evidence, o.second.evidence],
        origin: "inferred",
        derivation: "deterministic",
        verification: o.consistent ? "consistent" : "contradicted",
        findingIds: o.findingId ? [o.findingId] : [],
        note: o.consistent ? `Stated order "${o.label}" holds.` : `Stated order "${o.label}" is violated: ${o.first.date} is after ${o.second.date}.`,
      });
    }

    // 6. Findings: contradictions as separate nodes + `contradicts`; link every finding to the nodes it cites.
    const all = () => [...this.nodes.values()];
    for (const f of findings) {
      if (f.status === "dismissed") continue;
      const matched: TwinNode[] = [];
      for (const ev of f.evidence) {
        const hits = all().filter((n) => !ENTITY.includes(n.type) && this.overlaps(n, ev));
        for (const n of hits) if (!n.findingIds.includes(f.fid)) n.findingIds.push(f.fid);
        if (!ISSUE_CATEGORIES.has(f.category) || f.calculation) continue;
        const hit = hits.find((n) => n.type !== "calculated_value");
        if (hit) {
          if (!matched.includes(hit)) matched.push(hit);
          continue;
        }
        const claim = this.addNode({ nodeId: stableId("n", "claim", textKey(ev.quote)), type: "claim", label: ev.quote.slice(0, 160), matchKey: `claim:${textKey(ev.quote)}`, origin: "explicit", derivation: "analysis", evidence: [ev] });
        if (claim) {
          if (!claim.findingIds.includes(f.fid)) claim.findingIds.push(f.fid);
          if (!matched.includes(claim)) matched.push(claim);
        }
      }
      if (matched.length < 2 || !["contradiction", "date", "numerical"].includes(f.category)) continue;
      const verification: Verification = f.verification?.status === "confirmed" ? "confirmed" : f.verification?.status === "rejected" || f.status === "disputed" ? "disputed" : "unresolved";
      let pairs = 0;
      for (let i = 0; i < matched.length && pairs < 10; i++)
        for (let j = i + 1; j < matched.length && pairs < 10; j++) {
          const [x, y] = [matched[i], matched[j]];
          if (x.value !== undefined && x.value === y.value && x.unit === y.unit) continue;
          this.addEdge("contradicts", x.nodeId, y.nodeId, { evidence: f.evidence, origin: "inferred", derivation: "analysis", verification, findingIds: [f.fid], note: f.title });
          pairs++;
        }
    }

    // 7. Mentions: a statement whose quote names an entity references it (word-level match only).
    const names = all()
      .filter((n) => ENTITY.includes(n.type))
      .flatMap((n) => [n.label, ...n.aliases].map((name) => ({ n, key: textKey(name).replace(/^(le|la|les|l|the) /, "") })))
      .filter((x) => x.key.length >= 4);
    for (const node of all()) {
      if (ENTITY.includes(node.type) || node.type === "calculated_value") continue;
      let count = 0;
      for (const { n, key } of names) {
        if (count >= 5) break;
        const src = node.sources.find((s) => ` ${textKey(s.quote)} `.includes(` ${key} `));
        if (src && this.addEdge("references", node.nodeId, n.nodeId, { evidence: [src], origin: "inferred", derivation: "deterministic" })) count++;
      }
    }
    // Acronyms (e.g. "CMS" and "Conseil Municipal de Sfax") are linked, never merged.
    const ents = all().filter((n) => ENTITY.includes(n.type));
    for (const a of ents)
      if (/^[A-Z]{2,6}$/.test(a.label.trim()))
        for (const b of ents)
          if (a !== b && initials(b.label).length >= 2 && initials(b.label) === a.label.trim().toLowerCase())
            this.addEdge("equivalent_to", a.nodeId, b.nodeId, { evidence: [a.sources[0], b.sources[0]], origin: "inferred", derivation: "deterministic", note: "Acronym match" });

    // 8. Verification status (model agreement is recorded as such, never as proof).
    const findingById = new Map(findings.map((f) => [f.fid, f]));
    for (const node of this.nodes.values()) {
      let v = node.verification;
      for (const fid of node.findingIds) {
        const f = findingById.get(fid);
        if (!f) continue;
        if (f.category === "external_verification" && f.research) v = stronger(v, f.research.verdict === "supported" ? "externally_supported" : f.research.verdict === "contradicted" ? "externally_refuted" : v);
        else if (ISSUE_CATEGORIES.has(f.category) && f.status !== "dismissed") v = stronger(v, f.status === "disputed" ? "disputed" : "unresolved");
      }
      node.verification = v;
    }
    for (const e of this.edges.values()) {
      if (e.type === "contradicts")
        for (const id of [e.source, e.target]) {
          const n = this.nodes.get(id)!;
          if (n.type !== "calculated_value" || e.derivation === "deterministic") n.verification = stronger(n.verification, "contradicted");
        }
      const checked: EdgeType[] = ["equivalent_to", "calculated_from", "occurs_before", "occurs_after"];
      if (checked.includes(e.type) && (e.verification === "consistent" || e.verification === "unresolved") && e.derivation === "deterministic")
        for (const id of [e.source, e.target]) this.nodes.get(id)!.verification = stronger(this.nodes.get(id)!.verification, e.verification);
      if ((e.type === "occurs_before" || e.type === "occurs_after") && e.verification === "contradicted")
        for (const id of [e.source, e.target]) this.nodes.get(id)!.verification = stronger(this.nodes.get(id)!.verification, "unresolved");
    }
    return { nodes: [...this.nodes.values()], edges: [...this.edges.values()], unresolved: [...unresolved].filter((id) => this.nodes.get(id)?.type === "concept"), notes: this.notes };
  }
}

export const buildGraph = (input: BuildInput) => new GraphBuilder(input).build();
export { VALUE as VALUE_TYPES, ENTITY as ENTITY_NODE_TYPES };
