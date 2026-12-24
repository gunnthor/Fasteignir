// Worker job valuation_model_train (D36, D37): trains the random forest of
// the valuation ensemble (lib/valuation/forest.ts) on the Kaupskrá rows in
// the database and stores it in analytics.valuation_models
// (lib/valuation/model-store.ts). Runs in the daily schedule before
// valuations_refresh, and trains when the newest model is a week old.
import type pg from "pg";
import type { TimeIndex } from "../analytics";
import type { Job } from "../etl/runner";
import { floorFromUnitCode, saleAssessment } from "./assessment";
import {
  FOREST_PARAMS,
  trainForest,
  type ForestParams,
  type ForestSale,
} from "./forest";
import { loadSales, timeIndexes } from "./jobs";
import { KEEP_MODELS, MODEL_TREES, RETRAIN_DAYS } from "./model-store";

// The staðfang points of the sales' addresses (Staðfangaskrá), by heinum.
export async function addressPoints(db: pg.Pool, sales: { heinum: string }[]) {
  const heinums = [...new Set(sales.map((s) => s.heinum).filter(Boolean))];
  const points = new Map<string, { lon: number; lat: number }>();
  if (heinums.length) {
    const r = await db.query<{ heinum: string; lon: number; lat: number }>(
      `SELECT heinum, ST_X(geom) AS lon, ST_Y(geom) AS lat FROM core.addresses
       WHERE geom IS NOT NULL AND heinum = ANY($1::text[])`,
      [heinums],
    );
    for (const p of r.rows) points.set(p.heinum, { lon: p.lon, lat: p.lat });
  }
  return points;
}

// Cleaned Kaupskrá sales with the staðfang's point, for training: usable
// residential flats and houses in the capital area with size, rooms and
// construction year (the sales the comparables use, D2), with the
// fasteignamat at registration and the floor (D42).
export async function trainingSales(
  db: pg.Pool,
  today: string,
): Promise<ForestSale[]> {
  const sales = (await loadSales(db, today)).filter(
    (s) =>
      s.usable &&
      s.capital &&
      s.residential &&
      (s.type === "apartment" || s.type === "house") &&
      s.area > 0 &&
      s.rooms &&
      s.built &&
      s.ppm > 0,
  );
  const points = await addressPoints(db, sales);
  return sales.map((s) => ({
    date: s.date,
    postcode: s.postcode,
    type: s.type,
    area: s.area,
    rooms: s.rooms,
    built: s.built,
    ppm: s.ppm,
    point: points.get(s.heinum) ?? null,
    assessment: saleAssessment(s),
    floor: floorFromUnitCode(s.unitCode),
  }));
}

export async function trainAndStore(
  ctx: {
    db: pg.Pool;
    runId?: number | null;
    dryRun?: boolean;
  },
  index: { apartment?: TimeIndex; house?: TimeIndex },
  today: string,
  sales?: ForestSale[],
  params: ForestParams = FOREST_PARAMS,
) {
  const rows = sales ?? (await trainingSales(ctx.db, today));
  const started = Date.now();
  const { model, info } = trainForest(rows, index, today, params);
  const result = {
    ...info,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    band: model.band,
    assessedBand: model.assessed?.band ?? null,
    bands: model.bands ?? null,
    assessedBands: model.assessed?.bands ?? null,
    postcodes: Object.keys(model.postcodes).length,
  };
  if (ctx.dryRun) return { id: null, ...result };
  const r = await ctx.db.query<{ model_id: string }>(
    `INSERT INTO analytics.valuation_models (name, trained_on, sales, trees, validation_sales,
       validation_mdape, band_low, band_high, params, info, model, run_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING model_id`,
    [
      MODEL_TREES,
      today,
      info.sales,
      info.trees,
      info.validationSales,
      info.validationMdape,
      model.band[0],
      model.band[1],
      JSON.stringify(params),
      JSON.stringify(result),
      JSON.stringify(model),
      ctx.runId || null,
    ],
  );
  await ctx.db.query(
    `DELETE FROM analytics.valuation_models WHERE name = $1 AND model_id NOT IN (
       SELECT model_id FROM analytics.valuation_models WHERE name = $1
       ORDER BY trained_on DESC, model_id DESC LIMIT $2)`,
    [MODEL_TREES, KEEP_MODELS],
  );
  return { id: Number(r.rows[0].model_id), ...result };
}

export const valuationModelJob: Job = {
  name: "valuation_model_train",
  description:
    "Verðmatslíkan: þjálfar slembiskóg ákvörðunartrjáa á kaupskrá síðustu fimm ára, með og án fasteignamats, fyrir samsetta verðmatið (vikulega; D36, D37, D42).",
  frequency: "daily",
  runOrder: 44,
  async run(ctx) {
    const today = new Date().toISOString().slice(0, 10);
    const latest = await ctx.db.query<{ trained_on: string }>(
      "SELECT trained_on::text FROM analytics.valuation_models WHERE name = $1 ORDER BY trained_on DESC LIMIT 1",
      [MODEL_TREES],
    );
    const last = latest.rows[0]?.trained_on;
    const age = last
      ? (Date.parse(today) - Date.parse(last)) / 86_400_000
      : null;
    if (age !== null && age < RETRAIN_DAYS && ctx.params.force !== true)
      return {
        status: "skipped",
        message: `Líkan frá ${last} er nýlegt (endurþjálfað á ${RETRAIN_DAYS} daga fresti)`,
      };
    const index = await timeIndexes(ctx.db);
    if (!index.apartment || !index.house)
      return {
        status: "skipped",
        message: "Vísitölur íbúðaverðs vantar (hagstofa_indices)",
      };
    ctx.throwIfAborted();
    const result = await trainAndStore(ctx, index, today);
    ctx.counts.extracted = result.sales;
    ctx.counts.inserted = result.id ? 1 : 0;
    ctx.summary.model = result;
  },
};
