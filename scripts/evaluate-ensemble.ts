/**
 * §8.3: the site's estimate (D36, D37, D42) — the comparable-sales estimator
 * combined with the random forest — against its parts and the earlier
 * versions. Never imported by application code. Formerly
 * scripts/evaluate-gbm.ts (data/evaluation/gbm.json).
 *
 * Same rolling-origin design and test sales as
 * scripts/backtest-time-adjustment.ts: for each of the last 8 complete
 * quarters, models see only sales registered before the quarter started
 * (no future data, the predicted sale is never in training) and value every
 * sale in the quarter.
 *
 * - baseline: lib/analytics estimate, 24-month lookback, Hagstofa index time
 *   adjustment (comparables-v1-index, D9).
 * - comparables: the same with the fasteignamat adjustment (D42): each
 *   comparable's kr./m² moved by how the subject's assessment compares with
 *   its own (lib/valuation/assessment.ts assessmentAdjuster). In use.
 * - forest_v1: the random forest of D37 (seven features: log area, rooms,
 *   construction year, house/flat, coordinates, the postcode's smoothed
 *   mean; 100 trees, ≥ 5 sales per leaf, half the features per split).
 * - forest: forest-v2 (D42): the assessed forest when the sale's
 *   fasteignamat at registration can be placed (target: deflated log kr./m²
 *   minus the assessment's; extra features the assessment and the floor),
 *   forest_v1 otherwise. In use.
 * - ensemble_v2: 50/50 geometric mean of baseline and forest_v1 (D37–D38).
 * - ensemble: blendEstimate, the comparables (with the adjustment) and the
 *   forest weighted COMPARABLES_WEIGHT / 1 − COMPARABLES_WEIGHT (D42). In
 *   use; `weights` shows the other shares tried.
 * - ensemble_plain: the same weights with baseline and forest_v1, what the
 *   site gives a unit whose fasteignamat it does not know.
 *
 * Bands are per property type since D42 (forest.ts bandsOf).
 *
 * Bands: the forests' 10th–90th percentile of residuals on the last 6
 * months of each training window; the comparables' weighted 10th–90th
 * percentile; combinations combine the bands the same way as the centre.
 * The forests, their training, the adjustment and the combination are the
 * production code (lib/valuation/forest.ts, assessment.ts, blend.ts), so
 * these numbers describe what the site shows; /verdmat shows the in-use rows.
 *
 * Needs DATABASE_URL with core.index_values (job hagstofa_indices). Writes
 * data/evaluation/ensemble.json.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { estimate, shiftMonths, type TimeIndex } from "../lib/analytics";
import { closePool, getPool } from "../lib/db/pool";
import type { Sale } from "../lib/types";
import {
  assessmentAdjuster,
  COMPARABLE_ASSESSMENT_WEIGHT,
  floorFromUnitCode,
  saleAssessment,
} from "../lib/valuation/assessment";
import {
  blendEstimate,
  combine,
  COMPARABLES_WEIGHT,
} from "../lib/valuation/blend";
import {
  FOREST_PARAMS,
  forestValue,
  trainForest,
  type ForestSale,
} from "../lib/valuation/forest";
import { accuracy, type Outcome } from "../lib/valuation-accuracy";

async function loadIndex(series: string): Promise<TimeIndex> {
  const r = await getPool().query<{ period: string; value: number }>(
    "SELECT to_char(period, 'YYYY-MM') AS period, value FROM core.index_values WHERE series_code = $1",
    [series],
  );
  if (!r.rowCount)
    throw Error(`No values for ${series}; run the hagstofa_indices job first`);
  return new Map(r.rows.map((x) => [x.period, Number(x.value)]));
}

const MODELS = [
  "baseline",
  "comparables",
  "forest_v1",
  "forest",
  "ensemble_v2",
  "ensemble",
  "ensemble_plain",
] as const;
// Comparables' shares of the combination tried (D42 chose COMPARABLES_WEIGHT).
const WEIGHTS = [0, 0.1, 0.25, 0.35, 0.5] as const;
const weightKey = (w: number) => `w${Math.round(w * 100)}`;
const KEYS = [...MODELS, ...WEIGHTS.map(weightKey)];

type Row = Outcome & {
  model: string;
  type: string;
  quarter: string;
  postcode: string;
  assessed: boolean;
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
    .map((s) => ({
      ...s,
      usable: true,
      point: s.coordinates
        ? { lon: s.coordinates[0], lat: s.coordinates[1] }
        : null,
      assessment: saleAssessment(s),
      floor: floorFromUnitCode(s.unitCode),
    }));
  const latest = rows.reduce((a, s) => (s.date > a ? s.date : a), "");
  const month = Number(latest.slice(5, 7));
  const end = `${latest.slice(0, 4)}-${String(month - ((month - 1) % 3)).padStart(2, "0")}-01`;
  const quarters: string[] = [];
  for (let i = 8; i >= 1; i--) quarters.push(shiftMonths(end, -3 * i));

  const results: Row[] = [];
  const forests: Record<string, object> = {};
  for (const [qi, start] of quarters.entries()) {
    const stop = shiftMonths(start, 3);
    const known = rows.filter(
      (s) => s.registered && s.registered < start && !s.reasons.length,
    );
    const test = rows.filter((s) => s.date >= start && s.date < stop);
    const forest = trainForest(
      known as ForestSale[],
      indices,
      start,
      FOREST_PARAMS,
      1000 + qi,
    );
    forests[start.slice(0, 7)] = {
      nodes: forest.info.nodes,
      validationMdape: forest.info.validationMdape,
      band: forest.model.band,
      assessed: forest.info.assessed,
      assessedBand: forest.model.assessed?.band ?? null,
      levels: forest.model.assessed?.levels ?? null,
    };
    const stored = { id: 0, trainedOn: start, model: forest.model };
    const levels = forest.model.assessed?.levels;

    for (const s of test) {
      const type = s.type as "apartment" | "house";
      const timeIndex = indices[type];
      const subject = {
        propertyId: s.propertyId,
        postcode: s.postcode,
        type,
        area: s.area,
        rooms: s.rooms!,
        built: s.built!,
        assessment: s.assessment,
        floor: s.floor,
      };
      const plainSubject = { ...subject, assessment: null, floor: null };
      const adjuster = levels
        ? assessmentAdjuster(levels, timeIndex, subject)
        : null;
      const b = estimate(known, subject, s.date, { timeIndex });
      const c = estimate(known, subject, s.date, {
        timeIndex,
        assessmentFactor: adjuster ?? undefined,
      });
      const f1 = forestValue(
        forest.model,
        plainSubject,
        s.point,
        timeIndex,
        s.date,
      );
      const f = forestValue(forest.model, subject, s.point, timeIndex, s.date);
      const e = blendEstimate(c, subject, {
        model: stored,
        timeIndex,
        point: s.point,
        asOf: s.date,
      });
      const common = {
        actual: s.price,
        type: s.type,
        quarter: start.slice(0, 7),
        postcode: s.postcode,
        assessed: Boolean(f?.assessed),
      };
      const band = (
        v: { central: number; low: number; high: number } | null,
      ) =>
        v
          ? { central: v.central, low: v.low, high: v.high }
          : { central: null, low: null, high: null };
      const pair = (
        a: { central: number; low: number; high: number } | null,
        z: { central: number; low: number; high: number } | null,
        w: number,
      ) =>
        a && z
          ? {
              central: combine(a.central, z.central, w),
              low: combine(a.low, z.low, w),
              high: combine(a.high, z.high, w),
            }
          : null;
      const bb = b.available ? b : null,
        cc = c.available ? c : null;
      results.push({ ...common, model: "baseline", ...band(bb) });
      results.push({ ...common, model: "comparables", ...band(cc) });
      results.push({ ...common, model: "forest_v1", ...band(f1) });
      results.push({ ...common, model: "forest", ...band(f) });
      results.push({
        ...common,
        model: "ensemble_v2",
        ...band(pair(bb, f1, 0.5)),
      });
      results.push({
        ...common,
        model: "ensemble",
        ...band(e.blend && e.available ? e : null),
      });
      // What the site gives a unit whose fasteignamat it does not know: the
      // comparables unadjusted and the plain forest, same weight (/verdmat
      // shows these numbers then).
      results.push({
        ...common,
        model: "ensemble_plain",
        ...band(pair(bb, f1, COMPARABLES_WEIGHT)),
      });
      for (const w of WEIGHTS)
        results.push({
          ...common,
          model: weightKey(w),
          ...band(pair(cc, f, w)),
        });
    }
    console.error(
      `${start}: ${forest.info.sales} training (${forest.info.assessed?.sales ?? 0} assessed), ${test.length} test`,
    );
  }

  // Paired: only sales every model valued (results come in groups, one
  // per model and sale), so the numbers compare.
  const paired: Row[] = [];
  const k = KEYS.length;
  for (let i = 0; i < results.length; i += k) {
    const g = results.slice(i, i + k);
    if (g.every((r) => r.central !== null)) paired.push(...g);
  }
  const by = (field?: "type" | "quarter" | "postcode") =>
    field
      ? Object.fromEntries(
          [...new Set(paired.map((r) => r[field]))]
            .sort()
            .map((key) => [
              key,
              Object.fromEntries(
                MODELS.map((m) => [
                  m,
                  accuracy(
                    paired.filter((r) => r.model === m && r[field] === key),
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
          MODELS.map((m) => [m, accuracy(paired.filter((r) => r.model === m))]),
        );
  const output = {
    generatedAt: new Date().toISOString(),
    method:
      "Rolling origin, 8 quarters; training = sales registered before each quarter (60-month window for the forest); no future data, predicted sale never in training",
    params: {
      forest: FOREST_PARAMS,
      comparablesWeight: COMPARABLES_WEIGHT,
      comparableAssessmentWeight: COMPARABLE_ASSESSMENT_WEIGHT,
    },
    forests,
    tested: results.length / k,
    quarters: quarters.map((q) => q.slice(0, 7)),
    unpaired: Object.fromEntries(
      MODELS.map((m) => [m, accuracy(results.filter((r) => r.model === m))]),
    ) as Record<(typeof MODELS)[number], ReturnType<typeof accuracy>>,
    paired: { n: paired.length / k, ...by() },
    weights: Object.fromEntries(
      WEIGHTS.map((w) => [
        String(w),
        accuracy(paired.filter((r) => r.model === weightKey(w))),
      ]),
    ),
    // Sales the assessed forest valued, and the rest (forest_v1 values them).
    byAssessed: Object.fromEntries(
      [true, false].map((a) => [
        a ? "assessed" : "plain",
        Object.fromEntries(
          MODELS.map((m) => [
            m,
            accuracy(paired.filter((r) => r.model === m && r.assessed === a)),
          ]),
        ),
      ]),
    ),
    byType: by("type"),
    byQuarter: by("quarter"),
    byPostcode: by("postcode"),
    limitations: [
      "Present-day revised Kaupskrá and index, not the data as known at each date.",
      "One fixed set of hyperparameters (not tuned on test quarters); bands from the last 6 months of each training window.",
      "The test sale's fasteignamat is the one in effect at its registration, as the register shows it; a valuation uses the unit's current one.",
      "No condition, renovation or view features beyond what the fasteignamat carries.",
      "The forest values only postcodes it had training sales in; elsewhere the estimate is the comparables alone.",
    ],
  };
  await mkdir("data/evaluation", { recursive: true });
  await writeFile(
    "data/evaluation/ensemble.json",
    JSON.stringify(output, null, 2) + "\n",
  );
  const brief = (a: ReturnType<typeof accuracy>) =>
    `${a.medianAbsolutePercentageError?.toFixed(2)} % · ${((a.within10Percent ?? 0) * 100).toFixed(1)} % ≤10 · band ${((a.bandCoverage ?? 0) * 100).toFixed(1)} % (width ${((a.medianBandWidth ?? 0) * 100).toFixed(1)} %)`;
  console.log(`paired ${output.paired.n} of ${output.tested}`);
  for (const m of MODELS)
    console.log(
      m.padEnd(12),
      brief(output.paired[m] as ReturnType<typeof accuracy>),
    );
  for (const [w, a] of Object.entries(output.weights))
    console.log(`weight ${w}`.padEnd(12), brief(a));
  for (const [q, m] of Object.entries(output.byQuarter))
    console.log(
      q,
      MODELS.map(
        (x) =>
          `${x}=${(m as Record<string, ReturnType<typeof accuracy>>)[x].medianAbsolutePercentageError?.toFixed(2)}`,
      ).join(" "),
    );
  for (const [t, m] of Object.entries(output.byType))
    console.log(
      t,
      MODELS.map(
        (x) =>
          `${x}=${(m as Record<string, ReturnType<typeof accuracy>>)[x].medianAbsolutePercentageError?.toFixed(2)}`,
      ).join(" "),
    );
  await closePool();
}
main().catch(async (e) => {
  console.error(e);
  await closePool().catch(() => {});
  process.exitCode = 1;
});
