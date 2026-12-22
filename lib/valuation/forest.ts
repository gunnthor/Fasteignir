// Random forest of regression trees: the trained part of the valuation
// ensemble since D37. Plain TypeScript, no native libraries, deterministic.
//
// Same data as the boosted trees it replaced (lib/valuation/gbm.ts
// trainingFrame): the last five years of sales, log kr./m² deflated by the
// Hagstofa index, seven features (log area, rooms, construction year,
// house/flat, the staðfang's coordinates, the postcode's smoothed mean), the
// last 6 months held out for the band. Each tree grows on a bootstrap sample
// down to leaves of at least `minLeaf` sales, trying a random half of the
// features at each split (exact splits); the value is the mean of the trees.
// Deep trees can single out a building or a street from the coordinates,
// which the shallow boosted trees could not: in the rolling-origin backtest
// (scripts/evaluate-ml.ts, data/evaluation/ml-models.json) the forest had
// the lowest error of every learner tried, in every quarter.
//
// Trees are stored compactly (base64 Float32Array) and features are rounded
// to float32 before training and prediction, so stored thresholds compare
// exactly as they did in training.
import type { TimeIndex } from "../analytics";
import { quantile } from "../data";
import {
  featureVector,
  trainingFrame,
  valuationLevel,
  type Point,
  type PostcodeStats,
  type Subject,
  type TrainingSale,
} from "./gbm";

export const FOREST_PARAMS = {
  trees: 100,
  minLeaf: 5,
  // Share of the features tried at each split.
  maxFeatures: 0.5,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};
export type ForestParams = typeof FOREST_PARAMS;

export type ForestModel = {
  version: 2;
  kind: "forest";
  // Added to every tree's mean (the training mean; trees fit deviations).
  base: number;
  // One string per tree: base64 of a Float32Array, three numbers per node
  // in preorder: feature (−1 for a leaf), threshold (left when x ≤ it) or the
  // leaf's value, offset of the right child (the left child comes next).
  trees: string[];
  postcodes: Record<string, PostcodeStats>;
  overallMean: number;
  centre: [number, number];
  // Log residual percentiles on the validation period (10th, 90th).
  band: [number, number];
};

export const isForest = (m: { version: number }): m is ForestModel =>
  m.version === 2 && (m as ForestModel).kind === "forest";

