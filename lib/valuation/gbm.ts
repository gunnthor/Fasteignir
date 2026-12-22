// Gradient-boosted regression trees for the valuation ensemble (§8.3, D35,
// D36). Plain TypeScript, no native libraries: histogram splits on quantile
// bins, squared loss, L2 on leaf values, row subsampling, deterministic.
//
// The model learns log kr./m² deflated by the Hagstofa house price index
// (multi-flat index for flats, single-flat for houses) from: log floor area,
// rooms, construction year, house or flat, the staðfang's coordinates (the
// postcode's centre when unknown) and the postcode's smoothed mean. A
// prediction adds back the log index of the latest month published by the
// valuation date (two months earlier) and multiplies by the area. The band
// is the 10th–90th percentile of residuals on a later validation period.
//
// The ensemble that the site shows is the geometric mean of this and the
// comparable-sales estimate (lib/analytics.ts); see ensemble().
import { shiftMonths, type TimeIndex } from "../analytics";
import { quantile } from "../data";
import type { Sale } from "../types";

export const GBM_PARAMS = {
  learningRate: 0.05,
  maxTrees: 1500,
  depth: 5,
  minLeaf: 40,
  lambda: 1,
  subsample: 0.8,
  bins: 64,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};
export type GbmParams = typeof GBM_PARAMS;

export const FEATURES = [
  "log_area",
  "rooms",
  "built",
  "house",
  "lon",
  "lat",
  "postcode_mean",
] as const;

// A tree as a flat array, four numbers per node: [feature, threshold, left,
// right] for a split, [-1, value, 0, 0] for a leaf. Node 0 is the root.
export type FlatTree = number[];

export type PostcodeStats = { mean: number; lon: number; lat: number };

export type GbmModel = {
  version: 1;
  learningRate: number;
  base: number;
  trees: FlatTree[];
  postcodes: Record<string, PostcodeStats>;
  overallMean: number;
  centre: [number, number];
  // Log residual percentiles on the validation period (10th, 90th).
  band: [number, number];
};

export type Point = { lon: number; lat: number } | null;

// The index value of the latest month at or before `month`, looking back a
// year (months not yet published or missing).
export function indexAt(index: TimeIndex, month: string): number | null {
  for (let i = 0; i < 12; i++) {
    const v = index.get(shiftMonths(`${month}-01`, -i).slice(0, 7));
    if (v) return v;
  }
  return null;
}

// The index level a valuation on `date` can use: two months back, as a
// published index lags (the same rule as the comparables' time adjustment).
export const valuationLevel = (index: TimeIndex, date: string) =>
  indexAt(index, shiftMonths(`${date.slice(0, 7)}-01`, -2).slice(0, 7));

export type Subject = {
  postcode: string;
  type: "apartment" | "house";
  area: number;
  rooms: number;
  built: number;
};

export function featureVector(
  m: Pick<GbmModel, "postcodes" | "overallMean" | "centre">,
  s: Subject,
  point: Point,
): number[] {
  const p = m.postcodes[s.postcode];
  const [lon, lat] = point
    ? [point.lon, point.lat]
    : p
      ? [p.lon, p.lat]
      : m.centre;
  return [
    Math.log(s.area),
    s.rooms,
    s.built,
    s.type === "house" ? 1 : 0,
    lon,
    lat,
    p ? p.mean : m.overallMean,
  ];
}

function treeValue(t: FlatTree, x: number[]) {
  let i = 0;
  while (t[i] >= 0) i = x[t[i]] <= t[i + 1] ? t[i + 2] : t[i + 3];
  return t[i + 1];
}

export function predictLog(m: GbmModel, x: number[], trees = m.trees.length) {
  let y = m.base;
  for (let i = 0; i < trees; i++)
    y += m.learningRate * treeValue(m.trees[i], x);
  return y;
}

// Value in krónur with its band; null without an index level, or for a
// postcode the model had no training sales in (it would only guess there).
export function gbmValue(
  m: GbmModel,
  s: Subject,
  point: Point,
  index: TimeIndex | undefined,
  date: string,
) {
  if (!m.postcodes[s.postcode]) return null;
  const level = index ? valuationLevel(index, date) : null;
  if (!level) return null;
  const central =
    Math.exp(predictLog(m, featureVector(m, s, point)) + Math.log(level)) *
    s.area;
  return {
    central,
    low: central * Math.exp(m.band[0]),
    high: central * Math.exp(m.band[1]),
  };
}

// The site's estimate: geometric mean of the comparable-sales estimate and
// the trees, for centre and band alike. Needs both.
export function ensemble(
  comparables: { central: number; low: number; high: number },
  trees: { central: number; low: number; high: number },
  area: number,
) {
  const central = Math.sqrt(comparables.central * trees.central);
  return {
    central,
    low: Math.sqrt(comparables.low * trees.low),
    high: Math.sqrt(comparables.high * trees.high),
    ppm: central / area,
    trees: trees.central,
    comparables: comparables.central,
  };
}

