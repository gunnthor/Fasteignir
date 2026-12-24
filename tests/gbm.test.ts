// Boosted trees of the valuation ensemble (lib/valuation/gbm.ts) and the
// blend with the comparable-sales estimate (lib/valuation/blend.ts), D36.
import assert from "node:assert/strict";
import test from "node:test";
import type { Estimate, TimeIndex } from "../lib/analytics";
import {
  blendEstimate,
  MODEL_ENSEMBLE,
  pointFor,
} from "../lib/valuation/blend";
import {
  ensemble,
  featureVector,
  fitTrees,
  gbmValue,
  indexAt,
  predictLog,
  trainingFrame,
  trainModel,
  valuationLevel,
  type TrainingSale,
} from "../lib/valuation/gbm";
import type { Sale } from "../lib/types";

// A flat index (100 every month) so deflating changes nothing but the scale.
const flat: TimeIndex = new Map();
for (let y = 2018; y <= 2026; y++)
  for (let m = 1; m <= 12; m++)
    flat.set(`${y}-${String(m).padStart(2, "0")}`, 100);

// Deterministic synthetic market: price/m² rises with newness and falls with
// size; postcode 101 is 30 % dearer than 200.
function market(n: number): TrainingSale[] {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out: TrainingSale[] = [];
  for (let i = 0; i < n; i++) {
    const postcode = i % 2 ? "101" : "200";
    const area = 40 + Math.floor(rand() * 120);
    const built = 1950 + Math.floor(rand() * 70);
    const ppm =
      600_000 *
      (postcode === "101" ? 1.3 : 1) *
      (1 + (built - 1985) / 200) *
      (1 - (area - 100) / 600) *
      (1 + (rand() - 0.5) * 0.04);
    const month = 1 + (i % 12);
    out.push({
      date: `${2021 + (i % 5)}-${String(month).padStart(2, "0")}-15`,
      postcode,
      type: "apartment",
      area,
      rooms: Math.max(1, Math.round(area / 30)),
      built,
      ppm,
      point:
        postcode === "101"
          ? { lon: -21.94, lat: 64.146 }
          : { lon: -21.95, lat: 64.07 },
    });
  }
  return out;
}

test("indexAt looks back to the latest published month; valuationLevel two months back", () => {
  const idx: TimeIndex = new Map([
    ["2026-06", 110],
    ["2026-08", 120],
  ]);
  assert.equal(indexAt(idx, "2026-08"), 120);
  assert.equal(indexAt(idx, "2026-07"), 110);
  assert.equal(indexAt(idx, "2025-01"), null);
  // A valuation in October uses August, the last month published by then.
  assert.equal(valuationLevel(idx, "2026-10-20"), 120);
  assert.equal(valuationLevel(idx, "2026-09-01"), 110);
});

test("fitTrees learns a step function and is deterministic", () => {
  const X = Array.from({ length: 400 }, (_, i) => [i % 100, (i * 7) % 13]);
  const y = X.map(([a]) => (a < 50 ? 1 : 3));
  const a = fitTrees(X, y, 200, 3, {
    ...trainingParams,
    minLeaf: 10,
  });
  const b = fitTrees(X, y, 200, 3, { ...trainingParams, minLeaf: 10 });
  assert.deepEqual(a.trees, b.trees);
  const model = {
    version: 1 as const,
    learningRate: trainingParams.learningRate,
    base: a.base,
    trees: a.trees,
    postcodes: {},
    overallMean: 0,
    centre: [0, 0] as [number, number],
    band: [0, 0] as [number, number],
  };
  assert.ok(Math.abs(predictLog(model, [10, 3]) - 1) < 0.05);
  assert.ok(Math.abs(predictLog(model, [90, 3]) - 3) < 0.05);
  // The model survives a JSON round trip unchanged (stored as jsonb).
  const copy = JSON.parse(JSON.stringify(model));
  assert.equal(predictLog(copy, [42, 5]), predictLog(model, [42, 5]));
});

const trainingParams = {
  learningRate: 0.1,
  maxTrees: 300,
  depth: 4,
  minLeaf: 20,
  lambda: 1,
  subsample: 0.8,
  bins: 32,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};

test("trainModel learns the synthetic market and values unseen units", () => {
  const sales = market(3000);
  const { model, info } = trainModel(
    sales,
    { apartment: flat, house: flat },
    "2026-01-01",
    trainingParams,
  );
  assert.ok(info.trees >= 1 && info.trees <= trainingParams.maxTrees);
  assert.ok(info.validationMdape! < 4, `validation ${info.validationMdape}`);
  assert.ok(model.band[0] < 0 && model.band[1] > 0);
  assert.deepEqual(Object.keys(model.postcodes).sort(), ["101", "200"]);
  const subject = {
    postcode: "101",
    type: "apartment" as const,
    area: 80,
    rooms: 3,
    built: 2000,
  };
  const v = gbmValue(model, subject, null, flat, "2026-01-10")!;
  const truth = 600_000 * 1.3 * (1 + 15 / 200) * (1 + 20 / 600) * 80;
  assert.ok(Math.abs(v.central / truth - 1) < 0.06, `${v.central} vs ${truth}`);
  assert.ok(v.low < v.central && v.central < v.high);
  // Dearer postcode, dearer flat.
  const cheaper = gbmValue(
    model,
    { ...subject, postcode: "200" },
    null,
    flat,
    "2026-01-10",
  )!;
  assert.ok(cheaper.central < v.central * 0.85);
  // No value for a postcode without training sales, or without an index.
  assert.equal(
    gbmValue(model, { ...subject, postcode: "999" }, null, flat, "2026-01-10"),
    null,
  );
  assert.equal(gbmValue(model, subject, null, undefined, "2026-01-10"), null);
});

