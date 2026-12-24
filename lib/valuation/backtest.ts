// The three estimates the site shows side by side (D38): the comparable
// sales (lib/analytics.ts, with the Hagstofa index and, since D42, the
// fasteignamat adjustment), the random forest alone (forest.ts, the assessed
// forest when the sale's fasteignamat is known, D42) and their weighted
// combination (blend.ts, estimate.ts), the one in use. Each is
// tested the way scripts/evaluate-ensemble.ts tests them: for a quarter, the
// models see only sales registered before it started and value every sale in
// it. The worker job valuation_backtest (backtest-job.ts) runs this on the
// database's Kaupskrá every week, so the comparison goes on as quarters
// complete: the owner switches to the forest alone if it stays better.
import { shiftMonths, type TimeIndex } from "../analytics";
import type { Sale } from "../types";
import { accuracy, type Accuracy, type Outcome } from "../valuation-accuracy";
import {
  floorFromUnitCode,
  saleAssessment,
  type Assessment,
} from "./assessment";
import { valueUnit } from "./estimate";
import {
  FOREST_PARAMS,
  forestValue,
  trainForest,
  type ForestParams,
} from "./forest";
import type { Point } from "./gbm";

// In the order the site lists them: the one in use first.
export const BACKTEST_METHODS = ["ensemble", "comparables", "forest"] as const;
export type BacktestMethod = (typeof BACKTEST_METHODS)[number];

export type BacktestSale = Sale & {
  point: Point;
  // Set by backtestRows (D42).
  assessment?: Assessment | null;
  floor?: number | null;
};

// Sales the backtest values and learns from, as the script: capital-area
// flats and houses with size, rooms and construction year. A sale flagged
// only for an extreme local kr./m² is still valued (dropping it would flatter
// every method) but never learned from.
export function backtestRows(sales: BacktestSale[]): BacktestSale[] {
  return sales
    .filter(
      (s) =>
        s.capital &&
        s.residential &&
        (s.type === "apartment" || s.type === "house") &&
        s.reasons.every((r) => r === "extreme_local_ppm") &&
        s.built &&
        s.rooms &&
        s.area > 0 &&
        s.price > 0,
    )
    .map((s) => ({
      ...s,
      usable: true,
      assessment: saleAssessment(s),
      floor: floorFromUnitCode(s.unitCode),
    }));
}

// The first days of the last `count` complete quarters before the quarter of
// the newest contract (that quarter is still filling up).
export function backtestQuarters(latestSale: string, count: number) {
  const month = Number(latestSale.slice(5, 7));
  const end = `${latestSale.slice(0, 4)}-${String(month - ((month - 1) % 3)).padStart(2, "0")}-01`;
  const quarters: string[] = [];
  for (let i = count; i >= 1; i--) quarters.push(shiftMonths(end, -3 * i));
  return quarters;
}

// A seed per quarter, so a quarter's forest is the same whichever run
// computes it.
export const quarterSeed = (start: string) =>
  Number(start.slice(0, 4)) * 4 +
  Math.floor((Number(start.slice(5, 7)) - 1) / 3);

export type QuarterResult = {
  quarter: string;
  // Sales in the quarter, and those all three methods valued: the metrics
  // are over the latter only, so they compare.
  tested: number;
  paired: number;
  training: number;
  forest: { nodes: number; validationMdape: number | null };
  methods: Record<BacktestMethod, Accuracy>;
  byType: Partial<
    Record<"apartment" | "house", Record<BacktestMethod, Accuracy>>
  >;
};

export function backtestQuarter(
  rows: BacktestSale[],
  index: { apartment?: TimeIndex; house?: TimeIndex },
  start: string,
  params: ForestParams = FOREST_PARAMS,
  seed = quarterSeed(start),
): QuarterResult {
  const stop = shiftMonths(start, 3);
  const known = rows.filter(
    (s) => s.registered && s.registered < start && !s.reasons.length,
  );
  const test = rows.filter((s) => s.date >= start && s.date < stop);
  const forest = trainForest(known, index, start, params, seed);
  const stored = { id: 0, trainedOn: start, model: forest.model };
  const paired: (Record<BacktestMethod, Outcome> & { type: string })[] = [];
  for (const s of test) {
    const type = s.type as "apartment" | "house";
    const timeIndex = index[type];
    const subject = {
      propertyId: s.propertyId,
      postcode: s.postcode,
      type,
      area: s.area,
      rooms: s.rooms!,
      built: s.built!,
      assessment: s.assessment,
      floor: s.floor,
    };
    const f = forestValue(forest.model, subject, s.point, timeIndex, s.date);
    const e = valueUnit(known, subject, s.date, {
      model: stored,
      timeIndex,
      point: s.point,
    });
    const c = e.blend
      ? { available: true as const, ...e.blend.comparables }
      : null;
    if (!c || !f || !e.available || !e.blend) continue;
    const actual = s.price;
    paired.push({
      type,
      comparables: { actual, central: c.central, low: c.low, high: c.high },
      forest: { actual, ...f },
      ensemble: { actual, central: e.central, low: e.low, high: e.high },
    });
  }
  const metrics = (group: typeof paired) =>
    Object.fromEntries(
      BACKTEST_METHODS.map((m) => [m, accuracy(group.map((p) => p[m]))]),
    ) as Record<BacktestMethod, Accuracy>;
  const byType: QuarterResult["byType"] = {};
  for (const type of ["apartment", "house"] as const) {
    const group = paired.filter((p) => p.type === type);
    if (group.length) byType[type] = metrics(group);
  }
  return {
    quarter: start,
    tested: test.length,
    paired: paired.length,
    training: forest.info.sales,
    forest: {
      nodes: forest.info.nodes,
      validationMdape: forest.info.validationMdape,
    },
    methods: metrics(paired),
    byType,
  };
}

// The method with the lowest median error in each quarter, and how often the
// forest alone beat the combination in use (the owner's switch question,
// D38).
export function backtestSummary(
  quarters: { quarter: string; mdape: Record<BacktestMethod, number | null> }[],
) {
  const scored = quarters.filter((q) =>
    BACKTEST_METHODS.every((m) => q.mdape[m] !== null),
  );
  const best = scored.map((q) => ({
    quarter: q.quarter,
    method: BACKTEST_METHODS.reduce((a, m) =>
      q.mdape[m]! < q.mdape[a]! ? m : a,
    ),
  }));
  return {
    quarters: scored.length,
    best,
    forestBeatsEnsemble: scored.filter(
      (q) => q.mdape.forest! < q.mdape.ensemble!,
    ).length,
    ensembleBeatsComparables: scored.filter(
      (q) => q.mdape.ensemble! < q.mdape.comparables!,
    ).length,
  };
}
