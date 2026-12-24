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
//
// Since D42 a model also holds a second forest for units whose fasteignamat
// is known (`assessed`): it learns how far a sale's deflated log kr./m² lies
// from what the assessment says (assessment.ts), from the same seven
// features plus that assessment value and the floor, and a value is the
// assessment's level plus the predicted gap. HMS's assessment carries what
// the sales file lacks (the flat's place in the building, quality, garage
// and storage), so this forest is markedly more accurate
// (scripts/evaluate-ensemble.ts). Units without an assessment get the
// first forest, as before.
import type { TimeIndex } from "../analytics";
import { quantile } from "../data";
import {
  assessmentFeature,
  assessmentLevels,
  type Assessment,
  type AssessmentLevels,
} from "./assessment";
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

// The assessed forest: a share of the training rows have their floor hidden
// (−1), so units whose floor is unknown get the average behaviour instead of
// whatever the few sales without a floor code did.
export const HIDDEN_FLOOR_SHARE = 0.1;
export const UNKNOWN_FLOOR = -1;

// A unit to value: the gbm subject plus, when known, its assessment (and the
// register's previous one, used while the current year has no level;
// assessment.ts placedAssessment) and floor.
export type ForestSubject = Subject & {
  assessment?: Assessment | null;
  previousAssessment?: Assessment | null;
  floor?: number | null;
};
// A training sale with the same extras (the assessment at registration).
export type ForestSale = TrainingSale & {
  assessment?: Assessment | null;
  floor?: number | null;
};

// Per-type bands (D42): houses' errors are wider than flats', so one band
// for both held the price of 82 % of flats but only 68–70 % of houses in the
// backtest. A type with too few validation sales uses the shared band.
export type TypeBands = {
  apartment?: [number, number];
  house?: [number, number];
};
export const BAND_MIN_SALES = 100;

export type AssessedForest = {
  base: number;
  trees: string[];
  // Log residual percentiles on the validation period (10th, 90th).
  band: [number, number];
  bands?: TypeBands;
  levels: AssessmentLevels;
};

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
  bands?: TypeBands;
  // forest-v2 (D42): the forest for units with a known assessment.
  assessed?: AssessedForest;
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

// Decoded trees per tree list (the site keeps one model for an hour).
const decoded = new WeakMap<string[], Float32Array[]>();
export function forestTrees(m: { trees: string[] }) {
  let t = decoded.get(m.trees);
  if (!t) {
    t = m.trees.map(decode);
    decoded.set(m.trees, t);
  }
  return t;
}

// The assessed forest's features: the first forest's seven, the assessment
// value x (assessment.ts) and the floor (UNKNOWN_FLOOR when not known).
const assessedVector = (base: number[], x: number, floor?: number | null) => [
  ...base,
  x,
  floor ?? UNKNOWN_FLOOR,
];

// Value in krónur with its band; null without an index level, or for a
// postcode the model had no training sales in. As gbmValue. With the unit's
// assessment and a model that has the assessed forest, that forest values
// it (`assessed: true`).
export function forestValue(
  m: ForestModel,
  s: ForestSubject,
  point: Point,
  index: TimeIndex | undefined,
  date: string,
) {
  if (!m.postcodes[s.postcode]) return null;
  const level = index ? valuationLevel(index, date) : null;
  if (!level) return null;
  const base = featureVector(m, s, point);
  const x = m.assessed ? assessmentFeature(m.assessed.levels, index, s) : null;
  if (m.assessed && x !== null) {
    const a = m.assessed;
    const log =
      x + forestLog(a.base, forestTrees(a), assessedVector(base, x, s.floor));
    const central = Math.exp(log + Math.log(level)) * s.area;
    const band = a.bands?.[s.type] ?? a.band;
    return {
      central,
      low: central * Math.exp(band[0]),
      high: central * Math.exp(band[1]),
      assessed: true,
    };
  }
  const log = forestLog(m.base, forestTrees(m), base);
  const central = Math.exp(log + Math.log(level)) * s.area;
  const band = m.bands?.[s.type] ?? m.band;
  return {
    central,
    low: central * Math.exp(band[0]),
    high: central * Math.exp(band[1]),
    assessed: false,
  };
}

const sig = (v: number, digits: number) => Number(v.toPrecision(digits));
const band = (residuals: number[]): [number, number] => [
  sig(quantile(residuals, 0.1)!, 6),
  sig(quantile(residuals, 0.9)!, 6),
];
function bandsOf(
  residuals: { type: string; r: number }[],
): TypeBands | undefined {
  const out: TypeBands = {};
  for (const type of ["apartment", "house"] as const) {
    const list = residuals
      .filter((x) => x.type === type)
      .map((x) => x.r)
      .sort((a, b) => a - b);
    if (list.length >= BAND_MIN_SALES) out[type] = band(list);
  }
  return Object.keys(out).length ? out : undefined;
}
const mdape = (residuals: number[]) =>
  quantile(
    residuals.map((r) => Math.abs(Math.exp(r) - 1) * 100),
    0.5,
  );