// Deterministic pseudo-random numbers (mulberry32).
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One regression tree on the rows `sample` (with repeats: a bootstrap
// sample) of the float32 feature columns. Every feature's order is sorted
// once and partitioned stably at each split, so no node sorts again.
export function growTree(
  cols: Float32Array[],
  y: Float64Array,
  sample: Int32Array,
  minLeaf: number,
  tries: number,
  random: () => number,
): number[] {
  const F = cols.length;
  const n = sample.length;
  const order = cols.map((c) => {
    const o = new Int32Array(n);
    for (let i = 0; i < n; i++) o[i] = i;
    return o.sort((a, b) => c[sample[a]] - c[sample[b]]);
  });
  const goesLeft = new Uint8Array(n);
  const spill = new Int32Array(n);
  const feats = Array.from({ length: F }, (_, i) => i);
  const out: number[] = [];

  function build(lo: number, hi: number) {
    const at = out.length;
    const m = hi - lo;
    const o0 = order[0];
    let sum = 0;
    for (let i = lo; i < hi; i++) sum += y[sample[o0[i]]];
    if (m < 2 * minLeaf) {
      out.push(-1, sum / m, 0);
      return;
    }
    // A random order of the features; the first `tries` are searched, more
    // only if none of those can split (constant in this node).
    for (let i = F - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [feats[i], feats[j]] = [feats[j], feats[i]];
    }
    const total = (sum * sum) / m;
    let bestGain = 1e-12;
    let bestF = -1;
    let bestK = 0;
    let bestT = 0;
    for (let k = 0; k < F && (k < tries || bestF < 0); k++) {
      const f = feats[k];
      const o = order[f];
      const c = cols[f];
      let left = 0;
      for (let i = lo; i < hi - minLeaf; i++) {
        const r = sample[o[i]];
        left += y[r];
        const nl = i - lo + 1;
        if (nl < minLeaf) continue;
        const v = c[r];
        if (v === c[sample[o[i + 1]]]) continue;
        const right = sum - left;
        const gain = (left * left) / nl + (right * right) / (m - nl) - total;
        if (gain > bestGain) {
          bestGain = gain;
          bestF = f;
          bestK = nl;
          bestT = v;
        }
      }
    }
    if (bestF < 0) {
      out.push(-1, sum / m, 0);
      return;
    }
    const ob = order[bestF];
    for (let i = lo; i < hi; i++) goesLeft[ob[i]] = i < lo + bestK ? 1 : 0;
    for (let f = 0; f < F; f++) {
      const o = order[f];
      let a = lo;
      let b = 0;
      for (let i = lo; i < hi; i++) {
        const p = o[i];
        if (goesLeft[p]) o[a++] = p;
        else spill[b++] = p;
      }
      for (let i = 0; i < b; i++) o[a + i] = spill[i];
    }
    out.push(bestF, bestT, 0);
    build(lo, lo + bestK);
    out[at + 2] = out.length;
    build(lo + bestK, hi);
  }
  build(0, n);
  return out;
}

function treeValue(t: ArrayLike<number>, x: ArrayLike<number>) {
  let i = 0;
  while (t[i] >= 0) i = x[t[i]] <= t[i + 1] ? i + 3 : t[i + 2];
  return t[i + 1];
}

const toColumns = (X: number[][]) =>
  X[0].map((_, f) => Float32Array.from(X, (x) => x[f]));

// `count` trees on (X, y − base), each on its own bootstrap sample.
export function fitForest(
  X: number[][],
  y: number[],
  count: number,
  seed: number,
  params: Pick<ForestParams, "minLeaf" | "maxFeatures">,
) {
  const n = X.length;
  const base = y.reduce((a, b) => a + b, 0) / n;
  const cols = toColumns(X);
  const centred = Float64Array.from(y, (v) => v - base);
  const tries = Math.max(1, Math.floor(params.maxFeatures * cols.length));
  const random = rng(seed);
  const trees: Float32Array[] = [];
  for (let t = 0; t < count; t++) {
    const sample = new Int32Array(n);
    for (let i = 0; i < n; i++) sample[i] = Math.floor(random() * n);
    trees.push(
      Float32Array.from(
        growTree(cols, centred, sample, params.minLeaf, tries, random),
      ),
    );
  }
  return { base, trees };
}

export function forestLog(base: number, trees: Float32Array[], x: number[]) {
  const xs = Float32Array.from(x);
  let s = 0;
  for (const t of trees) s += treeValue(t, xs);
  return base + s / trees.length;
}

const encode = (t: Float32Array) =>
  Buffer.from(t.buffer, t.byteOffset, t.byteLength).toString("base64");
function decode(s: string) {
  const bytes = Buffer.from(s, "base64");
  const t = new Float32Array(bytes.length / 4);
  new Uint8Array(t.buffer).set(bytes);
  return t;
}

// Decoded trees per model object (the site keeps one model for an hour).
const decoded = new WeakMap<ForestModel, Float32Array[]>();
export function forestTrees(m: ForestModel) {
  let t = decoded.get(m);
  if (!t) {
    t = m.trees.map(decode);
    decoded.set(m, t);
  }
  return t;
}

// Value in krónur with its band; null without an index level, or for a
// postcode the model had no training sales in. As gbmValue.
export function forestValue(
  m: ForestModel,
  s: Subject,
  point: Point,
  index: TimeIndex | undefined,
  date: string,
) {
  if (!m.postcodes[s.postcode]) return null;
  const level = index ? valuationLevel(index, date) : null;
  if (!level) return null;
  const log = forestLog(m.base, forestTrees(m), featureVector(m, s, point));
  const central = Math.exp(log + Math.log(level)) * s.area;
  return {
    central,
    low: central * Math.exp(m.band[0]),
    high: central * Math.exp(m.band[1]),
  };
}

const sig = (v: number, digits: number) => Number(v.toPrecision(digits));

// A forest from the sales known on `asOf`: grown on the window up to the
// validation months for the band, then grown again on the whole window.
export function trainForest(
  sales: TrainingSale[],
  index: { apartment?: TimeIndex; house?: TimeIndex },
  asOf: string,
  params: ForestParams = FOREST_PARAMS,
  seed = 1,
) {
  const { start, cut, rows, fitRows, valRows, frame, x } = trainingFrame(
    sales,
    index,
    asOf,
    params,
  );
  const probe = fitForest(
    fitRows.map((r) => x(r.s)),
    fitRows.map((r) => r.y),
    params.trees,
    seed,
    params,
  );
  const residuals = valRows
    .map((r) => r.y - forestLog(probe.base, probe.trees, x(r.s)))
    .sort((a, b) => a - b);
  const full = fitForest(
    rows.map((r) => x(r.s)),
    rows.map((r) => r.y),
    params.trees,
    seed + 1,
    params,
  );
  const model: ForestModel = {
    version: 2,
    kind: "forest",
    base: full.base,
    trees: full.trees.map(encode),
    postcodes: frame.postcodes,
    overallMean: frame.overallMean,
    centre: frame.centre,
    band: [
      sig(quantile(residuals, 0.1)!, 6),
      sig(quantile(residuals, 0.9)!, 6),
    ],
  };
  const ape = residuals.map((r) => Math.abs(Math.exp(r) - 1) * 100);
  return {
    model,
    info: {
      sales: rows.length,
      validationSales: valRows.length,
      trees: params.trees,
      nodes: full.trees.reduce((a, t) => a + t.length / 3, 0),
      windowFrom: start,
      validationFrom: cut,
      validationMdape: quantile(ape, 0.5),
    },
  };
}
