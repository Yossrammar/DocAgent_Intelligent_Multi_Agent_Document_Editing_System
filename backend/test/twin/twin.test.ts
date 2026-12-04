// Phase 4 — Digital Twin construction, integrity and comparison (offline, no AI, no database).
import { describe, expect, it } from "vitest";
import { AnalysisAgent } from "../../src/agents/agents.js";
import { buildContext } from "../../src/agents/context.js";
import { validate } from "../../src/agents/deterministic.js";
import { analysisOutput } from "../../src/agents/types.js";
import { applyEnrichment, enrichmentPayload } from "../../src/twin/enrich.js";
import { buildGraph, relationType } from "../../src/twin/build.js";
import { compareGraphs, findCycles, statistics, validateGraph } from "../../src/twin/integrity.js";
import { documentLabel, entityKey, namedEntities, normalizeFact, normalizeValue, valueKey } from "../../src/twin/normalize.js";
import type { DocumentBlock } from "../../src/types/documents.js";

import { FIXTURE, analysis, block, blocks, twinOf } from "./fixture.js";

const byLabel = (nodes: { label: string; subject?: string }[], s: string) => nodes.filter((n) => (n.subject ?? n.label).toLowerCase() === s);

describe("normalization and entity resolution", () => {
  it("normalizes units, currencies and scaled values locally", () => {
    expect(normalizeValue(20, "DT")).toEqual({ value: 20, unit: "TND", financial: true });
    expect(normalizeValue(12, "k€")).toEqual({ value: 12000, unit: "EUR", financial: true });
    expect(normalizeValue(30, "%")).toEqual({ value: 30, unit: "%", financial: false });
    expect(normalizeValue(100, "personnes")).toEqual({ value: 100, financial: false }); // count nouns are not units
    expect(normalizeFact({ fid: "x", type: "entity", text: "participants_actual", subject: "participants_actual", value: 120, evidence: [{ blockId: "b", quote: "120 participants", label: "" }] }, "Le forum a accueilli 120 participants.")).toMatchObject({ type: "quantity", value: 120, identity: "num:participant|" });
    expect(normalizeValue(5, "km")).toEqual({ value: 5, unit: "km", financial: false });
    expect(namedEntities("Le Forum Jeunesse est organisé par l'Association Horizon à Sfax.").map((e) => `${e.type}:${e.name}`)).toEqual([
      "event:Forum Jeunesse",
      "organization:Association Horizon",
      "location:Sfax",
    ]);
    expect(namedEntities("Participants : 100. Selon le rapport, Recettes : 2000 TND.")).toEqual([]);
    expect(normalizeFact({ fid: "x", type: "money", text: "Fee", value: 20, unit: "dinars", subject: "fee", evidence: [] })).toMatchObject({ type: "financial_value", unit: "TND", value: 20 });
    expect(normalizeFact({ fid: "x", type: "entity", text: "Mme Leila Ben Salah", evidence: [] }).type).toBe("person");
    expect(normalizeFact({ fid: "x", type: "entity", text: "Université de Tunis", evidence: [] }).type).toBe("organization");
    expect(normalizeFact({ fid: "x", type: "entity", text: "Quantum synergy", evidence: [] })).toMatchObject({ type: "concept", resolved: false });
  });
  it("derives value identities from the document's own labels, not model wording", () => {
    expect(documentLabel("Participants : 100 personnes inscrites.", "Participants : 100", 100)).toBe("Participants");
    expect(documentLabel("Le forum a accueilli 120 participants selon le rapport.", "120 participants", 120)).toBe("participants");
    expect(documentLabel("Frais d'inscription : 20 TND par participant.", "20 TND", 20)).toBe("Frais d'inscription");
    expect(documentLabel("Coûts : matériel 12 000 €, logiciels 8 500 €.", "8 500 €", 8500)).toBe("logiciels");
    const a = normalizeFact({ fid: "a", type: "quantity", text: "Number of registered participants", value: 100, subject: "registered participants", evidence: [{ blockId: "b", quote: "Participants : 100", label: "" }] }, "Participants : 100 personnes inscrites.");
    const b = normalizeFact({ fid: "b", type: "quantity", text: "Final attendance", value: 120, subject: "attendance", evidence: [{ blockId: "c", quote: "120 participants", label: "" }] }, "Le forum a accueilli 120 participants.");
    expect(a.identity).toBe(b.identity);
    expect(valueKey("Total", "budget matériel", "")).not.toBe(valueKey("Total", "budget formation", ""));
  });
  it("resolves entity names deterministically", () => {
    expect(entityKey("L'Association Horizon")).toBe(entityKey("association horizon"));
    expect(entityKey("Horizon SARL")).toBe(entityKey("Horizon"));
    expect(entityKey("Les participants")).toBe(entityKey("participant"));
    expect(relationType("organisé par")).toBe("belongs_to");
    expect(relationType("dépend de")).toBe("depends_on");
  });
});

