// Domino Effect Engine: deterministic what-if propagation over validated Digital Twin dependencies.
// No eval, no AI, no mutation: it returns simulated values and the passages that would change.
import { compute, numberCandidates } from "../agents/deterministic.js";
import { formatValue } from "./normalize.js";
import type { TwinEdge, TwinNode } from "./types.js";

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
export interface SimulationPassage {
  nodeId: string;
  blockId: string;
  label: string;
  original: string;
  proposed: string;
}
export interface SimulationResult {
  input: { nodeId: string; label: string; before: number; after: number; unit?: string };
  changes: SimulationChange[];
  passages: SimulationPassage[];
  affectedNodeIds: string[];
  issues: { code: string; message: string; nodeId?: string }[];
}

const SYMBOL: Record<string, string> = { sum: "+", difference: "−", product: "×", quotient: "÷", average: "avg", percentage: "% of", percent_of: "% ×" };
const ADDITIVE = new Set(["sum", "difference", "average"]);
const round = (v: number) => Math.round(v * 1e6) / 1e6;

/** Writes a number in the style of the original token (thousand separator, decimal comma). */
export function formatLike(token: string, value: number) {
  const decimalComma = /\d,\d{1,2}$/.test(token) && !/\d,\d{3}$/.test(token);
  const sep = /\d[   ]\d{3}/.test(token) ? (token.match(/\d([   ])\d{3}/)?.[1] ?? " ") : /\d,\d{3}/.test(token) && !decimalComma ? "," : /\d\.\d{3}(?!\d)/.test(token) && !/\d\.\d{1,2}$/.test(token) ? "." : "";
  const decimals = Number.isInteger(value) ? 0 : Math.min(2, (String(round(value)).split(".")[1] ?? "").length);
  const [integer, frac] = Math.abs(value).toFixed(decimals).split(".");
  let int = integer;
  if (sep) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return `${value < 0 ? "-" : ""}${int}${frac ? (decimalComma || sep === "." ? "," : ".") + frac : ""}`;
}

/** Replaces the written occurrence of `before` in a quote (exactly one match), or null. */
export function rewriteQuote(quote: string, before: number, after: number, scale = 1) {
  const tokens = [...quote.matchAll(/-?\d{1,3}(?:[   .,]\d{3})+(?:[.,]\d+)?|-?\d+(?:[.,]\d+)?/g)].filter((m) =>
    numberCandidates(m[0]).some((v) => Math.abs(v * scale - before) <= Math.max(1e-9, Math.abs(before) * 1e-9)),
  );
  if (tokens.length !== 1) return null;
  const m = tokens[0];
  return quote.slice(0, m.index) + formatLike(m[0], round(after / scale)) + quote.slice(m.index! + m[0].length);
}