// The assessed forest from the first forest's training frame: levels from
// the rows it is grown on (the fit rows for the probe, so validation never
// sees its own levels), target y − x.
function trainAssessed(
  frame: ReturnType<typeof trainingFrame>,
  index: { apartment?: TimeIndex; house?: TimeIndex },
  params: ForestParams,
  seed: number,
) {
  const { rows, fitRows, valRows, x } = frame;
  const withX = (
    list: typeof rows,
    levels: AssessmentLevels,
    hide?: () => number,
  ) =>
    list.flatMap((r) => {
      const s = r.s as ForestSale;
      const type = s.type as "apartment" | "house";
      const v = assessmentFeature(levels, index[type], {
        type,
        area: s.area,
        assessment: s.assessment,
      });
      if (v === null) return [];
      const floor =
        hide && hide() < HIDDEN_FLOOR_SHARE ? UNKNOWN_FLOOR : s.floor;
      return [{ X: assessedVector(x(s), v, floor), target: r.y - v, type }];
    });
  const levelsOf = (list: typeof rows) =>
    assessmentLevels(
      list.map((r) => ({
        type: r.s.type,
        area: r.s.area,
        assessment: (r.s as ForestSale).assessment,
        y: r.y,
      })),
    );
  const probeLevels = levelsOf(fitRows);
  const fit = withX(fitRows, probeLevels, rng(seed + 7));
  const val = withX(valRows, probeLevels);
  const all = withX(rows, levelsOf(rows), rng(seed + 9));
  // Too few assessed sales (a file without FASTEIGNAMAT): no second forest.
  if (fit.length < 4 * params.minLeaf || val.length < 20 || !all.length)
    return null;
  const probe = fitForest(
    fit.map((r) => r.X),
    fit.map((r) => r.target),
    params.trees,
    seed + 2,
    params,
  );
  const typed = val.map((r) => ({
    type: r.type,
    r: r.target - forestLog(probe.base, probe.trees, r.X),
  }));
  const residuals = typed.map((x) => x.r).sort((a, b) => a - b);
  const full = fitForest(
    all.map((r) => r.X),
    all.map((r) => r.target),
    params.trees,
    seed + 3,
    params,
  );
  return {
    model: {
      base: full.base,
      trees: full.trees.map(encode),
      band: band(residuals),
      bands: bandsOf(typed),
      levels: levelsOf(rows),
    } satisfies AssessedForest,
    info: {
      sales: all.length,
      validationSales: val.length,
      nodes: full.trees.reduce((a, t) => a + t.length / 3, 0),
      validationMdape: mdape(residuals),
    },
  };
}

// A forest from the sales known on `asOf`: grown on the window up to the
// validation months for the band, then grown again on the whole window; the
// assessed forest likewise from the sales that carry an assessment.
export function trainForest(
  sales: ForestSale[],
  index: { apartment?: TimeIndex; house?: TimeIndex },
  asOf: string,
  params: ForestParams = FOREST_PARAMS,
  seed = 1,
) {
  const frame = trainingFrame(sales, index, asOf, params);
  const { start, cut, rows, fitRows, valRows, x } = frame;
  const probe = fitForest(
    fitRows.map((r) => x(r.s)),
    fitRows.map((r) => r.y),
    params.trees,
    seed,
    params,
  );
  const typed = valRows.map((r) => ({
    type: r.s.type,
    r: r.y - forestLog(probe.base, probe.trees, x(r.s)),
  }));
  const residuals = typed.map((v) => v.r).sort((a, b) => a - b);
  const full = fitForest(
    rows.map((r) => x(r.s)),
    rows.map((r) => r.y),
    params.trees,
    seed + 1,
    params,
  );
  const assessed = trainAssessed(frame, index, params, seed);
  const model: ForestModel = {
    version: 2,
    kind: "forest",
    base: full.base,
    trees: full.trees.map(encode),
    postcodes: frame.frame.postcodes,
    overallMean: frame.frame.overallMean,
    centre: frame.frame.centre,
    band: band(residuals),
    bands: bandsOf(typed),
    ...(assessed ? { assessed: assessed.model } : {}),
  };
  return {
    model,
    info: {
      sales: rows.length,
      validationSales: valRows.length,
      trees: params.trees,
      nodes: full.trees.reduce((a, t) => a + t.length / 3, 0),
      windowFrom: start,
      validationFrom: cut,
      validationMdape: mdape(residuals),
      assessed: assessed?.info ?? null,
    },
  };
}
