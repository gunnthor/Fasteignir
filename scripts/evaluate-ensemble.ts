/**
 * §8.3: the site's estimate (D36, D37) — the comparable-sales estimator
 * combined with trained trees — against its parts. Never imported by
 * application code. Formerly scripts/evaluate-gbm.ts (data/evaluation/gbm.json).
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
 *   0.8, L2 1, at least 40 sales per leaf; D36). Features: log area, rooms,
 *   construction year, house/flat, coordinates (postcode centre when
 *   missing) and the postcode's smoothed mean (training sales only). The
 *   number of trees is chosen on the last 6 months of each training window
 *   (time-based validation), then the model is refit on the whole window.
 *   Prediction: tree output plus the log index of the latest month published
 *   by the sale date (two months back), times the area. Band: the 10th and
 *   90th percentile of the validation residuals.
 * - forest: random forest on the same rows and features (100 trees on
 *   bootstrap samples, ≥ 5 sales per leaf, half the features tried per
 *   split; D37), band likewise.
 * - ensemble_gbm: geometric mean of baseline and gbm (in use D36–D37).
 * - ensemble: geometric mean of baseline and forest (in use since D37).
 *
 * The trees, their training and the ensemble are the production code
 * (lib/valuation/gbm.ts, forest.ts, blend.ts), so these numbers describe
 * what the site shows; /verdmat shows the ensemble's.
 *
 * Needs DATABASE_URL with core.index_values (job hagstofa_indices). Writes
 * data/evaluation/ensemble.json.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { estimate, shiftMonths, type TimeIndex } from "../lib/analytics";
import { closePool, getPool } from "../lib/db/pool";
import type { Sale } from "../lib/types";
import { blendEstimate } from "../lib/valuation/blend";
import {
  FOREST_PARAMS,
  forestValue,
  trainForest,
} from "../lib/valuation/forest";
import {
  ensemble,
  GBM_PARAMS,
  gbmValue,
  trainModel,
} from "../lib/valuation/gbm";
import { accuracy, type Outcome } from "../lib/valuation-accuracy";

const PARAMS = GBM_PARAMS;

async function loadIndex(series: string): Promise<TimeIndex> {
  const r = await getPool().query<{ period: string; value: number }>(
    "SELECT to_char(period, 'YYYY-MM') AS period, value FROM core.index_values WHERE series_code = $1",
    [series],
  );
  if (!r.rowCount)
    throw Error(`No values for ${series}; run the hagstofa_indices job first`);
  return new Map(r.rows.map((x) => [x.period, Number(x.value)]));
}

type Row = Outcome & {
  model: (typeof MODELS)[number];
  type: string;
  quarter: string;
  postcode: string;
};

const MODELS = [
  "baseline",
  "gbm",
  "forest",
  "ensemble_gbm",
  "ensemble",
] as const;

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
  const forests: Record<string, object> = {};
  for (const [qi, start] of quarters.entries()) {
    const stop = shiftMonths(start, 3);
    const known = rows.filter(
      (s) => s.registered && s.registered < start && !s.reasons.length,
    );
    const test = rows.filter((s) => s.date >= start && s.date < stop);
    // The production training (lib/valuation/gbm.ts trainModel): 60-month
    // window, tree count and band from the last 6 months before the quarter.
    const { model, info } = trainModel(
      known.map((s) => ({
        ...s,
        point: s.coordinates
          ? { lon: s.coordinates[0], lat: s.coordinates[1] }
          : null,
      })),
      indices,
      start,
      PARAMS,
      1000 + qi,
    );
    chosenTrees[start.slice(0, 7)] = info.trees;
    const forest = trainForest(
      known.map((s) => ({
        ...s,
        point: s.coordinates
          ? { lon: s.coordinates[0], lat: s.coordinates[1] }
          : null,
      })),
      indices,
      start,
      FOREST_PARAMS,
      1000 + qi,
    );
    forests[start.slice(0, 7)] = {
      nodes: forest.info.nodes,
      validationMdape: forest.info.validationMdape,
      band: forest.model.band,
    };
    const stored = { id: 0, trainedOn: start, model: forest.model };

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
      const point = s.coordinates
        ? { lon: s.coordinates[0], lat: s.coordinates[1] }
        : null;
      const b = estimate(known, subject, s.date, {
        timeIndex: indices[type],
      });
      // The site's code paths: forestValue alone, blendEstimate for the
      // ensemble (with the stored forest).
      const g = gbmValue(model, subject, point, indices[type], s.date);
      const f = forestValue(
        forest.model,
        subject,
        point,
        indices[type],
        s.date,
      );
      const e = blendEstimate(b, subject, {
        model: stored,
        timeIndex: indices[type],
        point,
        asOf: s.date,
      });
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
        central: g?.central ?? null,
        low: g?.low ?? null,
        high: g?.high ?? null,
      });
      results.push({
        ...common,
        model: "forest",
        central: f?.central ?? null,
        low: f?.low ?? null,
        high: f?.high ?? null,
      });
      const eg = b.available && g ? ensemble(b, g, s.area) : null;
      results.push({
        ...common,
        model: "ensemble_gbm",
        central: eg?.central ?? null,
        low: eg?.low ?? null,
        high: eg?.high ?? null,
      });
      results.push({
        ...common,
        model: "ensemble",
        central: e.blend && e.available ? e.central : null,
        low: e.blend && e.available ? e.low : null,
        high: e.blend && e.available ? e.high : null,
      });
    }
    console.error(
      `${start}: ${info.sales} training, ${test.length} test, ${info.trees} boosted trees, forest ${forest.info.nodes} nodes`,
    );
  }

  // Paired: only sales every model valued (results come in groups, one
  // per model and sale), so the numbers compare.
  const paired: Row[] = [];
  const k = MODELS.length;
  for (let i = 0; i < results.length; i += k) {
    const g = results.slice(i, i + k);
    if (g.every((r) => r.central !== null)) paired.push(...g);
  }
  const models = MODELS;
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
    params: { gbm: PARAMS, forest: FOREST_PARAMS },
    chosenTrees,
    forests,
    tested: results.length / k,
    quarters: quarters.map((q) => q.slice(0, 7)),
    unpaired: Object.fromEntries(
      MODELS.map((m) => [m, accuracy(results.filter((r) => r.model === m))]),
    ) as Record<(typeof MODELS)[number], ReturnType<typeof accuracy>>,
    paired: { n: paired.length / k, ...by() },
    byType: by("type"),
    byQuarter: by("quarter"),
    byPostcode: by("postcode"),
    limitations: [
      "Present-day revised Kaupskrá and index, not the data as known at each date.",
      "One fixed set of hyperparameters (not tuned on test quarters); only the number of trees is chosen on a time-based validation split inside each training window.",
      "No condition, renovation, floor or view features: neither model sees them.",
      "LightGBM, CatBoost and scikit-learn's random forest are compared on the same rows by scripts/evaluate-ml.ts (data/evaluation/ml-models.json, D37); the site's forest and boosted trees are plain TypeScript.",
      "The trees value only postcodes they had training sales in; elsewhere the ensemble is the comparables alone.",
    ],
  };
  await mkdir("data/evaluation", { recursive: true });
  await writeFile(
    "data/evaluation/ensemble.json",
    JSON.stringify(output, null, 2) + "\n",
  );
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
