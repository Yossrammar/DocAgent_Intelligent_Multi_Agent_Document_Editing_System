// Final MVP — review application, Domino simulation, assistant validation and export helpers (offline, no AI, no database).
import { describe, expect, it } from "vitest";
import { assistantOutput, pickBlocks } from "../../src/assistant/assistant-service.js";
import { pdfSafe } from "../../src/export/export-service.js";
import { applyToBlocks } from "../../src/review/review-service.js";
import { formatLike, rewriteQuote, simulate } from "../../src/twin/simulate.js";
import type { TwinEdge, TwinNode } from "../../src/twin/types.js";
import { FIXTURE, blocks, twinOf } from "../twin/fixture.js";

const graph = () => {
  const t = twinOf();
  return { nodes: t.nodes as TwinNode[], edges: t.edges as TwinEdge[] };
};
const node = (nodes: TwinNode[], type: string, label: string) => nodes.find((n) => n.type === type && n.label === label)!;

describe("human validation: applying approved proposals", () => {
  it("replaces exactly one verified passage and keeps every other block", () => {
    const bs = blocks();
    const { blocks: out, problems } = applyToBlocks(bs, [{ blockId: bs[3].id, kind: "replace", original: "120 participants", proposed: "100 participants" }]);
    expect(problems).toEqual([]);
    expect(out[3].text).toBe("Le forum a accueilli 100 participants selon le rapport final.");
    expect(out.filter((b, i) => b !== bs[i]).length).toBe(1);
  });
  it("inserts an answer after its block without inventing content", () => {
    const bs = blocks();
    const { blocks: out } = applyToBlocks(bs, [{ blockId: bs[1].id, kind: "insert", proposed: "Lieu : Palais des Congrès de Sfax." }]);
    expect(out).toHaveLength(bs.length + 1);
    expect(out[2]).toMatchObject({ type: "paragraph", text: "Lieu : Palais des Congrès de Sfax.", status: "new" });
  });
  it("refuses stale, unknown and ambiguous targets", () => {
    const bs = blocks();
    const codes = applyToBlocks(bs, [
      { blockId: "b_missing", kind: "replace", original: "x", proposed: "y" },
      { blockId: bs[2].id, kind: "replace", original: "Recettes : 9999 TND", proposed: "Recettes : 1 TND" },
      { blockId: bs[2].id, kind: "replace", original: "TND", proposed: "EUR" },
    ]).problems.map((p) => p.code);
    expect(codes).toEqual(["BLOCK_NOT_FOUND", "PASSAGE_CHANGED", "AMBIGUOUS_PASSAGE"]);
  });
});