describe("Digital Twin construction", () => {
  const t = twinOf();
  const node = (id: string) => t.nodes.find((n) => n.nodeId === id)!;

  it("builds typed nodes with stable ids, normalized values and no invented facts", () => {
    expect(t.facts.find((f) => f.text === "Invented claim")).toBeUndefined();
    expect(t.nodes.some((n) => n.label === "Invented claim")).toBe(false);
    expect(t.nodes.some((n) => ["revenue", "participants_actual"].includes(n.label))).toBe(false); // not written in the quote
    expect(t.notes.join(" ")).toMatch(/2 entity name/);
    const again = twinOf();
    expect(again.nodes.map((n) => n.nodeId).sort()).toEqual(t.nodes.map((n) => n.nodeId).sort());
    expect(again.edges.map((e) => e.edgeId).sort()).toEqual(t.edges.map((e) => e.edgeId).sort());
    expect(byLabel(t.nodes, "registration fee")[0]).toMatchObject({ type: "financial_value", value: 20, unit: "TND", normalized: "20 TND" });
    expect(byLabel(t.nodes, "profit")[0]).toMatchObject({ unit: "TND", value: 500 });
    expect(t.nodes.find((n) => n.label === "Association Horizon")?.type).toBe("organization");
    expect(t.nodes.find((n) => n.label === "Sfax")?.type).toBe("location");
    expect(t.nodes.find((n) => n.label === "Forum Jeunesse")?.type).toBe("event");
  });

  it("keeps conflicting participant counts as separate nodes linked by contradicts", () => {
    const participants = byLabel(t.nodes, "participants").filter((n) => n.type === "quantity");
    expect(participants.map((n) => n.value).sort()).toEqual([100, 120]);
    const c = t.edges.find((e) => e.type === "contradicts" && [e.source, e.target].sort().join() === participants.map((n) => n.nodeId).sort().join());
    expect(c).toBeDefined();
    expect(participants.every((n) => n.verification === "contradicted")).toBe(true);
    expect(t.det.findings.some((f) => f.title.includes("participants"))).toBe(true);
    expect(participants.every((n) => n.findingIds.length > 0)).toBe(true);
  });

  it("represents Participants × Fee → Revenue and Revenue − Expenses → Profit", () => {
    const calcs = t.nodes.filter((n) => n.type === "calculated_value");
    expect(calcs).toHaveLength(2);
    const revenue = calcs.find((n) => n.calculation!.operation === "product")!;
    expect(revenue.calculation).toMatchObject({ operandValues: [100, 20], expected: 2000, declaredValue: 2000, consistent: true });
    expect(revenue.calculation!.operands.map((id) => node(id).subject)).toEqual(["participants", "registration fee"]);
    expect(revenue.label).toBe("Recettes = Participants × Frais d'inscription");
    const from = t.edges.filter((e) => e.type === "calculated_from" && e.source === revenue.nodeId).sort((a, b) => a.calculation!.operandIndex - b.calculation!.operandIndex);
    expect(from.map((e) => node(e.target).subject)).toEqual(["participants", "registration fee"]);
    const profit = calcs.find((n) => n.calculation!.operation === "difference")!;
    expect(profit.calculation!.operands.map((id) => node(id).subject)).toEqual(["revenue", "expenses"]);
    // The stated revenue is both a result (of the product) and an operand (of the difference): one node.
    expect(revenue.calculation!.declared).toBe(profit.calculation!.operands[0]);
    expect(t.edges.some((e) => e.type === "equivalent_to" && e.verification === "consistent" && [e.source, e.target].includes(revenue.nodeId))).toBe(true);
    expect(t.edges.some((e) => e.type === "depends_on" && e.source === revenue.calculation!.declared && e.target === revenue.nodeId)).toBe(true);
  });

  it("links every node to its source block, page and passage", () => {
    for (const n of t.nodes) {
      expect(n.sources.length).toBeGreaterThan(0);
      for (const s of n.sources) {
        expect(t.blocks.some((b) => b.id === s.blockId)).toBe(true);
        expect(s.passage.toLowerCase()).toContain(s.quote.toLowerCase());
        expect(s.documentVersion).toBe(1);
        expect(s.page).toBeGreaterThan(0);
      }
    }
    expect(byLabel(t.nodes, "participants").find((n) => n.value === 120)!.sources[0].page).toBe(2);
  });

  it("extracts stated relationships, events, date order and mentions, keeping origins distinguishable", () => {
    const forum = t.nodes.find((n) => n.label === "Forum Jeunesse")!;
    const horizon = t.nodes.find((n) => n.label === "Association Horizon")!;
    expect(t.edges.find((e) => e.type === "belongs_to" && e.source === forum.nodeId && e.target === horizon.nodeId)).toMatchObject({ origin: "explicit", derivation: "analysis" });
    const start = t.nodes.find((n) => n.type === "date" && n.value === "2026-05-12" && n.subject === "forum")!;
    const forumEvent = t.nodes.find((n) => n.type === "event" && n.label === "forum")!;
    expect(t.edges.some((e) => e.type === "belongs_to" && e.source === start.nodeId && e.target === forumEvent.nodeId)).toBe(true);
    expect(t.nodes.some((n) => n.label === "kick-off" && n.type === "event")).toBe(false); // paraphrase not in the text
    expect(t.edges.find((e) => e.type === "occurs_before" && e.source === start.nodeId)).toMatchObject({ verification: "consistent", origin: "inferred" });
    expect(t.edges.filter((e) => e.type === "references").every((e) => e.origin === "inferred" && e.derivation === "deterministic")).toBe(true);
    expect(t.edges.every((e) => ["explicit", "inferred"].includes(e.origin))).toBe(true);
  });

  it("passes integrity validation and reports statistics", () => {
    const report = validateGraph(t.nodes, t.edges, { documentVersion: 1, blockIds: new Set(t.blocks.map((b) => b.id)) });
    expect(report.errors).toEqual([]);
    expect(report.valid).toBe(true);
    const s = statistics(t.nodes, t.edges);
    expect(s).toMatchObject({ calculations: 2, contradictions: 1 });
    expect(s.entities).toBeGreaterThanOrEqual(3);
    expect(s.unresolved).toBeGreaterThanOrEqual(2);
  });
});

