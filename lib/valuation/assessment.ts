// Fasteignamat (the official assessment, HMS) as a valuation input (D42).
// Pure; used by the forest (forest.ts), the comparables' adjustment
// (lib/analytics.ts) and the jobs that know a unit's current assessment.
//
// HMS assesses every unit once a year from a hedonic model of its own with
// far more detail than the sales file gives us (exact location in the
// building, quality, garage and storage area). An assessment for year Y is
// published in June of Y−1, reflects prices in February of Y−1 and takes
// effect on 31 December of Y−1. Kaupskrá's FASTEIGNAMAT is the assessment in
// effect when the contract was registered (checked on the data: contracts of
// late December registered in January carry the new year's value).
//
// Different years are on different price levels, so a value is used through
// its level: x = log(fasteignamat / m²) − L[type][year], where L is the
// median of log(fasteignamat / m²) − y over the training sales of that year
// and y the sale's log kr./m² deflated by the Hagstofa index (gbm.ts). x is
// then on y's scale: what the assessment says the unit's deflated kr./m² is.
// A year with too few training sales (the first weeks after 31 December) is
// placed from the nearest year that has them, moved by the index between the
// two years' reference months (February of the year before).
import { shiftMonths, type TimeIndex } from "../analytics";
import { median } from "../data";
import { indexAt } from "./gbm";

export type Assessment = { value: number; year: number };

// An unsold unit's fasteignamat in a building of the last five years is
// often still a building stage's (D43), so it is not an input for units
// known only from an advertisement or from the Reykjavík register (D44).
export const NEW_BUILDING_YEARS = 5;
export type AssessmentLevels = {
  apartment: Record<string, number>;
  house: Record<string, number>;
};
type Kind = keyof AssessmentLevels;

// The assessment year in effect on a date: a new one from 31 December.
export function assessmentYear(date: string) {
  const year = Number(date.slice(0, 4));
  return date.slice(5, 10) >= "12-31" ? year + 1 : year;
}

// The assessment a sale carries: the value in effect at registration (the
// contract date when the registration date is missing).
export function saleAssessment(s: {
  valuation: number | null;
  registered: string | null;
  date: string;
}): Assessment | null {
  if (!s.valuation || s.valuation <= 0) return null;
  return {
    value: s.valuation,
    year: assessmentYear((s.registered ?? s.date).slice(0, 10)),
  };
}

// Least training sales of a type and year for its own level.
export const LEVEL_MIN_SALES = 150;

// Levels from training rows (y: deflated log kr./m²).
export function assessmentLevels(
  rows: {
    type: string;
    area: number;
    assessment: Assessment | null | undefined;
    y: number;
  }[],
  minSales = LEVEL_MIN_SALES,
): AssessmentLevels {
  const acc = new Map<string, number[]>();
  for (const r of rows) {
    if (!r.assessment || !(r.area > 0)) continue;
    if (r.type !== "apartment" && r.type !== "house") continue;
    const key = `${r.type}|${r.assessment.year}`;
    const list = acc.get(key) ?? [];
    list.push(Math.log(r.assessment.value / r.area) - r.y);
    acc.set(key, list);
  }
  const levels: AssessmentLevels = { apartment: {}, house: {} };
  for (const [key, list] of acc) {
    if (list.length < minSales) continue;
    const [type, year] = key.split("|") as [Kind, string];
    levels[type][year] = Number(median(list)!.toPrecision(8));
  }
  return levels;
}

// log index of the reference month of a year's assessment (February of the
// year before), or null if the index does not reach it.
function referenceLog(index: TimeIndex, year: number) {
  const v = indexAt(index, `${year - 1}-02`);
  // indexAt looks back up to a year; a reference must be that month or near.
  return v ? Math.log(v) : null;
}

export function assessmentLevel(
  levels: AssessmentLevels,
  index: TimeIndex | undefined,
  type: "apartment" | "house",
  year: number,
): number | null {
  const own = levels[type]?.[String(year)];
  if (own !== undefined) return own;
  if (!index) return null;
  const known = Object.keys(levels[type] ?? {})
    .map(Number)
    .sort((a, b) => Math.abs(a - year) - Math.abs(b - year) || b - a);
  for (const near of known) {
    const a = referenceLog(index, year),
      b = referenceLog(index, near);
    if (a !== null && b !== null) return levels[type][String(near)] + a - b;
  }
  return null;
}

