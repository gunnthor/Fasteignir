// The estimate the site shows (D36, D42): the comparable-sales estimate
// (lib/analytics.ts) and the trained trees combined by a weighted geometric
// mean, for the centre and both ends of the band. The trees are a random
// forest since D37 (lib/valuation/forest.ts; boosted trees, gbm.ts, before)
// and, since D42, the forest that also reads the unit's fasteignamat when it
// is known. In the rolling-origin backtest (data/evaluation/ensemble.json)
// that forest is far more accurate than the comparables, so it carries most
// of the weight; the comparables keep a share so that the estimate still
// rests on real nearby sales and a user's exclusions still move it.
//
// Combined only when everything the backtest had is there: enough
// comparables, the house price index and a trained model that knows the
// postcode. Callers pass the index only where it applies (the API: at the
// default lookback, as for the time adjustment). Otherwise the
// comparable-sales estimate is returned unchanged, with blend: null.
import type { Estimate, Subject, TimeIndex } from "../analytics";
import type { Sale } from "../types";
import { forestValue, isForest, type ForestSubject } from "./forest";
import { gbmValue, type Point } from "./gbm";
import type { StoredModel, TreeModel } from "./model-store";

// ensemble-v1: 50/50 with the boosted trees (D36); ensemble-v2: 50/50 with
// the forest (D37); ensemble-v3: weighted, with the assessed forest (D42).
export const MODEL_ENSEMBLE = "ensemble-v3";
export const isEnsemble = (model: string) => model.startsWith("ensemble-");
// The comparables' share of the combination (D42; 0,5 in D36–D38). In the
// backtest: 0 → 4,40 %, 0,1 → 4,43 %, 0,25 → 4,50 %, 0,5 → 4,69 % median
// error; the band holds the price more often as the share grows (80,3 % →
// 81,8 %). A tenth keeps real sales and a user's exclusions in the estimate
// at almost no cost.
export const COMPARABLES_WEIGHT = 0.1;

// The trees' value in krónur, whichever kind the stored model is.
export function treesValue(
  m: TreeModel,
  subject: ForestSubject,
  point: Point,
  index: TimeIndex | undefined,
  date: string,
): { central: number; low: number; high: number; assessed: boolean } | null {
  if (isForest(m)) return forestValue(m, subject, point, index, date);
  const v = gbmValue(m, subject, point, index, date);
  return v && { ...v, assessed: false };
}

export type Blend = {
  model: typeof MODEL_ENSEMBLE;
  modelId: number;
  trainedOn: string;
  // The comparables' share of the combination.
  weight: number;
  comparables: { central: number; low: number; high: number; ppm: number };
  trees: { central: number; low: number; high: number };
  // The trees read the unit's fasteignamat (D42).
  assessed: boolean;
};
export type Blended = Estimate & { blend: Blend | null };

// Weighted geometric mean: comparables `a` with weight w, trees `b`.
export const combine = (a: number, b: number, w = COMPARABLES_WEIGHT) =>
  Math.exp(w * Math.log(a) + (1 - w) * Math.log(b));

export function blendEstimate(
  e: Estimate,
  subject: Subject &
    Pick<ForestSubject, "assessment" | "previousAssessment" | "floor">,
  {
    model,
    timeIndex,
    point,
    asOf,
    weight = COMPARABLES_WEIGHT,
  }: {
    model: StoredModel | null;
    timeIndex: TimeIndex | undefined;
    point: Point;
    asOf: string;
    weight?: number;
  },
): Blended {
  if (!e.available || !model || !timeIndex) return { ...e, blend: null };
  const trees = treesValue(model.model, subject, point, timeIndex, asOf);
  if (!trees) return { ...e, blend: null };
  const central = combine(e.central, trees.central, weight);
  const loo = e.diagnostics.leaveOneOut;
  return {
    ...e,
    central,
    low: combine(e.low, trees.low, weight),
    high: combine(e.high, trees.high, weight),
    ppm: central / subject.area,
    diagnostics: {
      ...e.diagnostics,
      // Leaving a comparable out moves only the comparables' part.
      leaveOneOut: loo && {
        min: combine(loo.min, trees.central, weight),
        max: combine(loo.max, trees.central, weight),
      },
    },
    blend: {
      model: MODEL_ENSEMBLE,
      modelId: model.id,
      trainedOn: model.trainedOn,
      weight,
      comparables: {
        central: e.central,
        low: e.low,
        high: e.high,
        ppm: e.ppm,
      },
      trees: { central: trees.central, low: trees.low, high: trees.high },
      assessed: trees.assessed,
    },
  };
}

// The staðfang point of a property from the sales file (its own sales carry
// it), or null: the model then uses the postcode's centre.
export function pointFor(rows: Sale[], propertyId?: string | null): Point {
  if (!propertyId) return null;
  for (const s of rows)
    if (s.propertyId === propertyId && s.coordinates)
      return { lon: s.coordinates[0], lat: s.coordinates[1] };
  return null;
}