describe("integrity checks", () => {
  const t = twinOf();
  it("detects cycles, dangling edges, duplicates, invalid operands and silent conflicts", () => {
    expect(findCycles([{ type: "calculated_from", source: "a", target: "b" }, { type: "depends_on", source: "b", target: "a" }])).toEqual([["a", "b"]]);
    expect(findCycles([{ type: "calculated_from", source: "a", target: "b" }, { type: "related_to", source: "b", target: "a" }])).toEqual([]);
    const calc = t.nodes.find((n) => n.type === "calculated_value")!;
    const operand = calc.calculation!.operands[0];
    const cyclic = [...t.edges, { ...t.edges[0], edgeId: "e_cycle", type: "depends_on" as const, source: operand, target: calc.nodeId }];
    const r1 = validateGraph(t.nodes, cyclic, { documentVersion: 1 });
    expect(r1.checks.acyclicCalculations).toBe(false);
    expect(r1.cycles[0]).toEqual(expect.arrayContaining([operand, calc.nodeId]));

    const r2 = validateGraph(t.nodes, [...t.edges, { ...t.edges[0], edgeId: "e_x", target: "n_missing" }, { ...t.edges[1], edgeId: "e_dup" }], { documentVersion: 1 });
    expect(r2.errors.map((e) => e.code)).toEqual(expect.arrayContaining(["DANGLING_EDGE", "DUPLICATE_RELATIONSHIP"]));

    const tampered = t.nodes.map((n) => (n.nodeId === calc.nodeId ? { ...n, calculation: { ...n.calculation!, operandValues: [100, 0], operation: "quotient" } } : n));
    expect(validateGraph(tampered, t.edges, { documentVersion: 1 }).errors.map((e) => e.code)).toContain("INVALID_CALCULATION");

    const unlinked = t.edges.filter((e) => !(e.type === "contradicts" && e.derivation === "deterministic"));
    expect(validateGraph(t.nodes, unlinked, { documentVersion: 1 }).errors.map((e) => e.code)).toContain("UNLINKED_CONFLICT");

    const badSource = t.nodes.map((n, i) => (i === 0 ? { ...n, sources: [{ ...n.sources[0], quote: "not in passage" }] } : n));
    expect(validateGraph(badSource, t.edges, { documentVersion: 1 }).checks.validSources).toBe(false);
    expect(validateGraph(t.nodes, t.edges, { documentVersion: 2 }).checks.versionConsistent).toBe(false);
  });
  it("flags an inconsistent calculation as a contradiction with the stated value", () => {
    const wrong = [...FIXTURE];
    wrong[2] = "Recettes : 2000 TND. Dépenses : 1500 TND. Bénéfice : 700 TND.";
    const w = twinOf(wrong);
    const profit = w.nodes.find((n) => n.type === "calculated_value" && n.calculation!.operation === "difference")!;
    expect(profit).toMatchObject({ value: 500, verification: "contradicted" });
    expect(profit.calculation).toMatchObject({ declaredValue: 700, consistent: false });
    expect(w.edges.some((e) => e.type === "contradicts" && [e.source, e.target].includes(profit.nodeId) && e.findingIds.length === 1)).toBe(true);
    expect(validateGraph(w.nodes, w.edges, { documentVersion: 1 }).valid).toBe(true);
  });
});

