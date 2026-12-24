// The trained tree model of the valuation ensemble (migration 0020, D36; a
// random forest since D37):
// training and storing it (lib/valuation/model-job.ts), when the daily job
// skips, and the stored valuations it blends into (lib/valuation/jobs.ts).
// Synthetic sales only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import type pg from "pg";
import { shiftMonths } from "../../lib/analytics";
import { COMPARABLES_WEIGHT } from "../../lib/valuation/blend";
import { decodeCSV, normalizeSale } from "../../lib/data";
import { runJob } from "../../lib/etl/runner";
import type { TrainingSale } from "../../lib/valuation/gbm";
import { refreshValuations } from "../../lib/valuation/jobs";
import {
  trainAndStore,
  valuationModelJob,
} from "../../lib/valuation/model-job";
import { latestModel } from "../../lib/valuation/model-store";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
const TODAY = "2026-12-20";
// A small forest, to keep the test quick.
const PARAMS = {
  trees: 10,
  minLeaf: 5,
  maxFeatures: 0.5,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};
const flat = new Map<string, number>();
for (let y = 2018; y <= 2026; y++)
  for (let m = 1; m <= 12; m++)
    flat.set(`${y}-${String(m).padStart(2, "0")}`, 100);

// Five years of flats in 108 and 200: 108 dearer, newer dearer.
function training(n = 2000): TrainingSale[] {
  return Array.from({ length: n }, (_, i) => {
    const postcode = i % 2 ? "108" : "200";
    const area = 50 + (i % 11) * 9;
    const built = 1960 + (i % 7) * 9;
    return {
      date: shiftMonths(TODAY, -1 - (i % 58)),
      postcode,
      type: "apartment" as const,
      area,
      rooms: 2 + (i % 3),
      built,
      ppm:
        700_000 *
        (postcode === "108" ? 1.25 : 1) *
        (1 + (built - 1990) / 250) *
        (1 + ((i * 37) % 7) / 300),
      point: null,
    };
  });
}

// Comparable sales for the comparables part, as in tests/db/valuations.
const base = normalizeSale(
  decodeCSV(readFileSync("tests/fixtures/kaupskra.csv")).records[0],
  TODAY,
);
const comparables = Array.from({ length: 40 }, (_, i) => {
  const area = 70 + (i % 9) * 4;
  const price = 60_000_000 + i * 500_000;
  return {
    ...base,
    id: String(i),
    propertyId: String(3000000 + i),
    postcode: "108",
    municipality: "0000",
    capital: true,
    usable: true,
    type: "apartment" as const,
    date: shiftMonths(TODAY, -(i % 20) - 1),
    area,
    price,
    ppm: price / area,
    rooms: 2 + (i % 3),
    built: 1960 + (i % 5) * 10,
  };
});

before(async () => {
  db = await freshDatabase([valuationModelJob]);
  if (!db) return;
  await db.query("INSERT INTO app.users (email) VALUES ('owner@example.test')");
  await db.query(
    `INSERT INTO core.property_units (fastnum, property_type, area_m2, rooms, built_year, postcode) VALUES
       ('9300001', 'apartment', 84, 3, 1970, '108'),
       ('9300002', 'apartment', 84, 3, 1970, '105')`,
  );
  await db.query(
    "INSERT INTO app.user_properties (user_id, fastnum, relation) SELECT user_id, f, 'owner' FROM app.users, unnest(ARRAY['9300001', '9300002']) f",
  );
});
after(async () => {
  await db?.end();
});

test("the job skips without the house price index", async (t) => {
  if (!db) return t.skip("no database");
  const r = await runJob(valuationModelJob, { trigger: "manual" }, db);
  assert.equal(r.status, "skipped");
  assert.equal(await latestModel(db), null);
});