export function simulate(nodes: TwinNode[], edges: TwinEdge[], nodeId: string, value: number): SimulationResult {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const issues: SimulationResult["issues"] = [];
  const start = byId.get(nodeId);
  if (!start || typeof start.value !== "number" || !["quantity", "financial_value"].includes(start.type))
    throw Object.assign(new Error("Select a numerical fact (quantity or financial value)."), { code: "INVALID_SIMULATION" });
  if (!Number.isFinite(value)) throw Object.assign(new Error("The new value must be a finite number."), { code: "INVALID_SIMULATION" });

  // Dependency graph: operand → calculation (calculated_from, ordered) and calculation → stated value (depends_on).
  const operandsOf = new Map<string, string[]>();
  const next = new Map<string, Set<string>>();
  const link = (a: string, b: string) => next.set(a, (next.get(a) ?? new Set()).add(b));
  for (const e of edges.filter((x) => x.type === "calculated_from").sort((a, b) => (a.calculation?.operandIndex ?? 0) - (b.calculation?.operandIndex ?? 0))) {
    operandsOf.set(e.source, [...(operandsOf.get(e.source) ?? []), e.target]);
    link(e.target, e.source);
  }
  for (const e of edges.filter((x) => x.type === "depends_on")) if (byId.get(e.target)?.type === "calculated_value") link(e.target, e.source);

  // Downstream subgraph, then Kahn's topological order (a cycle leaves nodes unprocessed).
  const reach = new Set<string>([nodeId]);
  for (const queue = [nodeId]; queue.length; ) for (const n of next.get(queue.shift()!) ?? []) if (!reach.has(n)) { reach.add(n); queue.push(n); }
  const indeg = new Map([...reach].map((n) => [n, 0]));
  for (const a of reach) for (const b of next.get(a) ?? []) if (reach.has(b)) indeg.set(b, indeg.get(b)! + 1);
  const order: string[] = [];
  for (const queue = [...reach].filter((n) => indeg.get(n) === 0); queue.length; ) {
    const n = queue.shift()!;
    order.push(n);
    for (const b of next.get(n) ?? []) if (reach.has(b) && indeg.set(b, indeg.get(b)! - 1).get(b) === 0) queue.push(b);
  }
  if (order.length < reach.size) issues.push({ code: "DEPENDENCY_CYCLE", message: "A dependency cycle was found; values inside it were not recalculated." });

  const values = new Map<string, number>([[nodeId, value]]);
  const blocked = new Set<string>();
  const changes: SimulationChange[] = [{ nodeId, label: start.label, type: start.type, role: "input", unit: start.unit, before: start.value as number, after: value }];
  for (const id of order) {
    if (id === nodeId) continue;
    const n = byId.get(id)!;
    const upstream = [...reach].filter((u) => next.get(u)?.has(id));
    if (upstream.some((u) => blocked.has(u) || !values.has(u))) {
      blocked.add(id);
      continue;
    }
    if (n.type === "calculated_value") {
      const calc = n.calculation;
      const ops = operandsOf.get(id) ?? [];
      if (!calc || ops.length < 2) {
        issues.push({ code: "MISSING_DEPENDENCY", message: `"${n.label}" has incomplete operands.`, nodeId: id });
        blocked.add(id);
        continue;
      }
      const operandNodes = ops.map((o) => byId.get(o));
      const vals = operandNodes.map((o) => (o && values.has(o.nodeId) ? values.get(o.nodeId)! : typeof o?.value === "number" ? o.value : NaN));
      if (vals.some((v) => !Number.isFinite(v))) {
        issues.push({ code: "INVALID_OPERAND", message: `"${n.label}" has a non-numerical operand.`, nodeId: id });
        blocked.add(id);
        continue;
      }
      const units = new Set(operandNodes.map((o) => o?.unit ?? ""));
      if (ADDITIVE.has(calc.operation) && units.size > 1) {
        issues.push({ code: "INCOMPATIBLE_UNITS", message: `"${n.label}" adds values in different units (${[...units].filter(Boolean).join(", ") || "none"}).`, nodeId: id });
        blocked.add(id);
        continue;
      }
      const result = compute(calc.operation, vals);
      if (result === null || !Number.isFinite(result)) {
        issues.push({ code: ["quotient", "percentage"].includes(calc.operation) && vals[1] === 0 ? "DIVISION_BY_ZERO" : "INVALID_OPERATION", message: `"${n.label}" cannot be computed with these values${vals[1] === 0 ? " (division by zero)" : ""}.`, nodeId: id });
        blocked.add(id);
        continue;
      }
      values.set(id, round(result));
      const formula = operandNodes.map((o, k) => `${o?.label ?? "?"} ${formatValue(vals[k], o?.unit)}`).join(` ${SYMBOL[calc.operation] ?? calc.operation} `);
      changes.push({ nodeId: id, label: n.label, type: n.type, role: "calculated", unit: n.unit, before: typeof n.value === "number" ? n.value : NaN, after: round(result), formula });
    } else if (["quantity", "financial_value"].includes(n.type) && typeof n.value === "number") {
      const calcIn = upstream.find((u) => byId.get(u)?.type === "calculated_value");
      if (!calcIn) continue;
      values.set(id, values.get(calcIn)!);
      changes.push({ nodeId: id, label: n.label, type: n.type, role: "stated", unit: n.unit, before: n.value, after: values.get(calcIn)! });
    }
  }
  if (changes.length === 1) issues.push({ code: "NO_DEPENDENTS", message: "No validated calculation depends on this value; only its own passage would change." });

  // Passages: every written occurrence of a changed input or stated value (calculated nodes have no text).
  // Several values may share one quote ("Recettes : 2000 TND … Bénéfice : 500 TND"): rewrites are merged per passage.
  const merged = new Map<string, SimulationPassage>();
  for (const c of changes.filter((x) => x.role !== "calculated" && x.before !== x.after)) {
    const n = byId.get(c.nodeId)!;
    for (const s of n.sources) {
      const key = `${s.blockId}\u0000${s.quote}`;
      const current = merged.get(key);
      const text = current?.proposed ?? s.quote;
      // Values are stored normalized (k€ → EUR): find the written number at the matching scale.
      const proposed = [1, 1000, 1e6].map((scale) => rewriteQuote(text, c.before, c.after, scale)).find((x) => x);
      if (proposed && proposed !== text) merged.set(key, { nodeId: current?.nodeId ?? c.nodeId, blockId: s.blockId, label: s.label, original: s.quote, proposed });
      else if (!current || proposed === null)
        issues.push({ code: "PASSAGE_NOT_REWRITTEN", message: `The value of "${c.label}" could not be located unambiguously in "${s.quote.slice(0, 80)}"; edit it manually.`, nodeId: c.nodeId });
    }
  }
  // A passage contained in a longer one of the same block is folded into it (one edit per passage).
  let passages = [...merged.values()].sort((a, b) => b.original.length - a.original.length);
  passages = passages.filter((inner, i) => {
    const outer = passages.find((o, j) => j < i && o.blockId === inner.blockId && o.original.includes(inner.original));
    if (!outer) return true;
    if (outer.proposed.includes(inner.original)) outer.proposed = outer.proposed.replace(inner.original, inner.proposed);
    return false;
  });
  return {
    input: { nodeId, label: start.label, before: start.value as number, after: value, unit: start.unit },
    changes,
    passages,
    affectedNodeIds: changes.map((c) => c.nodeId),
    issues,
  };
}