describe("versions and enrichment", () => {
  it("compares versions: added, removed and modified facts", () => {
    const v1 = twinOf();
    const edited = [...FIXTURE];
    edited[2] = "Recettes : 2000 TND. Dépenses : 1200 TND. Bénéfice : 800 TND.";
    const v2 = twinOf(edited, 2);
    const diff = compareGraphs(v1, v2);
    const changed = diff.modified.map((m) => `${m.label}:${m.before.value}->${m.after.value}`);
    expect(changed).toEqual(expect.arrayContaining(["Dépenses:1500->1200", "Bénéfice:500->800"]));
    expect(diff.summary.unchanged).toBeGreaterThan(5);
    expect(diff.summary.modified).toBeGreaterThanOrEqual(2);
  });
  it("applies only validated enrichment proposals, marked inferred and unverified", () => {
    const t = twinOf();
    const concept = { ...t.nodes[0], nodeId: "n_concept", type: "concept" as const, label: "Quantum synergy" };
    const nodes = [...t.nodes, concept];
    const payload = enrichmentPayload(nodes, ["n_concept"]);
    const ref = [...payload.refs].find(([, n]) => n.nodeId === "n_concept")![0];
    const horizon = [...payload.refs].find(([, n]) => n.label === "Association Horizon")![0];
    const added: string[] = [];
    const counts = applyEnrichment(
      {
        kinds: [{ id: ref, kind: "organization" }],
        rels: [
          { s: ref, t: horizon, type: "related_to", q: "Association Horizon" },
          { s: ref, t: horizon, type: "related_to", q: "a quote that does not exist" },
          { s: ref, t: "N99", type: "related_to", q: "Association Horizon" },
          { s: ref, t: horizon, type: "owns", q: "Association Horizon" },
        ],
      },
      payload.refs,
      ["n_concept"],
      (type, s, tt) => (added.push(`${type}:${s}:${tt}`), { edgeId: "x" } as never),
    );
    expect(counts).toEqual({ kindsApplied: 1, relationshipsAdded: 1, rejected: 3 });
    expect(concept.type).toBe("organization");
    expect(payload.text).not.toMatch(/2000 TND|Recettes/); // only entity/claim excerpts are sent
  });
});
