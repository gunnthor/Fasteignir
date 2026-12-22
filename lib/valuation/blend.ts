// The estimate the site shows (D36): the comparable-sales estimate
// (lib/analytics.ts) and the trained trees combined by geometric mean, for
// the centre and both ends of the band. The trees are a random forest since
// D37 (lib/valuation/forest.ts; boosted trees, lib/valuation/gbm.ts, before).
// In the rolling-origin backtest (data/evaluation/ensemble.json) the
// combination had a median error of about 5,0 % against 5,8 % for the
// comparables alone, and its band held the sale price more often.
//
// Combined only when everything the backtest had is there: enough
// comparables, the house price index and a trained model that knows the
// postcode. Callers pass the index only where it applies (the API: at the
// default lookback, as for the time adjustment). Otherwise the
// comparable-sales estimate is returned unchanged, with blend: null.
import type { Estimate, Subject, TimeIndex } from "../analytics";
import type { Sale } from "../types";
import { forestValue, isForest } from "./forest";
import { gbmValue, type Point } from "./gbm";
import type { StoredModel, TreeModel } from "./model-store";

// ensemble-v1: with the boosted trees (D36); ensemble-v2: with the forest.
export const MODEL_ENSEMBLE = "ensemble-v2";
export const isEnsemble = (model: string) => model.startsWith("ensemble-");

// The trees' value in krónur, whichever kind the stored model is.
export function treesValue(
  m: TreeModel,
  subject: Parameters<typeof gbmValue>[1],
  point: Point,
  index: TimeIndex | undefined,
  date: string,
) {
  return isForest(m)
    ? forestValue(m, subject, point, index, date)
    : gbmValue(m, subject, point, index, date);
}

export type Blend = {
  model: typeof MODEL_ENSEMBLE;
  modelId: number;
  trainedOn: string;
  comparables: { central: number; low: number; high: number; ppm: number };
  trees: { central: number; low: number; high: number };
};
export type Blended = Estimate & { blend: Blend | null };

const geo = (a: number, b: number) => Math.sqrt(a * b);

export function blendEstimate(
  e: Estimate,
  subject: Subject,
  {
    model,
    timeIndex,
    point,
    asOf,
  }: {
    model: StoredModel | null;
    timeIndex: TimeIndex | undefined;
    point: Point;
    asOf: string;
  },
): Blended {
  if (!e.available || !model || !timeIndex) return { ...e, blend: null };
  const trees = treesValue(model.model, subject, point, timeIndex, asOf);
  if (!trees) return { ...e, blend: null };
  const central = geo(e.central, trees.central);
  const loo = e.diagnostics.leaveOneOut;
  return {
    ...e,
    central,
    low: geo(e.low, trees.low),
    high: geo(e.high, trees.high),
    ppm: central / subject.area,
    diagnostics: {
      ...e.diagnostics,
      // Leaving a comparable out moves only the comparables' part.
      leaveOneOut: loo && {
        min: geo(loo.min, trees.central),
        max: geo(loo.max, trees.central),
      },
    },
    blend: {
      model: MODEL_ENSEMBLE,
      modelId: model.id,
      trainedOn: model.trainedOn,
      comparables: {
        central: e.central,
        low: e.low,
        high: e.high,
        ppm: e.ppm,
      },
      trees,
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
