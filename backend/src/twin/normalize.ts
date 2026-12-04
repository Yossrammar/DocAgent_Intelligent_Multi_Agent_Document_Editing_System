// Local, deterministic normalization of Phase 3 facts: types, values, units, dates, keys.
import { norm } from "../agents/context.js";
import { CURRENCIES, isoDate, numberCandidates, unitOf } from "../agents/deterministic.js";
import type { Fact } from "../agents/types.js";
import type { NodeType } from "./types.js";

/** Accent-, case- and punctuation-insensitive key. */
export function textKey(s: string) {
  return norm(s)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();
}
const DETERMINERS = new Set(["le", "la", "les", "l", "un", "une", "des", "du", "de", "d", "the", "a", "an", "of"]);
const LEGAL_SUFFIX = new Set(["sa", "sarl", "sas", "inc", "ltd", "llc", "gmbh", "plc", "co", "corp"]);
/** Entity resolution key: determiners, legal suffixes and plural endings removed. */
export function entityKey(name: string) {
  const tokens = textKey(name)
    .split(" ")
    .filter((t) => t && !DETERMINERS.has(t));
  while (tokens.length > 1 && LEGAL_SUFFIX.has(tokens.at(-1)!)) tokens.pop();
  return tokens.map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t)).join(" ");
}
/** Initials of the significant words, for acronym equivalence (never merged automatically). */
export const initials = (name: string) =>
  textKey(name)
    .split(" ")
    .filter((t) => t && !DETERMINERS.has(t))
    .map((t) => t[0])
    .join("");

const SCALE: Record<string, [string, number]> = { kEUR: ["EUR", 1e3], MEUR: ["EUR", 1e6] };
const MEASURES = new Set(["%", "kg", "g", "mg", "t", "km", "m", "cm", "mm", "m2", "m²", "km2", "ha", "l", "ml", "h", "min", "s", "kwh", "mwh", "kw", "mw", "w", "jour", "jours", "day", "days", "semaine", "semaines", "week", "weeks", "mois", "month", "months", "an", "ans", "year", "years", "heure", "heures", "hour", "hours"]);
const isCurrency = (u: string) => CURRENCIES.has(u) || /^[A-Z]{3}$/.test(u);
/**
 * Normalizes a value and unit: aliases (€ → EUR, DT → TND), scaled units (k€ → EUR × 1000).
 * Only currencies, % and measurement units are units; count nouns ("personnes", "participants") are not,
 * so a model adding or omitting them never changes a fact's identity.
 */
export function normalizeValue(value: number, unit?: string): { value: number; unit?: string; financial: boolean } {
  let u = unitOf(unit);
  if (u && !isCurrency(u) && !SCALE[u] && !MEASURES.has(u.toLowerCase())) u = undefined;
  let v = value;
  if (u && SCALE[u]) {
    v = value * SCALE[u][1];
    u = SCALE[u][0];
  }
  return { value: Math.round(v * 1e6) / 1e6, ...(u ? { unit: u } : {}), financial: !!u && isCurrency(u) };
}
export function formatValue(value: number | string | undefined, unit?: string) {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  return `${Number.isInteger(value) ? value.toLocaleString("en-US") : value.toLocaleString("en-US", { maximumFractionDigits: 6 })}${unit ? (unit === "%" ? "%" : ` ${unit}`) : ""}`;
}

const PERSON = /^(m\.|mme|mlle|mr|mrs|ms|dr|pr|prof|me)\b/i;
const ORGANIZATION =
  /\b(sa|sarl|sas|inc|ltd|llc|gmbh|association|ministere|ministry|universite|university|conseil|council|mairie|municipalite|municipality|commune|company|societe|entreprise|agence|agency|bank|banque|commission|comite|committee|departement|department|direction|office|equipe|team|club|federation|ong|ngo|fondation|foundation|startup|institut|institute|ecole|school|hopital|hospital)\b/;
const LOCATION = /\b(rue|avenue|boulevard|street|road|ville|city|region|pays|country|province|gouvernorat|quartier|district|salle|hall|campus|tunis|tunisie|tunisia|sfax|sousse|paris|france|lyon|marseille|bruxelles|geneve|london|new york)\b/;
const EVENT =
  /\b(conference|salon|festival|reunion|meeting|seminaire|seminar|atelier|workshop|evenement|event|travaux|works|lancement|launch|inauguration|forum|hackathon|competition|concours|ceremonie|ceremony|formation|training|renovation|construction|election|assemblee|projet|project|nuit)\b/;
/** Entity kind: the Analysis agent's stated kind first, then conservative keyword rules, else unresolved concept. */
export function entityKind(fact: Pick<Fact, "kind" | "subject" | "text">): { type: NodeType; resolved: boolean } {
  const k = fact.kind;
  if (k === "person" || k === "organization" || k === "location" || k === "event" || k === "concept") return { type: k, resolved: true };
  const name = fact.subject || fact.text;
  if (PERSON.test(name.trim())) return { type: "person", resolved: true };
  const key = textKey(name);
  if (ORGANIZATION.test(key)) return { type: "organization", resolved: true };
  if (LOCATION.test(key)) return { type: "location", resolved: true };
  if (EVENT.test(key)) return { type: "event", resolved: true };
  return { type: "concept", resolved: false };
}

