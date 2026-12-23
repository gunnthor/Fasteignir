// A user's own inputs to the estimate of one of their properties (§8.4
// "ability to exclude individual comparables" and "ability to adjust
// assumptions", saved on Mínar eignir; D40, migration 0023): comparables to
// leave out, and scenario assumptions in krónur. Pure and client-safe: used
// by the Mínar eignir pages, /verdmat (through its URL) and the server.
import { parseNumber } from "./listing-search";

export const ASSUMPTIONS = [
  { key: "kitchen", label: "Endurnýjað eldhús" },
  { key: "bathroom", label: "Endurnýjað baðherbergi" },
  { key: "windows", label: "Nýir gluggar" },
  { key: "roof", label: "Nýtt þak" },
  { key: "condition", label: "Lélegt ástand innandyra" },
  { key: "maintenance", label: "Væntanlegt meiriháttar viðhald" },
] as const;
export type AssumptionKey = (typeof ASSUMPTIONS)[number]["key"];
export type Assumptions = Partial<Record<AssumptionKey, number>>;

export type ValuationInputs = {
  // Comparable keys as /verdmat uses them: the comparable's fastanúmer, or
  // the sale's id when it has none (lib/analytics.ts parseExclude).
  exclude: string[];
  // Krónur, positive raises the value; never a suggested amount.
  assumptions: Assumptions;
};

// "−2,5", "-2.5" and "2,5" millions; empty is no assumption.
export function parseMillions(raw: string): number | null | "invalid" {
  const s = raw.trim().replace(/^[−–]/u, "-");
  if (!s) return null;
  const negative = s.startsWith("-");
  const n = parseNumber(negative ? s.slice(1) : s);
  if (n === null || n > 1000) return "invalid";
  return Math.round((negative ? -n : n) * 1e6);
}

export const MAX_EXCLUDED_SAVED = 50;
const KEY = /^[\w-]{1,24}$/u;
const LIMIT = 1_000_000_000; // ±1 000 m.kr.

export const emptyInputs = (): ValuationInputs => ({
  exclude: [],
  assumptions: {},
});

// Normalizes stored or submitted inputs; throws an Icelandic message.
export function validInputs(raw: unknown): ValuationInputs {
  const r = (raw ?? {}) as { exclude?: unknown; assumptions?: unknown };
  const exclude = Array.isArray(r.exclude) ? r.exclude.map(String) : [];
  if (exclude.length > MAX_EXCLUDED_SAVED)
    throw Error(`Í mesta lagi ${MAX_EXCLUDED_SAVED} útilokaðar sölur.`);
  if (!exclude.every((k) => KEY.test(k)))
    throw Error("Ógildur listi yfir útilokaðar sölur.");
  const assumptions: Assumptions = {};
  const a = (r.assumptions ?? {}) as Record<string, unknown>;
  for (const { key } of ASSUMPTIONS) {
    const v = a[key];
    if (v === undefined || v === null || v === 0) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || Math.abs(v) > LIMIT)
      throw Error("Forsenda verður að vera upphæð í krónum.");
    assumptions[key] = v;
  }
  return { exclude: [...new Set(exclude)], assumptions };
}

export const assumptionTotal = (a: Assumptions) =>
  Object.values(a).reduce<number>((s, v) => s + (v ?? 0), 0);

export const hasInputs = (i: ValuationInputs) =>
  i.exclude.length > 0 || Object.keys(i.assumptions).length > 0;

// URL form for /verdmat: "kitchen:2.5,roof:-1" in millions.
export function assumptionsParam(a: Assumptions) {
  return ASSUMPTIONS.filter(({ key }) => a[key])
    .map(({ key }) => `${key}:${(a[key]! / 1e6).toString()}`)
    .join(",");
}

// Back to the values the /verdmat form shows ("2,5", "−1"), dropping
// anything malformed.
export function parseAssumptionsParam(raw: string | null) {
  const out: Partial<Record<AssumptionKey, string>> = {};
  if (!raw) return out;
  for (const part of raw.split(",").slice(0, ASSUMPTIONS.length)) {
    const [key, value] = part.split(":");
    const n = Number(value);
    if (
      ASSUMPTIONS.some((x) => x.key === key) &&
      Number.isFinite(n) &&
      Math.abs(n) <= LIMIT / 1e6 &&
      n !== 0
    )
      out[key as AssumptionKey] = String(n)
        .replace(".", ",")
        .replace(/^-/u, "−");
  }
  return out;
}
