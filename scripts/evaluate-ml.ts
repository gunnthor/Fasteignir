/**
 * §8.3: random forest, LightGBM and CatBoost against the site's own boosted
 * trees (lib/valuation/gbm.ts) and the comparables, on the same rolling-origin
 * backtest as scripts/evaluate-gbm.ts. Never imported by application code.
 *
 *   node --env-file-if-exists=.env.local --import tsx scripts/evaluate-ml.ts export
 *   .venv-ml/Scripts/python scripts/ml/compare_models.py     (POSIX: .venv-ml/bin/python)
 *   node --env-file-if-exists=.env.local --import tsx scripts/evaluate-ml.ts report
 *   node --env-file-if-exists=.env.local --import tsx scripts/evaluate-ml.ts tune
 *
 * `export` writes, for each of the last 8 complete quarters, the exact
 * training rows of the site's trees (lib/valuation/gbm.ts trainingFrame:
 * 60-month window of sales registered before the quarter, deflated log
 * kr./m², the same seven features, fit/validation split 6 months before the
 * quarter) and the quarter's sales, to data/evaluation/ml/ (not committed:
 * regenerated). It also values the test sales with the comparables and the
 * site's trees. The Python script trains the other learners on those rows
 * with the same protocol: iterations (boosting) chosen on the validation
 * months, band = 10th/90th percentile of validation residuals, refit on the
 * whole window. `report` pairs everything and writes
 * data/evaluation/ml-models.json (shown on /kerfisstjorn/verdmat).
 *
 * Needs DATABASE_URL with core.index_values (job hagstofa_indices), and for
 * the Python step the packages in scripts/ml/requirements.txt.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { estimate, shiftMonths, type TimeIndex } from "../lib/analytics";
import { closePool, getPool } from "../lib/db/pool";
import type { Sale } from "../lib/types";
import {
  ensemble,
  FEATURES,
  featureVector,
  GBM_PARAMS,
  gbmValue,
  trainingFrame,
  trainModel,
  valuationLevel,
  type TrainingSale,
} from "../lib/valuation/gbm";
import { accuracy, type Outcome } from "../lib/valuation-accuracy";

const DIR = "data/evaluation/ml";
const PARAMS = GBM_PARAMS;

type Band = { central: number; low: number; high: number };
type TestSale = {
  id: string;
  actual: number;
  area: number;
  type: string;
  quarter: string;
  postcode: string;
  baseline: Band | null;
  gbm: Band | null;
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

const csvCell = (v: string | number | null) =>
  v === null ? "" : typeof v === "number" ? String(v) : v;

// The sales, indices and quarters of scripts/evaluate-gbm.ts.
async function backtestData() {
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
  // Per quarter: sales registered before it (training), and its sales (test).
  const split = (start: string) => {
    const knownSales = rows.filter(
      (s) => s.registered && s.registered < start && !s.reasons.length,
    );
    const known: TrainingSale[] = knownSales.map((s) => ({
      ...s,
      point: s.coordinates
        ? { lon: s.coordinates[0], lat: s.coordinates[1] }
        : null,
    }));
    const stop = shiftMonths(start, 3);
    const test = rows.filter((s) => s.date >= start && s.date < stop);
    return { knownSales, known, test };
  };
  return { indices, quarters, split };
}

async function exportData() {
  const { indices, quarters, split } = await backtestData();
  // Start clean: predictions from an earlier export no longer match.
  await rm(DIR, { recursive: true, force: true });
  await mkdir(DIR, { recursive: true });
  const tests: TestSale[] = [];
  const quarterInfo: Record<string, object> = {};
  for (const [qi, start] of quarters.entries()) {
    const q = start.slice(0, 7);
    const { knownSales, known, test } = split(start);
    const frame = trainingFrame(known, indices, start, PARAMS);
    const { model, info } = trainModel(
      known,
      indices,
      start,
      PARAMS,
      1000 + qi,
    );

    const header = [
      "split",
      "id",
      ...FEATURES,
      "postcode",
      "y",
      "area",
      "log_level",
    ];
    const lines = [header.join(",")];
    for (const [split, set] of [
      ["fit", frame.fitRows],
      ["val", frame.valRows],
    ] as const)
      for (const [i, r] of set.entries())
        lines.push(
          [
            split,
            `${split}${i}`,
            ...frame.x(r.s),
            r.s.postcode,
            r.y,
            r.s.area,
            null,
          ]
            .map(csvCell)
            .join(","),
        );

    let valued = 0;
    for (const [i, s] of test.entries()) {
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
      const id = `${q}-${i}`;
      const b = estimate(knownSales, subject, s.date, {
        timeIndex: indices[type],
      });
      const g = gbmValue(model, subject, point, indices[type], s.date);
      const level = valuationLevel(indices[type], s.date);
      tests.push({
        id,
        actual: s.price,
        area: s.area,
        type: s.type,
        quarter: q,
        postcode: s.postcode,
        baseline: b.available
          ? { central: b.central, low: b.low, high: b.high }
          : null,
        gbm: g,
      });
      // Other learners value exactly the sales the site's trees value
      // (a postcode seen in training and a published index level).
      if (!g || !level) continue;
      valued++;
      lines.push(
        [
          "test",
          id,
          ...featureVector(model, subject, point),
          s.postcode,
          null,
          s.area,
          Math.log(level),
        ]
          .map(csvCell)
          .join(","),
      );
    }
    await writeFile(`${DIR}/quarter-${q}.csv`, lines.join("\n") + "\n");
    quarterInfo[q] = {
      fit: frame.fitRows.length,
      validation: frame.valRows.length,
      test: test.length,
      valuedByTrees: valued,
      gbmTrees: info.trees,
      seed: 1000 + qi,
    };
    console.error(
      `${q}: ${frame.fitRows.length} fit, ${frame.valRows.length} validation, ${test.length} test (${valued} for the learners), site trees ${info.trees}`,
    );
  }
  await writeFile(
    `${DIR}/test.json`,
    JSON.stringify({
      quarters: quarters.map((q) => q.slice(0, 7)),
      features: FEATURES,
      quarterInfo,
      tests,
    }),
  );
}

// --- Report ----------------------------------------------------------------

const LEARNERS = [
  "lightgbm",
  "catboost",
  "catboost_postcode",
  "random_forest",
] as const;
type Learner = (typeof LEARNERS)[number];

async function report() {
  const { quarters, quarterInfo, tests } = JSON.parse(
    await readFile(`${DIR}/test.json`, "utf8"),
  ) as {
    quarters: string[];
    quarterInfo: Record<string, object>;
    tests: TestSale[];
  };
  const python = JSON.parse(
    await readFile(`${DIR}/python-info.json`, "utf8"),
  ) as {
    versions: Record<string, string>;
    params: Record<string, object>;
    quarters: Record<string, Record<string, object>>;
  };
  const predictions = new Map<string, Partial<Record<Learner, Band>>>();
  for (const q of quarters) {
    const text = await readFile(`${DIR}/predictions-${q}.csv`, "utf8");
    const [head, ...body] = text.trim().split(/\r?\n/);
    const cols = head.split(",");
    const at = (name: string) => cols.indexOf(name);
    for (const line of body) {
      const c = line.split(",");
      const id = c[at("id")];
      const learner = c[at("model")] as Learner;
      const p = predictions.get(id) ?? {};
      p[learner] = {
        central: Number(c[at("central")]),
        low: Number(c[at("low")]),
        high: Number(c[at("high")]),
      };
      predictions.set(id, p);
    }
  }

  const MODELS = [
    "baseline",
    "gbm",
    ...LEARNERS,
    "ensemble",
    ...LEARNERS.map((l) => `ensemble_${l}` as const),
  ] as const;
  type Model = (typeof MODELS)[number];
  type Row = Outcome & { model: Model; quarter: string; type: string };
  const results: Row[][] = tests.map((t) => {
    const p = predictions.get(t.id) ?? {};
    const value = (m: Model): Band | null => {
      if (m === "baseline") return t.baseline;
      if (m === "gbm") return t.gbm;
      if (m === "ensemble")
        return t.baseline && t.gbm ? ensemble(t.baseline, t.gbm, t.area) : null;
      if (m.startsWith("ensemble_")) {
        const l = p[m.slice("ensemble_".length) as Learner];
        return t.baseline && l ? ensemble(t.baseline, l, t.area) : null;
      }
      return p[m as Learner] ?? null;
    };
    return MODELS.map((m) => {
      const v = value(m);
      return {
        model: m,
        quarter: t.quarter,
        type: t.type,
        actual: t.actual,
        central: v?.central ?? null,
        low: v?.low ?? null,
        high: v?.high ?? null,
      };
    });
  });
  const paired = results.filter((g) => g.every((r) => r.central !== null));
  const flat = paired.flat();
  const table = (rows: Row[]) =>
    Object.fromEntries(
      MODELS.map((m) => [m, accuracy(rows.filter((r) => r.model === m))]),
    ) as Record<Model, ReturnType<typeof accuracy>>;
  const overall = table(flat);
  const byQuarter = Object.fromEntries(
    quarters.map((q) => [q, table(flat.filter((r) => r.quarter === q))]),
  );
  const byType = Object.fromEntries(
    ["apartment", "house"].map((t) => [
      t,
      table(flat.filter((r) => r.type === t)),
    ]),
  );
  const mdape = (m: Model, q: string) =>
    byQuarter[q][m].medianAbsolutePercentageError ?? Infinity;
  // In how many quarters each model beat the comparables, and the site's
  // ensemble (lower median error).
  const quarterWins = Object.fromEntries(
    MODELS.map((m) => [
      m,
      {
        beatsBaseline: quarters.filter(
          (q) => mdape(m, q) < mdape("baseline", q),
        ).length,
        beatsSiteEnsemble: quarters.filter(
          (q) => mdape(m, q) < mdape("ensemble", q),
        ).length,
      },
    ]),
  );
  const output = {
    generatedAt: new Date().toISOString(),
    method:
      "Rolling origin, 8 quarters, the training rows of the site's trees (lib/valuation/gbm.ts trainingFrame): 60-month window of sales registered before each quarter, deflated log kr./m², seven features, iterations and band from the last 6 months, then refit on the whole window. Paired: sales every model valued.",
    versions: python.versions,
    params: { gbm: PARAMS, ...python.params },
    quarterInfo,
    learnerQuarters: python.quarters,
    tested: tests.length,
    paired: { n: paired.length, ...overall },
    quarterWins,
    byType,
    byQuarter,
    limitations: [
      "Hyperparameters are library defaults or the site's trees' settings, fixed before the test quarters; only the number of boosting iterations is chosen, on the validation months.",
      "All learners see the same seven features as the site's trees (CatBoost also the raw postcode in catboost_postcode); none sees condition, renovation, floor or view.",
      "Present-day revised Kaupskrá and index, not the data as known at each date.",
    ],
  };
  await writeFile(
    "data/evaluation/ml-models.json",
    JSON.stringify(output, null, 2) + "\n",
  );
  const pct = (v: number | null) => (v === null ? "-" : v.toFixed(2));
  console.log(`paired n = ${paired.length} of ${tests.length}`);
  for (const m of MODELS) {
    const a = overall[m];
    console.log(
      `${m.padEnd(28)} MdAPE ${pct(a.medianAbsolutePercentageError)}  w10 ${pct(
        a.within10Percent && a.within10Percent * 100,
      )}  band ${pct(a.bandCoverage && a.bandCoverage * 100)}  quarters<baseline ${quarterWins[m].beatsBaseline}  <ensemble ${quarterWins[m].beatsSiteEnsemble}`,
    );
  }
}

// --- Tune -------------------------------------------------------------------

// The site's trees with other leaf sizes and depths, chosen on validation
// only: for each quarter, trainModel's validation months (the last 6 months
// before the quarter, never the quarter itself) give a median error; the
// setting with the lowest mean of those is the one to use. The quarters'
// own errors are reported beside it but play no part in the choice.
const CANDIDATES: Partial<typeof GBM_PARAMS>[] = [
  { minLeaf: 40, depth: 5 },
  { minLeaf: 20, depth: 5 },
  { minLeaf: 10, depth: 5 },
  { minLeaf: 5, depth: 5 },
  { minLeaf: 10, depth: 6 },
  { minLeaf: 5, depth: 6 },
];

async function tune() {
  const { indices, quarters, split } = await backtestData();
  const data = quarters.map((start) => ({ start, ...split(start) }));
  const results = [];
  for (const candidate of CANDIDATES) {
    const params = { ...GBM_PARAMS, maxTrees: 4000, ...candidate };
    const perQuarter = [];
    const outcomes: Outcome[] = [];
    for (const [qi, { start, known, test }] of data.entries()) {
      const started = Date.now();
      const { model, info } = trainModel(
        known,
        indices,
        start,
        params,
        1000 + qi,
      );
      for (const s of test) {
        const type = s.type as "apartment" | "house";
        const g = gbmValue(
          model,
          {
            postcode: s.postcode,
            type,
            area: s.area,
            rooms: s.rooms!,
            built: s.built!,
          },
          s.coordinates
            ? { lon: s.coordinates[0], lat: s.coordinates[1] }
            : null,
          indices[type],
          s.date,
        );
        outcomes.push({
          actual: s.price,
          central: g?.central ?? null,
          low: g?.low ?? null,
          high: g?.high ?? null,
        });
      }
      perQuarter.push({
        quarter: start.slice(0, 7),
        trees: info.trees,
        validationMdape: info.validationMdape,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        modelBytes: JSON.stringify(model).length,
      });
    }
    const validation =
      perQuarter.reduce((a, q) => a + q.validationMdape!, 0) /
      perQuarter.length;
    const test = accuracy(outcomes);
    results.push({ params: candidate, validation, test, perQuarter });
    console.error(
      `${JSON.stringify(candidate)}: validation ${validation.toFixed(3)} %, test ${test.medianAbsolutePercentageError?.toFixed(3)} %, trees ${perQuarter.map((q) => q.trees).join("/")}`,
    );
  }
  const chosen = results.reduce((a, r) =>
    r.validation < a.validation ? r : a,
  );
  await writeFile(
    "data/evaluation/gbm-tuning.json",
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        method:
          "Each candidate trained per quarter exactly as trainModel (maxTrees 4000); chosen by the mean of the validation-month median errors, never by the test quarters.",
        base: GBM_PARAMS,
        chosen: chosen.params,
        results,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`chosen on validation: ${JSON.stringify(chosen.params)}`);
}

const mode = process.argv[2];
(mode === "export"
  ? exportData()
  : mode === "report"
    ? report()
    : mode === "tune"
      ? tune()
      : null
)
  ?.then(() => closePool())
  .catch(async (e) => {
    console.error(e);
    await closePool().catch(() => {});
    process.exitCode = 1;
  }) ??
  (console.error("usage: evaluate-ml.ts export|report|tune"),
  (process.exitCode = 2));