const GENERIC_LABELS = new Set(["total", "montant", "amount", "sous total", "subtotal", "prix", "price", "cout", "cost", "valeur", "value", "somme", "sum", "chiffre", "nombre", "number"]);
const STOP = new Set(["par", "per", "de", "du", "des", "pour", "the", "of", "in", "a", "au", "aux", "en", "et", "and", "le", "la", "les", "l", "d", "on", "for", "soit", "sur", "environ", "about"]);
const UNIT_WORD = /^\s*(?:[%€$£]|[A-Z]{2,4}\b|dt\b|tnd\b|eur\b|euros?\b|dinars?\b|usd\b|dollars?\b|k€|m€)?\s*/i;
/**
 * The label the document itself writes next to a value ("Participants : 100", "accueilli 120 participants").
 * Deterministic, verbatim and independent of how a model worded the fact, so identities are stable across runs.
 */
export function documentLabel(text: string, quote: string, value: number): string | undefined {
  const numbers = [...text.matchAll(/\d(?:[\d   .,]*\d)?/g)].filter((m) => numberCandidates(m[0].trim()).some((v) => Math.abs(v - value) < 1e-9));
  if (!numbers.length) return undefined;
  const at = text.toLowerCase().indexOf(quote.toLowerCase().slice(0, 40));
  const m = numbers.find((x) => at < 0 || (x.index! >= at && x.index! <= at + quote.length)) ?? numbers[0];
  // The clause right before the value: stops at sentence ends, commas, brackets and other numbers.
  const before = text.slice(0, m.index).split(/[.;!?\n]\s|[(\[,]|\d/).pop() ?? "";
  const words = (s: string) => s.match(/[\p{L}][\p{L}'’-]*/gu) ?? [];
  const colon = /([\p{L}][\p{L}'’ -]{1,60}?)\s*[:=]\s*$/u.exec(before);
  if (colon) return words(colon[1]).slice(-4).join(" ");
  const afterColon = /[:=]([^:=]*)$/.exec(before);
  if (afterColon && words(afterColon[1]).length) return words(afterColon[1]).filter((w) => !STOP.has(textKey(w))).slice(-3).join(" ") || undefined;
  const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 60).replace(UNIT_WORD, "");
  const next = words(after).find((w) => !STOP.has(textKey(w)));
  if (next && next.length >= 3 && words(after)[0] === next) return next;
  const prev = words(before).filter((w) => !STOP.has(textKey(w)));
  return prev.length ? prev.slice(-2).join(" ") : undefined;
}
/** Identity for a value: the document's own label; generic labels ("Total") are qualified by the fact's subject. */
export function valueKey(docLabel: string | undefined, subject: string | undefined, text: string) {
  const base = docLabel ? entityKey(docLabel) : "";
  if (base && !GENERIC_LABELS.has(textKey(docLabel!))) return base;
  return [base, entityKey(subject || text)].filter(Boolean).join(" ");
}

export interface NormalizedFact {
  fact: Fact;
  type: NodeType;
  label: string;
  value?: number | string;
  unit?: string;
  /** Identity key without the value; equal keys with different values are conflicting statements. */
  identity: string;
  resolved: boolean;
}
/** Maps one verified Phase 3 fact to a typed, normalized node description (blockText: its source block). */
export function normalizeFact(fact: Fact, blockText?: string): NormalizedFact {
  const label = (fact.subject || fact.text).trim();
  const base = textKey(fact.subject || fact.text) || textKey(fact.text);
  // An "entity" carrying a value verified in its quote is a quantity, not a name.
  if (fact.type === "entity" && typeof fact.value === "number" && Number.isFinite(fact.value)) return normalizeFact({ ...fact, type: "quantity" }, blockText);
  if (fact.type === "entity") {
    const { type, resolved } = entityKind(fact);
    return { fact, type, label, identity: `entity:${entityKey(label)}`, resolved };
  }
  if (fact.type === "date") {
    const date = isoDate(fact.date);
    return date
      ? { fact, type: "date", label, value: date, identity: `date:${base}`, resolved: true }
      : { fact, type: "fact", label: fact.text, identity: `fact:${textKey(fact.text)}`, resolved: true };
  }
  if ((fact.type === "money" || fact.type === "quantity" || fact.type === "percentage") && typeof fact.value === "number" && Number.isFinite(fact.value)) {
    const n = normalizeValue(fact.value, fact.type === "percentage" ? (fact.unit ?? "%") : fact.unit);
    const type: NodeType = fact.type === "money" || n.financial ? "financial_value" : "quantity";
    const docLabel = blockText ? documentLabel(blockText, fact.evidence[0]?.quote ?? "", fact.value) : undefined;
    return { fact, type, label: docLabel ?? label, value: n.value, unit: n.unit, identity: `num:${valueKey(docLabel, fact.subject, fact.text)}|${n.unit ?? ""}`, resolved: true };
  }
  if (fact.type === "claim") return { fact, type: "claim", label: fact.text, identity: `claim:${textKey(fact.text)}`, resolved: true };
  return { fact, type: "fact", label: fact.text, identity: `fact:${textKey(fact.text)}`, resolved: true };
}

/** Capitalized names in a verified quote that keyword rules classify (organization, event, location, person). */
export function namedEntities(quote: string) {
  const out: { name: string; type: NodeType }[] = [];
  const re = /(?:^|[^\p{L}])((?:[\p{Lu}][\p{L}'’-]+)(?:\s+(?:(?:de|du|des|la|le|of|the)\s+)?[\p{Lu}][\p{L}'’-]+)*)/gu;
  for (const m of quote.matchAll(re)) {
    const name = m[1].replace(/^(?:(?:Le|La|Les|The|Un|Une|A|An)\s+|[LD]['’])/u, "").trim();
    if (name.length < 3) continue;
    const kind = entityKind({ text: name });
    if (kind.resolved && kind.type !== "concept" && !out.some((o) => o.name === name)) out.push({ name, type: kind.type });
  }
  return out;
}
