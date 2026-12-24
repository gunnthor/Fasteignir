// The random forest of the valuation ensemble (lib/valuation/forest.ts, D37)
// and its use in the blend (lib/valuation/blend.ts).
import assert from "node:assert/strict";
import test from "node:test";
import type { Estimate, TimeIndex } from "../lib/analytics";
import {
  blendEstimate,
  COMPARABLES_WEIGHT,
  MODEL_ENSEMBLE,
  treesValue,
} from "../lib/valuation/blend";
import {
  fitForest,
  forestLog,
  forestValue,
  growTree,
  isForest,
  trainForest,
  type ForestModel,
} from "../lib/valuation/forest";
import type { TrainingSale } from "../lib/valuation/gbm";

const flat: TimeIndex = new Map();
for (let y = 2018; y <= 2026; y++)
  for (let m = 1; m <= 12; m++)
    flat.set(`${y}-${String(m).padStart(2, "0")}`, 100);

// The synthetic market of tests/gbm.test.ts: postcode 101 30 % dearer than
// 200, newer dearer, larger cheaper per m², ±2 % noise.
function market(n: number): TrainingSale[] {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i) => {
    const postcode = i % 2 ? "101" : "200";
    const area = 40 + Math.floor(rand() * 120);
    const built = 1950 + Math.floor(rand() * 70);
    const ppm =
      600_000 *
      (postcode === "101" ? 1.3 : 1) *
      (1 + (built - 1985) / 200) *
      (1 - (area - 100) / 600) *
      (1 + (rand() - 0.5) * 0.04);
    return {
      date: `${2021 + (i % 5)}-${String(1 + (i % 12)).padStart(2, "0")}-15`,
      postcode,
      type: "apartment" as const,
      area,
      rooms: Math.max(1, Math.round(area / 30)),
      built,
      ppm,
      point:
        postcode === "101"
          ? { lon: -21.94, lat: 64.146 }
          : { lon: -21.95, lat: 64.07 },
    };
  });
}

const PARAMS = {
  trees: 30,
  minLeaf: 5,
  maxFeatures: 0.5,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};

test("growTree memorises distinct points with one-sale leaves, thresholds exact in float32", () => {
  // Decimal values that float32 cannot hold exactly: the stored threshold
  // must still send every training point to its own leaf.
  const xs = Array.from({ length: 50 }, (_, i) => 64.1 + i * 0.0000123);
  const cols = [Float32Array.from(xs)];
  const y = Float64Array.from(xs, (_, i) => i * 1.5);
  const sample = Int32Array.from(xs, (_, i) => i);
  const t = growTree(cols, y, sample, 1, 1, () => 0.5);
  const tree = Float32Array.from(t);
  for (const [i, x] of xs.entries())
    assert.equal(forestLog(0, [tree], [x]), Math.fround(i * 1.5));
  // Preorder layout: three numbers per node, right offsets inside the tree.
  assert.equal(t.length % 3, 0);
  for (let i = 0; i < t.length; i += 3)
    if (t[i] >= 0) assert.ok(t[i + 2] > i && t[i + 2] < t.length);
});

test("growTree keeps at least minLeaf rows in every leaf", () => {
  const n = 400;
  const cols = [
    Float32Array.from({ length: n }, (_, i) => i % 37),
    Float32Array.from({ length: n }, (_, i) => (i * 7) % 11),
  ];
  const y = Float64Array.from({ length: n }, (_, i) => (i % 37) / 10);
  const sample = Int32Array.from({ length: n }, (_, i) => i);
  const t = growTree(cols, y, sample, 8, 2, () => 0.3);
  const counts = new Map<number, number>();
  for (let r = 0; r < n; r++) {
    let i = 0;
    while (t[i] >= 0)
      i = cols[t[i]][r] <= Math.fround(t[i + 1]) ? i + 3 : t[i + 2];
    counts.set(i, (counts.get(i) ?? 0) + 1);
  }
  assert.ok(counts.size > 4);
  for (const c of counts.values()) assert.ok(c >= 8, `leaf of ${c}`);
});

