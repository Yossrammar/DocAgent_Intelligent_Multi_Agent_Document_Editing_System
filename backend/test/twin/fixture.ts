// Shared Phase 4/5 fixture: the event budget, its Analysis output and the resulting twin (offline).
import { AnalysisAgent } from "../../src/agents/agents.js";
import { buildContext } from "../../src/agents/context.js";
import { validate } from "../../src/agents/deterministic.js";
import { analysisOutput } from "../../src/agents/types.js";
import { buildGraph } from "../../src/twin/build.js";
import type { DocumentBlock } from "../../src/types/documents.js";

export const block = (n: number, text: string, page?: number) =>
  ({ id: `b_${String(n).padStart(12, "0")}`, order: n, type: "paragraph", text, status: "extracted", source: { origin: "pdf_text", label: `Page ${page ?? 1}, paragraph ${n}`, page: page ?? 1 }, page: page ?? 1 }) as DocumentBlock;

/** The Phase 4 fixture: an event budget with a conflicting participant count. */
export const FIXTURE = [
  "Budget de l'événement « Forum Jeunesse » organisé par l'Association Horizon à Sfax.",
  "Participants : 100 personnes inscrites. Frais d'inscription : 20 TND par participant.",
  "Recettes : 2000 TND. Dépenses : 1500 TND. Bénéfice : 500 TND.",
  "Le forum a accueilli 120 participants selon le rapport final.",
  "Le forum commencera le 12 mai 2026 et se terminera le 14 mai 2026.",
];
export const blocks = (texts = FIXTURE) => texts.map((t, i) => block(i + 1, t, i < 3 ? 1 : 2));

/** What the Analysis agent returns for the fixture (refs and quotes are then verified by Phase 3 code). */
export const analysis = (texts = FIXTURE) => {
  const second = texts[2];
  const rev = Number(/Recettes : (\d+)/.exec(second)![1]);
  const exp = Number(/Dépenses : (\d+)/.exec(second)![1]);
  const prof = Number(/Bénéfice : (\d+)/.exec(second)![1]);
  return analysisOutput.parse({
    summary: "Event budget.",
    facts: [
      { t: "entity", text: "Association Horizon", s: "Association Horizon", k: "organization", b: "B1", q: "Association Horizon" },
      { t: "entity", text: "Forum Jeunesse", s: "Forum Jeunesse", b: "B1", q: "Forum Jeunesse" },
      { t: "entity", text: "Sfax", s: "Sfax", k: "location", b: "B1", q: "Sfax" },
      { t: "relationship", text: "Forum Jeunesse organisé par l'Association Horizon", s: "Forum Jeunesse", o: "Association Horizon", r: "organisé par", b: "B1", q: "« Forum Jeunesse » organisé par l'Association Horizon" },
      { t: "quantity", text: "100 participants", v: 100, s: "participants", b: "B2", q: "Participants : 100 personnes inscrites" },
      { t: "money", text: "Registration fee", v: 20, u: "TND", s: "registration fee", b: "B2", q: "Frais d'inscription : 20 TND" },
      { t: "money", text: "Revenue", v: rev, u: "TND", s: "revenue", b: "B3", q: `Recettes : ${rev} TND` },
      { t: "money", text: "Expenses", v: exp, u: "TND", s: "expenses", b: "B3", q: `Dépenses : ${exp} TND` },
      { t: "money", text: "Profit", v: prof, u: "DT", s: "profit", b: "B3", q: `Bénéfice : ${prof} TND` },
      { t: "quantity", text: "120 participants", v: 120, s: "participants", b: "B4", q: "120 participants" },
      { t: "date", text: "Forum start", d: "2026-05-12", s: "forum", b: "B5", q: "commencera le 12 mai 2026" },
      { t: "date", text: "Forum start (paraphrase)", d: "2026-05-12", s: "kick-off", b: "B5", q: "commencera le 12 mai 2026" },
      { t: "claim", text: "Invented claim", b: "B9", q: "not in the document" },
      { t: "entity", text: "revenue", s: "revenue", b: "B3", q: "Recettes" },
      { t: "entity", text: "participants_actual", s: "participants_actual", b: "B4", q: "120 participants" },
    ],
    checks: [
      { op: "product", label: "Revenue", operands: [{ v: 100, b: "B2", q: "Participants : 100", l: "participants" }, { v: 20, b: "B2", q: "20 TND", u: "TND", l: "registration fee" }], declared: { v: rev, b: "B3", q: `Recettes : ${rev} TND`, u: "TND", l: "revenue" } },
      { op: "difference", label: "Profit", operands: [{ v: rev, b: "B3", q: `Recettes : ${rev} TND`, u: "TND", l: "revenue" }, { v: exp, b: "B3", q: `Dépenses : ${exp} TND`, u: "TND", l: "expenses" }], declared: { v: prof, b: "B3", q: `Bénéfice : ${prof} TND`, u: "TND", l: "profit" } },
    ],
    order: [{ label: "Forum start/end", first: { d: "2026-05-12", b: "B5", q: "commencera le 12 mai 2026" }, second: { d: "2026-05-14", b: "B5", q: "se terminera le 14 mai 2026" } }],
  });
};
/** Runs the real Phase 3 verification + deterministic engine, then builds the twin. */
export function twinOf(texts = FIXTURE, version = 1) {
  const bs = blocks(texts);
  const ctx = buildContext(bs, 12000, 3);
  const out = analysis(texts);
  const { facts } = AnalysisAgent.facts(ctx, out);
  const det = validate(ctx, out, facts);
  return { ...buildGraph({ documentVersion: version, blocks: bs, facts, findings: det.findings, structures: det.structures }), blocks: bs, det, facts };
}
