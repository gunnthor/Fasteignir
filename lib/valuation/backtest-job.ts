// Worker job valuation_backtest (D38, migration 0021): the rolling-origin
// backtest of the combined estimate, the comparables and the forest
// (lib/valuation/backtest.ts) on the database's Kaupskrá, stored per quarter
// in analytics.valuation_backtests for /kerfisstjorn/verdmat. Weekly; each
// run recomputes the last two complete quarters (late registrations still
// add sales to them). `--param quarters=8` fills in earlier quarters.
import type pg from "pg";
import type { TimeIndex } from "../analytics";
import type { Job, JobContext } from "../etl/runner";
import {
  backtestQuarter,
  backtestQuarters,
  backtestRows,
  BACKTEST_METHODS,
  type BacktestSale,
  type QuarterResult,
} from "./backtest";
import { FOREST_PARAMS, type ForestParams } from "./forest";
import { loadSales, timeIndexes } from "./jobs";
import { addressPoints } from "./model-job";

export const BACKTEST_QUARTERS = 2;
export const MAX_BACKTEST_QUARTERS = 12;

// Every cleaned Kaupskrá sale with its staðfang point.
export async function backtestSales(
  db: pg.Pool,
  today: string,
): Promise<BacktestSale[]> {
  const sales = await loadSales(db, today);
  const points = await addressPoints(db, sales);
  return sales.map((s) => ({ ...s, point: points.get(s.heinum) ?? null }));
}

const round = (v: number | null, digits: number) =>
  v === null ? null : Number(v.toFixed(digits));

export async function storeQuarter(
  db: pg.Pool,
  r: QuarterResult,
  runId: number | null,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "DELETE FROM analytics.valuation_backtests WHERE quarter = $1",
      [r.quarter],
    );
    for (const m of BACKTEST_METHODS) {
      const a = r.methods[m];
      await client.query(
        `INSERT INTO analytics.valuation_backtests (quarter, method, tested, paired, training, mdape,
           within10, band_coverage, band_width, metrics, by_type, run_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          r.quarter,
          m,
          r.tested,
          r.paired,
          r.training,
          round(a.medianAbsolutePercentageError, 3),
          round(a.within10Percent, 4),
          round(a.bandCoverage, 4),
          round(a.medianBandWidth, 4),
          JSON.stringify(a),
          JSON.stringify(
            Object.fromEntries(
              Object.entries(r.byType).map(([t, x]) => [t, x[m]]),
            ),
          ),
          runId,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function runBacktest(
  ctx: Pick<JobContext, "db" | "runId" | "dryRun" | "throwIfAborted">,
  opts: {
    today?: string;
    quarters?: number;
    sales?: BacktestSale[];
    index?: { apartment?: TimeIndex; house?: TimeIndex };
    params?: ForestParams;
  } = {},
) {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const index = opts.index ?? (await timeIndexes(ctx.db));
  if (!index.apartment || !index.house)
    return { skipped: "Vísitölur íbúðaverðs vantar (hagstofa_indices)" };
  const rows = backtestRows(opts.sales ?? (await backtestSales(ctx.db, today)));
  if (!rows.length) return { skipped: "Engar sölur í kaupskrá" };
  const latest = rows.reduce((a, s) => (s.date > a ? s.date : a), "");
  const quarters = backtestQuarters(latest, opts.quarters ?? BACKTEST_QUARTERS);
  const done: {
    quarter: string;
    tested: number;
    paired: number;
    mdape?: Record<string, number | null>;
    error?: string;
  }[] = [];
  for (const q of quarters) {
    ctx.throwIfAborted();
    let r: QuarterResult;
    try {
      r = backtestQuarter(rows, index, q, opts.params ?? FOREST_PARAMS);
    } catch (e) {
      // Too few training sales for the forest (an early quarter); anything
      // else fails the run.
      if (!String(e).includes("Of fáar sölur")) throw e;
      done.push({ quarter: q, tested: 0, paired: 0, error: String(e) });
      continue;
    }
    if (r.paired && !ctx.dryRun)
      await storeQuarter(ctx.db, r, ctx.runId || null);
    done.push({
      quarter: q,
      tested: r.tested,
      paired: r.paired,
      mdape: Object.fromEntries(
        BACKTEST_METHODS.map((m) => [
          m,
          round(r.methods[m].medianAbsolutePercentageError, 2),
        ]),
      ),
    });
  }
  return { quarters: done };
}

export const valuationBacktestJob: Job = {
  name: "valuation_backtest",
  description:
    "Verðmat, samanburður aðferða: prófar samsett mat, sambærilegar sölur og slembiskóg afturvirkt á síðustu heilu ársfjórðungum (vikulega; D38).",
  frequency: "weekly",
  runOrder: 46,
  async run(ctx) {
    const asked = Number(ctx.params.quarters);
    const quarters =
      Number.isInteger(asked) && asked > 0
        ? Math.min(asked, MAX_BACKTEST_QUARTERS)
        : BACKTEST_QUARTERS;
    const result = await runBacktest(ctx, { quarters });
    if (result.skipped !== undefined)
      return { status: "skipped", message: result.skipped };
    ctx.counts.extracted = result.quarters.reduce((a, q) => a + q.tested, 0);
    const stored = result.quarters.filter((q) => q.paired).length;
    ctx.counts.inserted = ctx.dryRun ? 0 : stored * BACKTEST_METHODS.length;
    ctx.summary.backtest = result.quarters;
    if (!stored)
      return {
        status: "skipped",
        message: "Of fáar sölur til að prófa nokkurn ársfjórðung",
      };
  },
};