test("fitForest is deterministic for a seed and varies with it", () => {
  const X = Array.from({ length: 300 }, (_, i) => [i % 50, (i * 3) % 17]);
  const y = X.map(([a]) => (a < 25 ? 1 : 2));
  const a = fitForest(X, y, 5, 11, PARAMS);
  const b = fitForest(X, y, 5, 11, PARAMS);
  const c = fitForest(X, y, 5, 12, PARAMS);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.trees, c.trees);
  assert.ok(Math.abs(forestLog(a.base, a.trees, [10, 3]) - 1) < 0.05);
  assert.ok(Math.abs(forestLog(a.base, a.trees, [40, 3]) - 2) < 0.05);
});

test("trainForest learns the synthetic market; the stored JSON values the same", () => {
  const { model, info } = trainForest(
    market(3000),
    { apartment: flat, house: flat },
    "2026-01-01",
    PARAMS,
  );
  assert.ok(isForest(model));
  assert.equal(model.trees.length, PARAMS.trees);
  assert.equal(info.trees, PARAMS.trees);
  assert.ok(info.nodes > PARAMS.trees);
  assert.ok(info.validationMdape! < 4, `validation ${info.validationMdape}`);
  assert.ok(model.band[0] < 0 && model.band[1] > 0);
  const subject = {
    postcode: "101",
    type: "apartment" as const,
    area: 80,
    rooms: 3,
    built: 2000,
  };
  const v = forestValue(model, subject, null, flat, "2026-01-10")!;
  const truth = 600_000 * 1.3 * (1 + 15 / 200) * (1 + 20 / 600) * 80;
  assert.ok(Math.abs(v.central / truth - 1) < 0.06, `${v.central} vs ${truth}`);
  assert.ok(v.low < v.central && v.central < v.high);
  const cheaper = forestValue(
    model,
    { ...subject, postcode: "200" },
    null,
    flat,
    "2026-01-10",
  )!;
  assert.ok(cheaper.central < v.central * 0.85);
  // As stored in analytics.valuation_models and read back.
  const stored = JSON.parse(JSON.stringify(model)) as ForestModel;
  assert.deepEqual(forestValue(stored, subject, null, flat, "2026-01-10"), v);
  // No value for a postcode without training sales, or without an index.
  assert.equal(
    forestValue(
      model,
      { ...subject, postcode: "999" },
      null,
      flat,
      "2026-01-10",
    ),
    null,
  );
  assert.equal(
    forestValue(model, subject, null, undefined, "2026-01-10"),
    null,
  );
});

test("trainForest uses only sales before the as-of date", () => {
  const sales = market(2000);
  const future = sales.map((s) => ({ ...s, date: "2026-06-01", ppm: 1 }));
  const a = trainForest(sales, { apartment: flat }, "2026-01-01", PARAMS);
  const b = trainForest(
    [...sales, ...future],
    { apartment: flat },
    "2026-01-01",
    PARAMS,
  );
  assert.deepEqual(a.model, b.model);
});

test("blendEstimate uses a stored forest the same way as boosted trees", () => {
  const { model } = trainForest(
    market(3000),
    { apartment: flat },
    "2026-01-01",
    PARAMS,
  );
  const subject = {
    postcode: "101",
    type: "apartment" as const,
    area: 80,
    rooms: 3,
    built: 2000,
  };
  const comparables = {
    available: true,
    lookback: 24,
    count: 30,
    central: 70e6,
    low: 63e6,
    high: 77e6,
    ppm: 875_000,
    timeAdjusted: true,
    diagnostics: { leaveOneOut: { min: 69e6, max: 71e6 } },
  } as unknown as Estimate;
  const b = blendEstimate(comparables, subject, {
    model: { id: 3, trainedOn: "2026-01-01", model },
    timeIndex: flat,
    point: null,
    asOf: "2026-01-10",
  });
  assert.ok(b.available && b.blend);
  assert.equal(b.blend.model, MODEL_ENSEMBLE);
  assert.equal(MODEL_ENSEMBLE, "ensemble-v3");
  assert.equal(b.blend.weight, COMPARABLES_WEIGHT);
  assert.equal(b.blend.assessed, false);
  const { assessed, ...trees } = treesValue(
    model,
    subject,
    null,
    flat,
    "2026-01-10",
  )!;
  assert.equal(assessed, false);
  assert.deepEqual(b.blend.trees, trees);
  assert.deepEqual(
    { ...b.blend.trees, assessed },
    forestValue(model, subject, null, flat, "2026-01-10"),
  );
  const w = COMPARABLES_WEIGHT;
  assert.ok(
    Math.abs(b.central - 70e6 ** w * b.blend.trees.central ** (1 - w)) < 1,
  );
});