// The assessment to use: the current one, unless its year has no level of
// its own yet (the first weeks after 31 December) and the previous year's
// value, which has, is known (the register's value before the change).
export function placedAssessment(
  levels: AssessmentLevels,
  s: {
    type: "apartment" | "house";
    assessment?: Assessment | null;
    previousAssessment?: Assessment | null;
  },
): Assessment | null {
  const own = levels[s.type] ?? {};
  if (s.assessment && own[String(s.assessment.year)] !== undefined)
    return s.assessment;
  if (
    s.previousAssessment &&
    own[String(s.previousAssessment.year)] !== undefined
  )
    return s.previousAssessment;
  return s.assessment ?? s.previousAssessment ?? null;
}

// x for a unit (see the top of the file), or null when it cannot be placed.
export function assessmentFeature(
  levels: AssessmentLevels,
  index: TimeIndex | undefined,
  s: {
    type: "apartment" | "house";
    area: number;
    assessment?: Assessment | null;
    previousAssessment?: Assessment | null;
  },
): number | null {
  const a = placedAssessment(levels, s);
  if (!a || !(a.value > 0) || !(s.area > 0)) return null;
  const level = assessmentLevel(levels, index, s.type, a.year);
  return level === null ? null : Math.log(a.value / s.area) - level;
}

// The floor from Kaupskrá's FEPILOG (lib/units.ts: matshluti, then the
// rýmisnúmer whose first two digits are the floor), or null.
export function floorFromUnitCode(code: string | null | undefined) {
  const m = /^\d{2}(\d{2})\d{2}$/u.exec((code ?? "").trim());
  return m ? Number(m[1]) : null;
}

// The floor from an advertisement's unit designation written as a
// rýmisnúmer ("705", "0201", "1203": floor, then two digits of position),
// or null for anything else ("A", "12", "íbúð 3").
export function floorFromDesignation(designation: string | null | undefined) {
  const m = /^(\d{1,2})(\d{2})$/u.exec((designation ?? "").trim());
  return m ? Number(m[1]) : null;
}

// Which assessment year the register's current value (FASTEIGNAMAT_GILDANDI)
// belongs to. The register changes on 31 December, but the file may lag, so
// this is read from the data: recent sales whose value at registration equals
// their unit's current value carry the current value's year. Falls back to
// the year in effect on `today`.
export function currentAssessmentYear(
  pairs: { registered: string; atSale: number; current: number }[],
  today: string,
) {
  const counts = new Map<number, number>();
  const since = shiftMonths(today.slice(0, 10), -13);
  for (const p of pairs) {
    if (p.registered.slice(0, 10) < since || p.atSale !== p.current) continue;
    const y = assessmentYear(p.registered.slice(0, 10));
    counts.set(y, (counts.get(y) ?? 0) + 1);
  }
  let best: number | null = null;
  for (const [y, n] of counts)
    if (
      best === null ||
      n > counts.get(best)! ||
      (n === counts.get(best) && y > best)
    )
      best = y;
  return best ?? assessmentYear(today.slice(0, 10));
}

// The comparables' adjustment (D42): a comparable's kr./m² is multiplied by
// exp(β · (x_subject − x_comparable)), so a flat the assessment rates 10 %
// above a comparable is valued about β · 10 % above it. β below 1 because
// both assessments are noisy; chosen in the backtest
// (scripts/evaluate-ensemble.ts). Null when the subject's assessment cannot
// be placed; a comparable without one keeps its price (factor 1).
export const COMPARABLE_ASSESSMENT_WEIGHT = 0.75;
export function assessmentAdjuster(
  levels: AssessmentLevels,
  index: TimeIndex | undefined,
  subject: {
    type: "apartment" | "house";
    area: number;
    assessment?: Assessment | null;
    previousAssessment?: Assessment | null;
  },
  beta = COMPARABLE_ASSESSMENT_WEIGHT,
) {
  const own = assessmentFeature(levels, index, subject);
  if (own === null) return null;
  return (s: {
    type: string;
    area: number;
    valuation: number | null;
    registered: string | null;
    date: string;
  }) => {
    if (s.type !== subject.type) return 1;
    const x = assessmentFeature(levels, index, {
      type: subject.type,
      area: s.area,
      assessment: saleAssessment(s),
    });
    return x === null ? 1 : Math.exp(beta * (own - x));
  };
}