describe("Domino Effect Engine", () => {
  it("propagates Participants 100 → 130 to revenue 2600 and profit 1100 in topological order", () => {
    const { nodes, edges } = graph();
    const participants = nodes.find((n) => n.type === "quantity" && n.value === 100)!;
    const r = simulate(nodes, edges, participants.nodeId, 130);
    const after = Object.fromEntries(r.changes.map((c) => [`${c.role}:${c.label.split(" =")[0]}`, c.after]));
    expect(after).toMatchObject({ "input:Participants": 130, "calculated:Recettes": 2600, "stated:Recettes": 2600, "calculated:Bénéfice": 1100, "stated:Bénéfice": 1100 });
    const order = r.changes.map((c) => `${c.role}:${c.label.split(" =")[0]}`);
    expect(order.indexOf("stated:Recettes")).toBeLessThan(order.indexOf("calculated:Bénéfice"));
    expect(r.issues).toEqual([]);
    // Passages rewritten from the document's own wording; one edit per passage.
    expect(r.passages.map((p) => p.proposed).sort()).toEqual(["Bénéfice : 1100 TND", "Participants : 130 personnes inscrites", "Recettes : 2600 TND"].sort());
    expect(new Set(r.passages.map((p) => `${p.blockId}|${p.original}`)).size).toBe(r.passages.length);
  });
  it("does not fabricate dependencies and rejects invalid inputs", () => {
    const { nodes, edges } = graph();
    const actual = nodes.find((n) => n.type === "quantity" && n.value === 120)!;
    const r = simulate(nodes, edges, actual.nodeId, 150);
    expect(r.changes).toHaveLength(1);
    expect(r.issues.map((i) => i.code)).toContain("NO_DEPENDENTS");
    const date = nodes.find((n) => n.type === "date")!;
    expect(() => simulate(nodes, edges, date.nodeId, 1)).toThrow(/numerical fact/);
    expect(() => simulate(nodes, edges, actual.nodeId, Number.NaN)).toThrow(/finite/);
  });
  it("handles division by zero, incompatible units and cycles safely", () => {
    const n = (nodeId: string, value: number, unit?: string): TwinNode =>
      ({ nodeId, type: "quantity", label: nodeId, value, ...(unit ? { unit } : {}), matchKey: nodeId, aliases: [], sources: [], factIds: [], findingIds: [], verification: "source_verified", origin: "explicit", derivation: "analysis" }) as TwinNode;
    const calc = (nodeId: string, operation: string): TwinNode => ({ ...n(nodeId, 0), type: "calculated_value", calculation: { cid: nodeId, label: nodeId, operation, operands: [], operandValues: [], declared: "", expected: 0, declaredValue: 0, consistent: true } }) as TwinNode;
    const from = (c: string, o: string, operandIndex: number): TwinEdge => ({ edgeId: `${c}-${o}`, type: "calculated_from", source: c, target: o, evidence: [], findingIds: [], verification: "consistent", origin: "inferred", derivation: "deterministic", calculation: { cid: c, operation: "", operandIndex, operandCount: 2 } }) as TwinEdge;
    const dep = (d: string, c: string): TwinEdge => ({ edgeId: `${d}>${c}`, type: "depends_on", source: d, target: c, evidence: [], findingIds: [], verification: "consistent", origin: "inferred", derivation: "deterministic" }) as TwinEdge;

    const div = simulate([n("a", 10), n("b", 2), calc("q", "quotient")], [from("q", "a", 0), from("q", "b", 1)], "b", 0);
    expect(div.issues.map((i) => i.code)).toContain("DIVISION_BY_ZERO");
    const units = simulate([n("x", 1, "EUR"), n("y", 1, "TND"), calc("s", "sum")], [from("s", "x", 0), from("s", "y", 1)], "x", 5);
    expect(units.issues.map((i) => i.code)).toContain("INCOMPATIBLE_UNITS");
    const pct = simulate([n("part", 25), n("whole", 200), calc("p", "percentage")], [from("p", "part", 0), from("p", "whole", 1)], "part", 50);
    expect(pct.changes.find((c) => c.nodeId === "p")?.after).toBe(25);
    // a → c1 → d → c2 → a: a cycle is reported, never looped.
    const cyc = simulate([n("a", 1), n("b", 1), n("d", 2), calc("c1", "sum"), calc("c2", "sum")], [from("c1", "a", 0), from("c1", "b", 1), dep("d", "c1"), from("c2", "d", 0), from("c2", "b", 1), dep("a", "c2")], "b", 3);
    expect(cyc.issues.map((i) => i.code)).toContain("DEPENDENCY_CYCLE");
  });
  it("rewrites numbers in the document's own notation", () => {
    expect(formatLike("12 000", 15500)).toBe("15 500");
    expect(formatLike("1,500", 1200)).toBe("1,200");
    expect(formatLike("12,5", 13.75)).toBe("13,75");
    expect(rewriteQuote("Dépenses : 1500 TND", 1500, 1200)).toBe("Dépenses : 1200 TND");
    expect(rewriteQuote("Budget : 12 k€", 12000, 15000, 1000)).toBe("Budget : 15 k€");
    expect(rewriteQuote("100 ou 100", 100, 1)).toBeNull(); // ambiguous → never guessed
  });
});

describe("assistant and exports", () => {
  it("selects relevant blocks deterministically instead of sending the whole document", () => {
    const bs = blocks();
    expect(pickBlocks(bs, "Combien de participants au forum ?", 2)).toEqual([bs[1].id, bs[3].id]);
    expect(pickBlocks(bs, "zzz")).toEqual([]);
  });
  it("validates model output defensively", () => {
    const out = assistantOutput.parse({ answer: "ok", cites: [{ ref: "B1", q: "x" }, null], edits: "nope", extra: 1 });
    expect(out).toMatchObject({ answer: "ok", cites: [{ ref: "B1", q: "x" }], edits: [], questions: [] });
  });
  it("keeps French characters in PDFs and maps unsupported symbols", () => {
    expect(pdfSafe("Bénéfice : 500 € — œuvre « été » ç")).toBe("Bénéfice : 500 € — œuvre « été » ç");
    expect(pdfSafe("A → B − C ≥ 1 ✓ 😀")).toBe("A -> B - C >= 1 v ?");
    expect(FIXTURE.join(" ")).toContain("Bénéfice");
  });
});