test("a trained model is stored, read back and pruned to the newest three", async (t) => {
  if (!db) return t.skip("no database");
  const index = { apartment: flat, house: flat };
  const first = await trainAndStore(
    { db, runId: null },
    index,
    "2026-12-01",
    training(),
    PARAMS,
  );
  assert.ok(first.id);
  assert.ok(first.trees >= 1 && first.validationMdape! < 5);
  const stored = await latestModel(db);
  assert.equal(stored?.id, first.id);
  assert.equal(stored?.trainedOn, "2026-12-01");
  assert.deepEqual(Object.keys(stored!.model.postcodes).sort(), ["108", "200"]);
  // A dry run trains but stores nothing.
  const dry = await trainAndStore(
    { db, dryRun: true },
    index,
    "2026-12-02",
    training(),
    PARAMS,
  );
  assert.equal(dry.id, null);
  for (const day of ["2026-12-03", "2026-12-04", TODAY])
    await trainAndStore({ db }, index, day, training(), PARAMS);
  const kept = await db.query<{ trained_on: string }>(
    "SELECT trained_on::text FROM analytics.valuation_models ORDER BY trained_on",
  );
  assert.deepEqual(
    kept.rows.map((r) => r.trained_on),
    ["2026-12-03", "2026-12-04", TODAY],
  );
  assert.equal((await latestModel(db))?.trainedOn, TODAY);
  // The website role may read the models.
  const g = await db
    .query(
      "SELECT has_table_privilege('fasteign_web', 'analytics.valuation_models', 'SELECT') AS ok",
    )
    .catch(() => null);
  if (g) assert.equal(g.rows[0].ok, true);
});

test("the daily job skips while the newest model is younger than a week", async (t) => {
  if (!db) return t.skip("no database");
  await db.query(
    `INSERT INTO core.index_values (series_code, period, value)
     SELECT s, make_date(y, m, 1), 100 FROM unnest(ARRAY['house_price_capital_multi', 'house_price_capital_single']) s,
       generate_series(2018, 2026) y, generate_series(1, 12) m`,
  );
  // The newest model is dated today (the test's clock is the real date, so
  // move it to now).
  await db.query(
    "UPDATE analytics.valuation_models SET trained_on = current_date WHERE trained_on = $1",
    [TODAY],
  );
  const r = await runJob(valuationModelJob, { trigger: "manual" }, db);
  assert.equal(r.status, "skipped");
  await db.query(
    "UPDATE analytics.valuation_models SET trained_on = $1 WHERE trained_on = current_date",
    [TODAY],
  );
});

test("stored valuations blend the comparables with the newest model", async (t) => {
  if (!db) return t.skip("no database");
  const c = await refreshValuations(
    { db, runId: 0, dryRun: false, throwIfAborted: () => {} },
    { today: TODAY, sales: comparables },
  );
  // 9300001 in 108: blended. 9300002 in 105: no comparables there.
  assert.equal(c.blended, 1);
  const rows = await db.query<{
    fastnum: string;
    model: string;
    central: string;
    inputs: Record<
      | "comparables"
      | "comparables_low"
      | "comparables_high"
      | "trees"
      | "trees_low"
      | "trees_high"
      | "model_id"
      | "weight",
      number
    >;
  }>(
    "SELECT fastnum, model, central, inputs FROM analytics.property_valuations WHERE available ORDER BY fastnum",
  );
  assert.equal(rows.rows.length, 1);
  const v = rows.rows[0];
  assert.equal(v.fastnum, "9300001");
  assert.equal(v.model, "ensemble-v3");
  const model = await latestModel(db);
  assert.equal(v.inputs.model_id, model!.id);
  const w = v.inputs.weight;
  assert.equal(w, COMPARABLES_WEIGHT);
  const geo = v.inputs.comparables ** w * v.inputs.trees ** (1 - w);
  assert.ok(Math.abs(Number(v.central) - geo) <= 2, `${v.central} vs ${geo}`);
  // Both parts are stored with their bands (D38).
  const i = v.inputs;
  assert.ok(
    i.comparables_low < i.comparables && i.comparables < i.comparables_high,
  );
  assert.ok(i.trees_low < i.trees && i.trees < i.trees_high);
  // Without a model the same unit gets the comparables alone.
  const alone = await refreshValuations(
    { db, runId: 0, dryRun: true, throwIfAborted: () => {} },
    { today: TODAY, sales: comparables, model: null },
  );
  assert.equal(alone.blended, 0);
});