test("trainModel uses only sales before the as-of date", () => {
  const sales = market(3000);
  const future = sales.map((s) => ({ ...s, date: "2026-06-01", ppm: 1 }));
  const a = trainModel(
    sales,
    { apartment: flat },
    "2026-01-01",
    trainingParams,
  );
  const b = trainModel(
    [...sales, ...future],
    { apartment: flat },
    "2026-01-01",
    trainingParams,
  );
  assert.deepEqual(a.model, b.model);
});

test("trainingFrame gives the rows and features trainModel trains on", () => {
  // scripts/evaluate-ml.ts exports these rows for the other learners.
  const sales = market(3000);
  const index = { apartment: flat };
  const frame = trainingFrame(sales, index, "2026-01-01", trainingParams);
  const { model, info } = trainModel(
    sales,
    index,
    "2026-01-01",
    trainingParams,
  );
  assert.equal(frame.rows.length, info.sales);
  assert.equal(frame.valRows.length, info.validationSales);
  assert.equal(frame.fitRows.length + frame.valRows.length, info.sales);
  assert.equal(frame.cut, "2025-07-01");
  assert.ok(frame.fitRows.every((r) => r.s.date < frame.cut));
  assert.ok(
    frame.valRows.every((r) => r.s.date >= frame.cut && r.s.date < "2026-01"),
  );
  assert.deepEqual(frame.frame.postcodes, model.postcodes);
  const s = frame.rows[0].s;
  assert.deepEqual(
    frame.x(s),
    featureVector(
      model,
      { ...s, type: "apartment", rooms: s.rooms!, built: s.built! },
      s.point,
    ),
  );
  // y is log kr./m² over the index level (100 here).
  assert.ok(
    Math.abs(frame.rows[0].y - (Math.log(s.ppm) - Math.log(100))) < 1e-12,
  );
});

test("ensemble is the geometric mean of centre and band", () => {
  const e = ensemble(
    { central: 100e6, low: 90e6, high: 110e6 },
    { central: 64e6, low: 49e6, high: 81e6 },
    100,
  );
  assert.equal(e.central, 80e6);
  assert.ok(Math.abs(e.low - Math.sqrt(90e6 * 49e6)) < 1);
  assert.ok(Math.abs(e.high - Math.sqrt(110e6 * 81e6)) < 1);
  assert.equal(e.ppm, 800_000);
});

test("blendEstimate blends only with a model, an index and enough comparables", () => {
  const sales = market(3000);
  const { model } = trainModel(
    sales,
    { apartment: flat },
    "2026-01-01",
    trainingParams,
  );
  const stored = { id: 7, trainedOn: "2026-01-01", model };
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
  // Equal weights here, as the boosted trees were blended (D36).
  const args = {
    model: stored,
    timeIndex: flat,
    point: null,
    asOf: "2026-01-10",
    weight: 0.5,
  };
  const b = blendEstimate(comparables, subject, args);
  assert.ok(b.available && b.blend);
  assert.equal(b.blend.model, MODEL_ENSEMBLE);
  assert.equal(b.blend.modelId, 7);
  assert.equal(b.blend.comparables.central, 70e6);
  const trees = b.blend.trees.central;
  assert.ok(Math.abs(b.central - Math.sqrt(70e6 * trees)) < 1);
  assert.ok(Math.abs(b.ppm - b.central / 80) < 1e-6);
  // Leaving a comparable out moves only the comparables' part.
  assert.ok(
    Math.abs(b.diagnostics.leaveOneOut!.min - Math.sqrt(69e6 * trees)) < 1,
  );
  assert.equal(
    blendEstimate(comparables, subject, { ...args, model: null }).blend,
    null,
  );
  assert.equal(
    blendEstimate(comparables, subject, { ...args, timeIndex: undefined })
      .blend,
    null,
  );
  const none = { available: false, count: 2 } as unknown as Estimate;
  assert.equal(blendEstimate(none, subject, args).blend, null);
  // Unknown postcode: the comparables alone, unchanged.
  const other = blendEstimate(
    comparables,
    { ...subject, postcode: "999" },
    args,
  );
  assert.equal(other.blend, null);
  assert.equal(other.available && other.central, 70e6);
});

test("pointFor takes the property's own point from the sales file", () => {
  const rows = [
    { propertyId: "2000001", coordinates: null },
    { propertyId: "2000001", coordinates: [-21.9, 64.1] },
  ] as unknown as Sale[];
  assert.deepEqual(pointFor(rows, "2000001"), { lon: -21.9, lat: 64.1 });
  assert.equal(pointFor(rows, "2000002"), null);
  assert.equal(pointFor(rows, undefined), null);
});
