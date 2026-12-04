// Deterministic validation: arithmetic, percentages, units and dates are computed here,
// never by a model and never with eval. The model only points at operands it found in
// the text; every operand must be verifiable in its source block or the check is skipped.
import { blockText, clean, norm, stableId, verifyEvidence, type AgentContext } from "./context.js";
import type { AnalysisOutput, Calculation, Evidence, Fact, Finding } from "./types.js";

const NUMBER = /-?\d{1,3}(?:[   .,]\d{3})+(?:[.,]\d+)?|-?\d+(?:[.,]\d+)?/g;

/** Every plausible value of the numbers written in a text (French and English notations). */
export function numberCandidates(text: string): number[] {
  const out = new Set<number>();
  for (const raw of text.match(NUMBER) ?? []) {
    const t = raw.replace(/[   ]/g, "");
    const lastDot = t.lastIndexOf(".");
    const lastComma = t.lastIndexOf(",");
    const variants: string[] = [];
    if (lastDot >= 0 && lastComma >= 0) {
      variants.push(lastDot > lastComma ? t.replace(/,/g, "") : t.replace(/\./g, "").replace(",", "."));
    } else if (lastComma >= 0) {
      variants.push(t.replace(",", "."), t.replace(/,/g, "")); // 12,5 (fr) or 12,500 (en)
    } else if (lastDot >= 0) {
      variants.push(t, t.replace(/\./g, "")); // 12.5 (en) or 12.500 (fr thousands)
    } else variants.push(t);
    for (const v of variants) {
      const n = Number(v);
      if (Number.isFinite(n)) out.add(n);
    }
  }
  return [...out];
}
const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9);

/** Verifies that a model-provided number really appears in the quoted source text. */
export function verifiedNumber(ctx: AgentContext, ref: string, quote: string, value: number | null | undefined): Evidence | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const ev = verifyEvidence(ctx, ref, quote);
  if (!ev) return null;
  if (numberCandidates(ev.quote).some((n) => same(n, value))) return ev;
  // Quote too short: accept when the number is in the block, and quote around it.
  const block = ctx.byRef.get(ref.trim().toUpperCase());
  const text = block ? blockText(block) : "";
  for (const m of text.matchAll(NUMBER)) {
    if (numberCandidates(m[0]).some((n) => same(n, value))) {
      const start = Math.max(0, m.index! - 50);
      return { ...ev, quote: text.slice(start, m.index! + m[0].length + 30).trim() };
    }
  }
  return null;
}

const UNIT_ALIASES: Record<string, string> = { "€": "EUR", eur: "EUR", euro: "EUR", euros: "EUR", "$": "USD", usd: "USD", dollars: "USD", "%": "%", pct: "%", percent: "%", "pour cent": "%", "k€": "kEUR", keur: "kEUR", "m€": "MEUR", tnd: "TND", dt: "TND", dinar: "TND", dinars: "TND" };
export const unitOf = (u?: string) => {
  const k = norm(u ?? "").replace(/\.$/, "");
  return k ? (UNIT_ALIASES[k] ?? k) : undefined;
};
export const CURRENCIES = new Set(["EUR", "USD", "kEUR", "MEUR", "TND"]);
const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function compute(op: string, values: number[]): number | null {
  if (!values.length) return null;
  switch (op) {
    case "sum":
      return values.reduce((a, b) => a + b, 0);
    case "difference":
      return values.length === 2 ? values[0] - values[1] : null;
    case "product":
      return values.reduce((a, b) => a * b, 1);
    case "quotient": // operands: dividend, divisor
      return values.length === 2 && values[1] !== 0 ? values[0] / values[1] : null;
    case "average":
      return values.reduce((a, b) => a + b, 0) / values.length;
    case "percentage": // operands: part, whole → percent
      return values.length === 2 && values[1] !== 0 ? (values[0] / values[1]) * 100 : null;
    case "percent_of": // operands: percent, base → value
      return values.length === 2 ? (values[0] / 100) * values[1] : null;
    default:
      return null;
  }
}
/** Rounding tolerance: written figures are often rounded to the shown precision. */
export function withinTolerance(expected: number, declared: number) {
  return Math.abs(expected - declared) <= Math.max(0.011, Math.abs(expected) * 0.005);
}