// --- Training -------------------------------------------------------------

// Deterministic pseudo-random numbers (mulberry32) for row subsampling.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sig = (v: number, digits: number) => Number(v.toPrecision(digits));

// Quantile bin edges per feature; bin b holds values ≤ edges[b].
function binEdges(X: number[][], bins: number) {
  const edges: number[][] = [];
  for (let f = 0; f < X[0].length; f++) {
    const v = X.map((x) => x[f]).sort((a, b) => a - b);
    const e: number[] = [];
    for (let b = 1; b < bins; b++) {
      // Rounded edges, so a stored threshold is exactly a bin edge.
      const q = sig(v[Math.floor((b / bins) * (v.length - 1))], 9);
      if (!e.length || q > e[e.length - 1]) e.push(q);
    }
    e.push(Infinity);
    edges.push(e);
  }
  return edges;
}
function binOf(edges: number[], v: number) {
  let lo = 0,
    hi = edges.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (v <= edges[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

// Boosted trees on (X, y). With a validation set, also the validation loss
// after each tree.
export function fitTrees(
  X: number[][],
  y: number[],
  trees: number,
  seed: number,
  params: GbmParams = GBM_PARAMS,
  validation?: { X: number[][]; y: number[] },
) {
  const n = X.length,
    k = X[0].length;
  const edges = binEdges(X, params.bins);
  const B = X.map((x) => x.map((v, f) => binOf(edges[f], v)));
  const base = y.reduce((a, b) => a + b, 0) / n;
  const pred = new Float64Array(n).fill(base);
  const out: FlatTree[] = [];
  const random = rng(seed);
  const valPred = validation
    ? new Float64Array(validation.y.length).fill(base)
    : null;
  const valLoss: number[] = [];

  function build(rows: number[], g: Float64Array, depth: number, t: FlatTree) {
    const at = t.length;
    t.push(-1, 0, 0, 0);
    let G = 0;
    for (const r of rows) G += g[r];
    const value = -G / (rows.length + params.lambda);
    t[at + 1] = sig(value, 7);
    if (depth >= params.depth || rows.length < 2 * params.minLeaf) return at;
    const parent = (G * G) / (rows.length + params.lambda);
    let best = { gain: 1e-9, feature: -1, bin: -1 };
    for (let f = 0; f < k; f++) {
      const nb = edges[f].length;
      const sg = new Float64Array(nb),
        sc = new Int32Array(nb);
      for (const r of rows) {
        const b = B[r][f];
        sg[b] += g[r];
        sc[b]++;
      }
      let gl = 0,
        cl = 0;
      for (let b = 0; b < nb - 1; b++) {
        gl += sg[b];
        cl += sc[b];
        const cr = rows.length - cl;
        if (cl < params.minLeaf) continue;
        if (cr < params.minLeaf) break;
        const gr = G - gl;
        const gain =
          (gl * gl) / (cl + params.lambda) +
          (gr * gr) / (cr + params.lambda) -
          parent;
        if (gain > best.gain) best = { gain, feature: f, bin: b };
      }
    }
    if (best.feature < 0) return at;
    const left: number[] = [],
      right: number[] = [];
    for (const r of rows)
      (B[r][best.feature] <= best.bin ? left : right).push(r);
    t[at] = best.feature;
    t[at + 1] = edges[best.feature][best.bin];
    t[at + 2] = build(left, g, depth + 1, t);
    t[at + 3] = build(right, g, depth + 1, t);
    return at;
  }

  const g = new Float64Array(n);
  for (let i = 0; i < trees; i++) {
    for (let r = 0; r < n; r++) g[r] = pred[r] - y[r];
    const rows: number[] = [];
    for (let r = 0; r < n; r++) if (random() < params.subsample) rows.push(r);
    const tree: FlatTree = [];
    build(rows, g, 0, tree);
    out.push(tree);
    for (let r = 0; r < n; r++)
      pred[r] += params.learningRate * treeValue(tree, X[r]);
    if (validation && valPred) {
      let loss = 0;
      for (let r = 0; r < validation.y.length; r++) {
        valPred[r] += params.learningRate * treeValue(tree, validation.X[r]);
        loss += (valPred[r] - validation.y[r]) ** 2;
      }
      valLoss.push(loss / validation.y.length);
    }
  }
  return { base, trees: out, valLoss };
}

export type TrainingSale = Pick<
  Sale,
  "date" | "postcode" | "type" | "area" | "rooms" | "built" | "ppm"
> & { point: Point };

// The training data of a model on `asOf`: sales in the last `windowMonths`
// with their deflated log kr./m² (y), the postcode frame computed from them,
// and the split at `validationMonths` before `asOf`. Shared by trainModel
// and scripts/evaluate-ml.ts, so other learners see exactly these rows.
export function trainingFrame(
  sales: TrainingSale[],
  index: { apartment?: TimeIndex; house?: TimeIndex },
  asOf: string,
  params: Pick<
    GbmParams,
    "windowMonths" | "validationMonths" | "postcodePrior" | "minLeaf"
  > = GBM_PARAMS,
) {
  const start = shiftMonths(asOf, -params.windowMonths);
  const deflated = (s: TrainingSale) => {
    const idx = index[s.type as "apartment" | "house"];
    const v = idx ? indexAt(idx, s.date.slice(0, 7)) : null;
    return v && s.ppm > 0 ? Math.log(s.ppm) - Math.log(v) : null;
  };
  const rows = sales
    .filter(
      (s) =>
        s.date >= start &&
        s.date < asOf &&
        (s.type === "apartment" || s.type === "house") &&
        s.area > 0 &&
        s.rooms &&
        s.built,
    )
    .map((s) => ({ s, y: deflated(s) }))
    .filter((r): r is { s: TrainingSale; y: number } => r.y !== null);
  // Postcode means and centres from the training window only.
  let sum = 0;
  const acc = new Map<
    string,
    { sum: number; n: number; lon: number; lat: number; located: number }
  >();
  let lonSum = 0,
    latSum = 0,
    located = 0;
  for (const { s, y } of rows) {
    sum += y;
    const p = acc.get(s.postcode) ?? {
      sum: 0,
      n: 0,
      lon: 0,
      lat: 0,
      located: 0,
    };
    p.sum += y;
    p.n++;
    if (s.point) {
      p.lon += s.point.lon;
      p.lat += s.point.lat;
      p.located++;
      lonSum += s.point.lon;
      latSum += s.point.lat;
      located++;
    }
    acc.set(s.postcode, p);
  }
  // At least 160 sales (four leaves of the boosted trees' 40).
  const least = Math.max(4 * params.minLeaf, 160);
  if (rows.length < least)
    throw Error(`Of fáar sölur til að þjálfa líkan (${rows.length})`);
  const overallMean = sum / rows.length;
  // Centre of the located sales (central Reykjavík if none are located).
  const centre: [number, number] = located
    ? [sig(lonSum / located, 8), sig(latSum / located, 8)]
    : [-21.9, 64.12];
  const postcodes: Record<string, PostcodeStats> = {};
  for (const [code, p] of acc)
    postcodes[code] = {
      mean: sig(
        (p.sum + params.postcodePrior * overallMean) /
          (p.n + params.postcodePrior),
        8,
      ),
      lon: p.located ? sig(p.lon / p.located, 8) : centre[0],
      lat: p.located ? sig(p.lat / p.located, 8) : centre[1],
    };
  const frame = { postcodes, overallMean, centre };
  const x = (s: TrainingSale) => featureVector(frame, s as Subject, s.point);
  const cut = shiftMonths(asOf, -params.validationMonths);
  const fitRows = rows.filter((r) => r.s.date < cut);
  const valRows = rows.filter((r) => r.s.date >= cut);
  if (fitRows.length < least || valRows.length < 20)
    throw Error("Of fáar sölur til að prófa líkan");
  return { start, cut, rows, fitRows, valRows, frame, x };
}

// A model from the sales known on `asOf` (registered before it): the last
// `windowMonths`, validated on the last `validationMonths` for the number of
// trees and the band, then refit on the whole window.
export function trainModel(
  sales: TrainingSale[],
  index: { apartment?: TimeIndex; house?: TimeIndex },
  asOf: string,
  params: GbmParams = GBM_PARAMS,
  seed = 1,
) {
  const { start, cut, rows, fitRows, valRows, frame, x } = trainingFrame(
    sales,
    index,
    asOf,
    params,
  );
  const { postcodes, overallMean, centre } = frame;
  const v = fitTrees(
    fitRows.map((r) => x(r.s)),
    fitRows.map((r) => r.y),
    params.maxTrees,
    seed,
    params,
    { X: valRows.map((r) => x(r.s)), y: valRows.map((r) => r.y) },
  );
  const trees =
    v.valLoss.reduce((b, l, i) => (l < v.valLoss[b] ? i : b), 0) + 1;
  const probe: GbmModel = {
    version: 1,
    learningRate: params.learningRate,
    base: v.base,
    trees: v.trees,
    postcodes,
    overallMean,
    centre,
    band: [0, 0],
  };
  const residuals = valRows
    .map((r) => r.y - predictLog(probe, x(r.s), trees))
    .sort((a, b) => a - b);
  const full = fitTrees(
    rows.map((r) => x(r.s)),
    rows.map((r) => r.y),
    trees,
    seed + 1,
    params,
  );
  const model: GbmModel = {
    version: 1,
    learningRate: params.learningRate,
    base: full.base,
    trees: full.trees,
    postcodes,
    overallMean,
    centre,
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
      trees,
      windowFrom: start,
      validationFrom: cut,
      validationMdape: quantile(ape, 0.5),
    },
  };
}
