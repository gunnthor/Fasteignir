/**
 * §8.3 investigation: gradient-boosted regression trees, and an ensemble of
 * them with the comparable-sales estimator, against the live baseline. Never
 * imported by application code.
 *
 * Same rolling-origin design and test sales as
 * scripts/backtest-time-adjustment.ts: for each of the last 8 complete
 * quarters, models see only sales registered before the quarter started
 * (no future data, the predicted sale is never in training) and value every
 * sale in the quarter.
 *
 * - baseline: lib/analytics estimate, 24-month lookback, Hagstofa index time
 *   adjustment (the live model, comparables-v1-index).
 * - gbm: boosted trees (squared loss on log kr./m² deflated by the same
 *   index; histogram splits, depth 5, learning rate 0.05, row subsampling
 *   0.8, L2 1, at least 40 sales per leaf). Features: log area, rooms,
 *   construction year, house/flat, coordinates (postcode centre when
 *   missing) and the postcode's smoothed mean (training sales only). The
 *   number of trees is chosen on the last 6 months of each training window
 *   (time-based validation), then the model is refit on the whole window.
 *   Prediction: tree output plus the log index of the latest month published
 *   by the sale date (two months back), times the area. Band: the 10th and
 *   90th percentile of the validation residuals.
 * - ensemble: geometric mean of baseline and gbm where both exist.
 *
 * Needs DATABASE_URL with core.index_values (job hagstofa_indices). Writes
 * data/evaluation/gbm.json.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { estimate, shiftMonths, type TimeIndex } from "../lib/analytics";
import { quantile } from "../lib/data";
import { closePool, getPool } from "../lib/db/pool";
import type { Sale } from "../lib/types";
import { accuracy, type Outcome } from "../lib/valuation-accuracy";

const PARAMS = {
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

async function loadIndex(series: string): Promise<TimeIndex> {
  const r = await getPool().query<{ period: string; value: number }>(
    "SELECT to_char(period, 'YYYY-MM') AS period, value FROM core.index_values WHERE series_code = $1",
    [series],
  );
  if (!r.rowCount)
    throw Error(`No values for ${series}; run the hagstofa_indices job first`);
  return new Map(r.rows.map((x) => [x.period, Number(x.value)]));
}

// The index of the latest month at or before `month`, looking back a year.
function indexAt(index: TimeIndex, month: string): number | null {
  for (let i = 0; i < 12; i++) {
    const v = index.get(shiftMonths(`${month}-01`, -i).slice(0, 7));
    if (v) return v;
  }
  return null;
}

// Deterministic pseudo-random numbers (mulberry32), for row subsampling.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Node =
  | { leaf: true; value: number }
  | {
      leaf: false;
      feature: number;
      threshold: number;
      left: Node;
      right: Node;
    };

type Model = { base: number; trees: Node[]; edges: number[][] };

function predictTree(node: Node, x: number[]): number {
  while (!node.leaf)
    node = x[node.feature] <= node.threshold ? node.left : node.right;
  return node.value;
}
const predict = (m: Model, x: number[], trees = m.trees.length) => {
  let y = m.base;
  for (let i = 0; i < trees; i++)
    y += PARAMS.learningRate * predictTree(m.trees[i], x);
  return y;
};

// Quantile bin edges per feature; bin b holds values ≤ edges[b].
function binEdges(X: number[][], bins: number) {
  const k = X[0].length;
  const edges: number[][] = [];
  for (let f = 0; f < k; f++) {
    const v = X.map((x) => x[f]).sort((a, b) => a - b);
    const e: number[] = [];
    for (let b = 1; b < bins; b++) {
      const q = v[Math.floor((b / bins) * (v.length - 1))];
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

function fit(
  X: number[][],
  y: number[],
  trees: number,
  seed: number,
  validation?: { X: number[][]; y: number[] },
) {
  const n = X.length,
    k = X[0].length;
  const edges = binEdges(X, PARAMS.bins);
  const B = X.map((x) => x.map((v, f) => binOf(edges[f], v)));
  const base = y.reduce((a, b) => a + b, 0) / n;
  const pred = new Float64Array(n).fill(base);
  const model: Model = { base, trees: [], edges };
  const random = rng(seed);
  const valPred = validation
    ? new Float64Array(validation.y.length).fill(base)
    : null;
  const valLoss: number[] = [];

  function build(rows: number[], g: Float64Array, depth: number): Node {
    let G = 0;
    for (const r of rows) G += g[r];
    const value = -G / (rows.length + PARAMS.lambda);
    if (depth >= PARAMS.depth || rows.length < 2 * PARAMS.minLeaf)
      return { leaf: true, value };
    const parent = (G * G) / (rows.length + PARAMS.lambda);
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
        if (cl < PARAMS.minLeaf) continue;
        if (cr < PARAMS.minLeaf) break;
        const gr = G - gl;
        const gain =
          (gl * gl) / (cl + PARAMS.lambda) +
          (gr * gr) / (cr + PARAMS.lambda) -
          parent;
        if (gain > best.gain) best = { gain, feature: f, bin: b };
      }
    }
    if (best.feature < 0) return { leaf: true, value };
    const left: number[] = [],
      right: number[] = [];
    for (const r of rows)
      (B[r][best.feature] <= best.bin ? left : right).push(r);
    return {
      leaf: false,
      feature: best.feature,
      threshold: edges[best.feature][best.bin],
      left: build(left, g, depth + 1),
      right: build(right, g, depth + 1),
    };
  }

  const g = new Float64Array(n);
  for (let t = 0; t < trees; t++) {
    for (let i = 0; i < n; i++) g[i] = pred[i] - y[i];
    const rows: number[] = [];
    for (let i = 0; i < n; i++) if (random() < PARAMS.subsample) rows.push(i);
    const tree = build(rows, g, 0);
    model.trees.push(tree);
    for (let i = 0; i < n; i++)
      pred[i] += PARAMS.learningRate * predictTree(tree, X[i]);
    if (validation && valPred) {
      let loss = 0;
      for (let i = 0; i < validation.y.length; i++) {
        valPred[i] += PARAMS.learningRate * predictTree(tree, validation.X[i]);
        loss += (valPred[i] - validation.y[i]) ** 2;
      }
      valLoss.push(loss / validation.y.length);
    }
  }
  return { model, valLoss, valPred };
}

type Row = Outcome & {
  model: "baseline" | "gbm" | "ensemble";
  type: string;
  quarter: string;
  postcode: string;
};

async function main() {
  const indices = {
    apartment: await loadIndex("house_price_capital_multi"),
    house: await loadIndex("house_price_capital_single"),
  };
  const audit = JSON.parse(
    gunzipSync(await readFile("data/processed/audit.json.gz")).toString(),
  ) as Sale[];
  const rows = audit
    .filter(
      (s) =>
        s.capital &&
        s.residential &&
        s.reasons.every((r) => r === "extreme_local_ppm") &&
        s.built &&
        s.rooms &&
        s.area > 0,
    )
    .map((s) => ({ ...s, usable: true }));
  const latest = rows.reduce((a, s) => (s.date > a ? s.date : a), "");
  const month = Number(latest.slice(5, 7));
  const end = `${latest.slice(0, 4)}-${String(month - ((month - 1) % 3)).padStart(2, "0")}-01`;
  const quarters: string[] = [];
  for (let i = 8; i >= 1; i--) quarters.push(shiftMonths(end, -3 * i));

  const results: Row[] = [];
  const chosenTrees: Record<string, number> = {};
  for (const [qi, start] of quarters.entries()) {
    const stop = shiftMonths(start, 3);
    const windowStart = shiftMonths(start, -PARAMS.windowMonths);
    const known = rows.filter(
      (s) => s.registered && s.registered < start && !s.reasons.length,
    );
    const train = known.filter((s) => s.date >= windowStart);
    const test = rows.filter((s) => s.date >= start && s.date < stop);

    // Postcode centres and smoothed means, from the training window only.
    const deflated = (s: Sale) => {
      const idx = indexAt(
        indices[s.type as "apartment" | "house"],
        s.date.slice(0, 7),
      );
      return idx ? Math.log(s.ppm) - Math.log(idx) : null;
    };
    const overall = { sum: 0, n: 0 };
    const byPost = new Map<
      string,
      { sum: number; n: number; lon: number; lat: number; located: number }
    >();
    for (const s of train) {
      const d = deflated(s);
      if (d === null) continue;
      overall.sum += d;
      overall.n++;
      const p = byPost.get(s.postcode) ?? {
        sum: 0,
        n: 0,
        lon: 0,
        lat: 0,
        located: 0,
      };
      p.sum += d;
      p.n++;
      if (s.coordinates) {
        p.lon += s.coordinates[0];
        p.lat += s.coordinates[1];
        p.located++;
      }
      byPost.set(s.postcode, p);
    }
    const mean = overall.sum / overall.n;
    const features = (s: Sale) => {
      const p = byPost.get(s.postcode);
      const centre = p?.located
        ? [p.lon / p.located, p.lat / p.located]
        : [-21.9, 64.12];
      const [lon, lat] = s.coordinates ?? centre;
      const postMean = p
        ? (p.sum + PARAMS.postcodePrior * mean) / (p.n + PARAMS.postcodePrior)
        : mean;
      return [
        Math.log(s.area),
        s.rooms!,
        s.built!,
        s.type === "house" ? 1 : 0,
        lon,
        lat,
        postMean,
      ];
    };
    const xy = train
      .map((s) => ({ s, y: deflated(s) }))
      .filter(
        (r): r is { s: (typeof train)[number]; y: number } => r.y !== null,
      );
    // Time-based validation inside the window for the number of trees.
    const cut = shiftMonths(start, -PARAMS.validationMonths);
    const fitRows = xy.filter((r) => r.s.date < cut);
    const valRows = xy.filter((r) => r.s.date >= cut);
    const v = fit(
      fitRows.map((r) => features(r.s)),
      fitRows.map((r) => r.y),
      PARAMS.maxTrees,
      1000 + qi,
      { X: valRows.map((r) => features(r.s)), y: valRows.map((r) => r.y) },
    );
    const bestTrees =
      v.valLoss.reduce((b, l, i) => (l < v.valLoss[b] ? i : b), 0) + 1;
    chosenTrees[start.slice(0, 7)] = bestTrees;
    // Band from the validation residuals of the chosen size.
    const residuals = valRows.map(
      (r) => r.y - predict(v.model, features(r.s), bestTrees),
    );
    const sorted = residuals.slice().sort((a, b) => a - b);
    const lowQ = quantile(sorted, 0.1)!,
      highQ = quantile(sorted, 0.9)!;
    const full = fit(
      xy.map((r) => features(r.s)),
      xy.map((r) => r.y),
      bestTrees,
      2000 + qi,
    ).model;

    for (const s of test) {
      const type = s.type as "apartment" | "house";
      const subject = {
        propertyId: s.propertyId,
        postcode: s.postcode,
        type,
        area: s.area,
        rooms: s.rooms!,
        built: s.built!,
      };
      const b = estimate(known, subject, s.date, {
        timeIndex: indices[type],
      });
      const level = indexAt(
        indices[type],
        shiftMonths(`${s.date.slice(0, 7)}-01`, -2).slice(0, 7),
      );
      const logPpm = level
        ? predict(full, features(s)) + Math.log(level)
        : null;
      const gbm = logPpm === null ? null : Math.exp(logPpm) * s.area;
      const common = {
        actual: s.price,
        type: s.type,
        quarter: start.slice(0, 7),
        postcode: s.postcode,
      };
      results.push({
        ...common,
        model: "baseline",
        central: b.available ? b.central : null,
        low: b.available ? b.low : null,
        high: b.available ? b.high : null,
      });
      results.push({
        ...common,
        model: "gbm",
        central: gbm,
        low: gbm === null ? null : gbm * Math.exp(lowQ),
        high: gbm === null ? null : gbm * Math.exp(highQ),
      });
      const both = b.available && gbm !== null;
      results.push({
        ...common,
        model: "ensemble",
        central: both ? Math.sqrt(b.central! * gbm!) : null,
        low: both ? Math.sqrt(b.low! * gbm! * Math.exp(lowQ)) : null,
        high: both ? Math.sqrt(b.high! * gbm! * Math.exp(highQ)) : null,
      });
    }
    console.error(
      `${start}: ${train.length} training, ${test.length} test, ${bestTrees} trees`,
    );
  }

  // Paired: only sales every model valued (results come in threes, one
  // per model and sale), so the numbers compare.
  const paired: Row[] = [];
  for (let i = 0; i < results.length; i += 3) {
    const g = results.slice(i, i + 3);
    if (g.every((r) => r.central !== null)) paired.push(...g);
  }
  const models = ["baseline", "gbm", "ensemble"] as const;
  const by = (field?: "type" | "quarter" | "postcode") =>
    field
      ? Object.fromEntries(
          [...new Set(paired.map((r) => r[field]))]
            .sort()
            .map((k) => [
              k,
              Object.fromEntries(
                models.map((m) => [
                  m,
                  accuracy(
                    paired.filter((r) => r.model === m && r[field] === k),
                  ),
                ]),
              ),
            ])
            .filter(
              ([, m]) =>
                field !== "postcode" ||
                (m as Record<string, { tested: number }>).baseline.tested >= 30,
            ),
        )
      : Object.fromEntries(
          models.map((m) => [m, accuracy(paired.filter((r) => r.model === m))]),
        );
  const output = {
    generatedAt: new Date().toISOString(),
    method:
      "Rolling origin, 8 quarters; training = sales registered before each quarter (60-month window for the trees); no future data, predicted sale never in training",
    params: PARAMS,
    chosenTrees,
    tested: results.length / 3,
    unpaired: {
      baseline: accuracy(results.filter((r) => r.model === "baseline")),
      gbm: accuracy(results.filter((r) => r.model === "gbm")),
    },
    paired: { n: paired.length / 3, ...by() },
    byType: by("type"),
    byQuarter: by("quarter"),
    byPostcode: by("postcode"),
    limitations: [
      "Present-day revised Kaupskrá and index, not the data as known at each date.",
      "One fixed set of hyperparameters (not tuned on test quarters); only the number of trees is chosen on a time-based validation split inside each training window.",
      "No condition, renovation, floor or view features: neither model sees them.",
      "Random forest, CatBoost and LightGBM were not run: no Python or native ML libraries on the build machine; this implementation is a plain histogram GBM.",
    ],
  };
  await mkdir("data/evaluation", { recursive: true });
  await writeFile("data/evaluation/gbm.json", JSON.stringify(output, null, 2));
  console.log(
    JSON.stringify(
      { paired: output.paired, chosenTrees, byType: output.byType },
      null,
      2,
    ),
  );
  await closePool();
}
main().catch(async (e) => {
  console.error(e);
  await closePool().catch(() => {});
  process.exitCode = 1;
});
