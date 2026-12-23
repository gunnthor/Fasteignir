// The weekly comparison of the three estimates (lib/valuation/backtest-job.ts,
// migration 0021, D38): stored per quarter and method, recomputed quarters
// replace their rows, and the job skips without the index. Synthetic sales.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import type { TimeIndex } from "../../lib/analytics";
import { runJob } from "../../lib/etl/runner";
import {
  runBacktest,
  valuationBacktestJob,
} from "../../lib/valuation/backtest-job";
import { backtestMarket } from "../fixtures/sales";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
const flat: TimeIndex = new Map();
for (let y = 2018; y <= 2026; y++)
  for (let m = 1; m <= 12; m++)
    flat.set(`${y}-${String(m).padStart(2, "0")}`, 100);
const PARAMS = {
  trees: 10,
  minLeaf: 5,
  maxFeatures: 0.5,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};
const ctx = () => ({
  db: db!,
  runId: 0,
  dryRun: false,
  throwIfAborted: () => {},
});
const market = backtestMarket(2500, "2021-07-01", "2026-11-30");

before(async () => {
  db = await freshDatabase([valuationBacktestJob]);
});
after(async () => {
  await db?.end();
});

test("the job skips without the house price index", async (t) => {
  if (!db) return t.skip("no database");
  const r = await runJob(valuationBacktestJob, { trigger: "manual" }, db);
  assert.equal(r.status, "skipped");
});

test("each quarter is stored once per method and replaced when recomputed", async (t) => {
  if (!db) return t.skip("no database");
  const opts = {
    today: "2026-12-20",
    sales: market,
    index: { apartment: flat, house: flat },
    params: PARAMS,
  };
  const first = await runBacktest(ctx(), { ...opts, quarters: 3 });
  assert.ok(first.quarters);
  assert.deepEqual(
    first.quarters.map((q) => q.quarter),
    ["2026-01-01", "2026-04-01", "2026-07-01"],
  );
  const rows = await db.query<{
    quarter: string;
    method: string;
    paired: number;
    mdape: string;
    band_width: string;
    by_type: Record<string, { tested: number }>;
  }>(
    "SELECT quarter::text, method, paired, mdape, band_width, by_type FROM analytics.valuation_backtests ORDER BY quarter, method",
  );
  assert.equal(rows.rows.length, 9);
  for (const r of rows.rows) {
    assert.ok(r.paired > 50);
    assert.ok(Number(r.mdape) > 0 && Number(r.band_width) > 0);
    assert.equal(r.by_type.apartment.tested + r.by_type.house.tested, r.paired);
  }
  // The weekly run recomputes the last two: still one row per method.
  await runBacktest(ctx(), { ...opts, quarters: 2 });
  const after = await db.query<{ n: number; q: number }>(
    "SELECT count(*)::int AS n, count(DISTINCT quarter)::int AS q FROM analytics.valuation_backtests",
  );
  assert.deepEqual(after.rows[0], { n: 9, q: 3 });
  // A dry run computes but stores nothing new.
  await db.query("DELETE FROM analytics.valuation_backtests");
  await runBacktest({ ...ctx(), dryRun: true }, { ...opts, quarters: 1 });
  const none = await db.query("SELECT 1 FROM analytics.valuation_backtests");
  assert.equal(none.rowCount, 0);
  // The website role may read the results.
  const g = await db
    .query(
      "SELECT has_table_privilege('fasteign_web', 'analytics.valuation_backtests', 'SELECT') AS ok",
    )
    .catch(() => null);
  if (g) assert.equal(g.rows[0].ok, true);
});
