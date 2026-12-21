// Property comparison (MASTER_PROMPT §16): up to five properties side by
// side, and an ownership cost comparison the user fills in. Pure functions;
// the database side is lib/app/property-compare.ts.
//
// Acquisition, maintenance and valuation are kept apart: the estimated
// market value is never added to anything, and a maintenance amount is only
// counted once (D26).

export const MAX_COMPARE = 5;
const FASTNUM = /^\d{7}$/u;

// `f` may be repeated (checkboxes) or comma separated (shared links).
// Order is kept, duplicates dropped; anything else is an error message.
export function parseCompareIds(
  raw: string | string[] | undefined,
): { ids: string[] } | { error: string } {
  const parts = (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .flatMap((s) => s.split(/[\s,;]+/u))
    .filter(Boolean);
  const ids: string[] = [];
  for (const p of parts) {
    if (!FASTNUM.test(p))
      return {
        error: `„${p.slice(0, 20)}“ er ekki fastanúmer (sjö tölustafir).`,
      };
    if (!ids.includes(p)) ids.push(p);
  }
  if (ids.length > MAX_COMPARE)
    return {
      error: `Hægt er að bera saman mest ${MAX_COMPARE} eignir í einu.`,
    };
  return { ids };
}

// --- Ownership cost inputs -------------------------------------------------

export type CostInput = {
  // Expected purchase offer (kr.).
  offer: number | null;
  // Renovation needed right after purchase (kr.).
  immediate: number | null;
  // Other maintenance within five and ten years from purchase (kr.), not
  // including the immediate renovation.
  five: number | null;
  ten: number | null;
  // The offer is already lowered because of the renovation: the renovation
  // is then shown but not added again.
  offerReflectsRenovation: boolean;
};
export type CostInputs = Record<string, CostInput>;

const MAX_KR = 50_000_000_000;
const kr = (v: unknown, label: string): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n =
    typeof v === "number"
      ? v
      : Number(String(v).replace(/[.\s]/gu, "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > MAX_KR)
    throw Error(`${label}: sláðu inn upphæð í krónum.`);
  return Math.round(n);
};

// Validates stored or submitted inputs; unknown properties and fields are
// dropped. Throws an Icelandic message on a bad amount.
export function parseCostInputs(raw: unknown, ids: string[]): CostInputs {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out: CostInputs = {};
  for (const id of ids) {
    const v = src[id];
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const input: CostInput = {
      offer: kr(o.offer, "Kauptilboð"),
      immediate: kr(o.immediate, "Endurbætur strax"),
      five: kr(o.five, "Viðhald næstu 5 ár"),
      ten: kr(o.ten, "Viðhald næstu 10 ár"),
      offerReflectsRenovation: o.offerReflectsRenovation === true,
    };
    if (input.five !== null && input.ten !== null && input.ten < input.five)
      throw Error(
        "Viðhald næstu 10 ára getur ekki verið lægra en næstu 5 ára (10 ár innihalda fyrstu 5).",
      );
    out[id] = input;
  }
  return out;
}

export type CostResult = {
  acquisition: number | null;
  renovationCounted: number;
  maintenanceTen: number | null;
  total: number | null; // acquisition + counted renovation + ten-year maintenance
  monthlyMaintenance: number | null; // (counted renovation + ten years) / 120
  missing: string[];
};

export function ownershipCost(i: CostInput): CostResult {
  const missing: string[] = [];
  if (i.offer === null) missing.push("kauptilboð");
  if (i.ten === null) missing.push("viðhald næstu 10 ár");
  const renovationCounted =
    i.offerReflectsRenovation || i.immediate === null ? 0 : i.immediate;
  const total =
    i.offer === null || i.ten === null
      ? null
      : i.offer + renovationCounted + i.ten;
  return {
    acquisition: i.offer,
    renovationCounted,
    maintenanceTen: i.ten,
    total,
    monthlyMaintenance:
      i.ten === null ? null : Math.round((renovationCounted + i.ten) / 120),
    missing,
  };
}

// Monthly maintenance saving of each property against the most expensive
// one with a known amount (0 for that one, null when unknown).
export function monthlySavings(results: (CostResult | null)[]) {
  const known = results
    .map((r) => r?.monthlyMaintenance ?? null)
    .filter((v): v is number => v !== null);
  if (known.length < 2) return results.map(() => null);
  const max = Math.max(...known);
  return results.map((r) =>
    r?.monthlyMaintenance == null ? null : max - r.monthlyMaintenance,
  );
}

// --- Highlighting meaningful differences -----------------------------------

export type Mark = "low" | "high" | null;

// Marks the lowest and highest value of a row when they differ meaningfully:
// by at least `share` of the lowest (amounts) or by `absolute` (years, days).
// Fewer than two known values, or ties at both ends, mark nothing.
export function marks(
  values: (number | null)[],
  opts: { share?: number; absolute?: number } = {},
): Mark[] {
  const known = values.filter((v): v is number => v !== null);
  const out: Mark[] = values.map(() => null);
  if (known.length < 2) return out;
  const lo = Math.min(...known),
    hi = Math.max(...known);
  const meaningful =
    opts.absolute !== undefined
      ? hi - lo >= opts.absolute
      : lo > 0
        ? (hi - lo) / lo >= (opts.share ?? 0.1)
        : hi > lo;
  if (!meaningful) return out;
  // A value shared by several properties is still the lowest/highest.
  values.forEach((v, i) => {
    if (v === lo) out[i] = "low";
    else if (v === hi) out[i] = "high";
  });
  return out;
}

// Annual rate between two prices `years` apart (nominal), or null.
export function annualRate(from: number, to: number, years: number) {
  if (!(from > 0) || !(to > 0) || !(years >= 0.5)) return null;
  return (Math.pow(to / from, 1 / years) - 1) * 100;
}