export interface ValueRef {
  label?: string;
  value: number;
  unit?: string;
  evidence: Evidence;
}
/** A calculation the document states, with every operand verified in its source block. */
export interface CalculationStructure {
  cid: string;
  label: string;
  operation: string;
  operands: ValueRef[];
  declared: ValueRef;
  expected: number;
  unit?: string;
  consistent: boolean;
  findingId?: string;
}
export interface OrderStructure {
  oid: string;
  label: string;
  first: { date: string; evidence: Evidence };
  second: { date: string; evidence: Evidence };
  consistent: boolean;
  findingId?: string;
}
export interface DeterministicResult {
  findings: Finding[];
  checks: { total: number; consistent: number; inconsistent: number; skipped: number; notes: string[] };
  structures: { calculations: CalculationStructure[]; orders: OrderStructure[] };
}

export function validate(ctx: AgentContext, analysis: Pick<AnalysisOutput, "checks" | "order">, facts: Fact[]): DeterministicResult {
  const findings: Finding[] = [];
  const result: DeterministicResult = { findings, checks: { total: 0, consistent: 0, inconsistent: 0, skipped: 0, notes: [] }, structures: { calculations: [], orders: [] } };

  // 1. Arithmetic declared in the document.
  for (const c of analysis.checks) {
    result.checks.total++;
    const operands = c.operands.map((o) => ({ o, ev: verifiedNumber(ctx, o.b, o.q, o.v) }));
    const declaredEv = verifiedNumber(ctx, c.declared.b, c.declared.q, c.declared.v);
    if (operands.length < 2 && c.op !== "average") {
      result.checks.skipped++;
      continue;
    }
    if (!declaredEv || operands.some((x) => !x.ev)) {
      result.checks.skipped++;
      result.checks.notes.push(`"${c.label}": an operand could not be verified in the source text; not evaluated.`);
      continue;
    }
    const units = new Set(operands.map((x) => unitOf(x.o.u)).filter(Boolean));
    if (c.op === "sum" || c.op === "difference" || c.op === "average") {
      if (units.size > 1) {
        findings.push({
          fid: stableId("f", "unit", c.label, [...units]),
          agents: ["analysis"],
          category: "unit",
          severity: "medium",
          title: `Mixed units in "${c.label}"`,
          explanation: `The values combined use different units (${[...units].join(", ")}). The result cannot be checked without a conversion stated in the document.`,
          evidence: operands.map((x) => x.ev!),
          status: "open",
        });
        result.checks.skipped++;
        continue;
      }
    }
    const values = operands.map((x) => x.o.v as number);
    const expected = compute(c.op, values);
    if (expected === null) {
      result.checks.skipped++;
      continue;
    }
    const declared = c.declared.v as number;
    const unit = c.op === "percentage" ? "%" : (unitOf(c.declared.u) ?? [...units][0]);
    const structure: CalculationStructure = {
      cid: stableId("c", c.op, values, declared, operands.map((x) => x.ev!.blockId)),
      label: clean(c.label, 160),
      operation: c.op,
      operands: operands.map((x) => ({ ...(x.o.l ? { label: clean(x.o.l, 80) } : {}), value: x.o.v as number, ...(unitOf(x.o.u) ? { unit: unitOf(x.o.u) } : {}), evidence: x.ev! })),
      declared: { ...(c.declared.l ? { label: clean(c.declared.l, 80) } : {}), value: declared, ...(unit ? { unit } : {}), evidence: declaredEv },
      expected: round(expected),
      ...(unit ? { unit } : {}),
      consistent: withinTolerance(expected, declared),
    };
    result.structures.calculations.push(structure);
    if (structure.consistent) {
      result.checks.consistent++;
      continue;
    }
    result.checks.inconsistent++;
    const difference = round(declared - expected);
    const calculation: Calculation = {
      operation: c.op,
      operands: operands.map((x) => ({ value: x.o.v as number, unit: unitOf(x.o.u), evidence: x.ev! })),
      expected: round(expected),
      declared,
      difference,
      unit,
      declaredEvidence: declaredEv,
    };
    const relative = expected === 0 ? 1 : Math.abs(difference / expected);
    structure.findingId = stableId("f", "numerical", c.op, values, declared);
    findings.push({
      fid: structure.findingId,
      agents: ["analysis"],
      category: "numerical",
      severity: CURRENCIES.has(unit ?? "") || relative > 0.05 ? "high" : "medium",
      title: `Incorrect ${c.op === "percentage" || c.op === "percent_of" ? "percentage" : c.op === "sum" ? "total" : c.op}: ${c.label}`,
      explanation: `Computed ${c.op} of ${values.join(", ")} = ${round(expected)}${unit ? ` ${unit}` : ""}, but the document states ${declared}${unit ? ` ${unit}` : ""} (difference ${difference > 0 ? "+" : ""}${difference}).`,
      evidence: [...operands.map((x) => x.ev!), declaredEv].filter((e, i, all) => all.findIndex((o) => o.blockId === e.blockId && o.quote === e.quote) === i),
      resolution: "Check the figures and correct either the operands or the stated result. The correct value cannot be decided automatically.",
      calculation,
      status: "open",
    });
  }

  // 2. Date ordering stated in the document (e.g. a start date after its end date).
  for (const o of analysis.order) {
    result.checks.total++;
    const a = verifyEvidence(ctx, o.first.b, o.first.q);
    const b = verifyEvidence(ctx, o.second.b, o.second.q);
    const da = isoDate(o.first.d);
    const db = isoDate(o.second.d);
    if (!a || !b || !da || !db || !dateInQuote(da, a.quote) || !dateInQuote(db, b.quote)) {
      result.checks.skipped++;
      continue;
    }
    const order: OrderStructure = { oid: stableId("o", o.label, da, db), label: clean(o.label, 160), first: { date: da, evidence: a }, second: { date: db, evidence: b }, consistent: da <= db };
    result.structures.orders.push(order);
    if (order.consistent) {
      result.checks.consistent++;
      continue;
    }
    result.checks.inconsistent++;
    order.findingId = stableId("f", "date-order", o.label, da, db);
    findings.push({
      fid: order.findingId,
      agents: ["analysis"],
      category: "date",
      severity: "high",
      title: `Date order: ${o.label}`,
      explanation: `${da} is expected to come before ${db}, but it is later.`,
      evidence: [a, b],
      resolution: "Confirm which date is correct.",
      status: "open",
    });
  }

  // 3. The same event or quantity given different values in different places.
  const groups = new Map<string, Fact[]>();
  for (const f of facts) {
    if (!f.subject || !["date", "money", "quantity", "percentage"].includes(f.type)) continue;
    const key = `${f.type === "date" ? "date" : "num"}:${norm(f.subject).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  for (const [key, group] of groups) {
    const isDate = key.startsWith("date:");
    const distinct = new Map<string, Fact>();
    for (const f of group) {
      const v = isDate ? f.date : f.value !== undefined ? `${f.value}|${unitOf(f.unit) ?? ""}` : undefined;
      if (v && !distinct.has(v)) distinct.set(v, f);
    }
    if (!isDate && new Set([...distinct.keys()].map((k) => k.split("|")[1])).size > 1) continue; // different units: not comparable
    if (distinct.size < 2) continue;
    result.checks.total++;
    result.checks.inconsistent++;
    const items = [...distinct.values()];
    findings.push({
      fid: stableId("f", "conflict", key, [...distinct.keys()].sort()),
      agents: ["analysis"],
      category: isDate ? "date" : "numerical",
      severity: "high",
      title: `${isDate ? "Conflicting dates" : "Conflicting values"} for "${items[0].subject}"`,
      explanation: `The document gives ${items.map((f) => (isDate ? f.date : `${f.value}${f.unit ? ` ${f.unit}` : ""}`)).join(" and ")} for the same ${isDate ? "event" : "item"}. Which one is correct cannot be determined automatically.`,
      evidence: items.flatMap((f) => f.evidence.slice(0, 1)),
      resolution: "Ask the author which value is correct; both statements are kept.",
      status: "open",
    });
  }
  return result;
}

/** Accepts YYYY-MM-DD or YYYY-MM; returns a sortable ISO string. */
export function isoDate(d?: string) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec((d ?? "").trim());
  if (!m) return undefined;
  const [, y, mo, da] = m;
  if (+mo < 1 || +mo > 12 || (da && (+da < 1 || +da > 31))) return undefined;
  return da ? `${y}-${mo}-${da}` : `${y}-${mo}`;
}
/** A date is only trusted if its year (and day, when given) appears in the quoted text. */
export function dateInQuote(iso: string, quote: string) {
  const [y, , d] = iso.split("-");
  if (!quote.includes(y)) return false;
  return !d || new RegExp(`(^|\\D)0?${Number(d)}(\\D|$)`).test(quote);
}
