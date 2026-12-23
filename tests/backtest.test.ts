// The continuing comparison of the three estimates (lib/valuation/backtest.ts,
// D38): which sales and quarters it tests, and that each method is valued on
// the same sales with models that never saw them.
import assert from "node:assert/strict";
import test from "node:test";
import type { TimeIndex } from "../lib/analytics";
import {
  backtestQuarter,
  backtestQuarters,
  backtestRows,
  backtestSummary,
  BACKTEST_METHODS,
  quarterSeed,
} from "../lib/valuation/backtest";
import { backtestMarket, sale } from "./fixtures/sales";

const flat: TimeIndex = new Map();
for (let y = 2018; y <= 2026; y++)
  for (let m = 1; m <= 12; m++)
    flat.set(`${y}-${String(m).padStart(2, "0")}`, 100);
const PARAMS = {
  trees: 20,
  minLeaf: 5,
  maxFeatures: 0.5,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};

test("the quarters are the complete ones before the newest contract's", () => {
  assert.deepEqual(backtestQuarters("2026-12-19", 2), [
    "2026-04-01",
    "2026-07-01",
  ]);
  assert.deepEqual(backtestQuarters("2026-10-01", 1), ["2026-07-01"]);
  assert.deepEqual(backtestQuarters("2026-03-31", 3), [
    "2025-04-01",
    "2025-07-01",
    "2025-10-01",
  ]);
  // One seed per quarter, whichever run computes it.
  assert.equal(quarterSeed("2026-07-01"), 2026 * 4 + 2);
  assert.notEqual(quarterSeed("2026-04-01"), quarterSeed("2026-07-01"));
});

test("sales outside the capital, without rooms or flagged are left out; extreme local prices are still valued", () => {
  const rows = backtestRows([
    { ...sale("2026-05-01"), point: null },
    { ...sale("2026-05-01", { capital: false }), point: null },
    { ...sale("2026-05-01", { rooms: null }), point: null },
    { ...sale("2026-05-01", { type: "other" }), point: null },
    { ...sale("2026-05-01", { reasons: ["duplicate"] }), point: null },
    {
      ...sale("2026-05-01", { reasons: ["extreme_local_ppm"], usable: false }),
      point: null,
    },
  ]);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.usable));
});

test("a quarter is valued by all three methods on the same sales, from earlier registrations only", () => {
  const market = backtestMarket(3000, "2021-07-01", "2026-09-30");
  const rows = backtestRows(market);
  const r = backtestQuarter(
    rows,
    { apartment: flat, house: flat },
    "2026-04-01",
    PARAMS,
  );
  const inQuarter = rows.filter(
    (s) => s.date >= "2026-04-01" && s.date < "2026-07-01",
  );
  assert.equal(r.tested, inQuarter.length);
  assert.ok(r.paired > 0.9 * r.tested, `${r.paired} of ${r.tested}`);
  // Training: registered before the quarter, in the 60-month window.
  assert.equal(
    r.training,
    rows.filter((s) => s.registered! < "2026-04-01" && s.date >= "2021-04-01")
      .length,
  );
  for (const m of BACKTEST_METHODS) {
    const a = r.methods[m];
    assert.equal(a.estimated, r.paired);
    assert.ok(a.medianAbsolutePercentageError! < 15, `${m}`);
    assert.ok(a.bandCoverage! > 0 && a.medianBandWidth! > 0);
  }
  // Each combined value lies between its parts (geometric mean): here its
  // median error is not worse than both.
  const e = r.methods.ensemble.medianAbsolutePercentageError!;
  assert.ok(
    e <=
      Math.max(
        r.methods.comparables.medianAbsolutePercentageError!,
        r.methods.forest.medianAbsolutePercentageError!,
      ),
  );
  assert.ok(r.byType.apartment && r.byType.house);
  assert.equal(
    r.byType.apartment!.forest.tested + r.byType.house!.forest.tested,
    r.paired,
  );
  // Deterministic: the same quarter gives the same result.
  const again = backtestQuarter(
    rows,
    { apartment: flat, house: flat },
    "2026-04-01",
    PARAMS,
  );
  assert.deepEqual(again.methods, r.methods);
});

test("the summary counts the quarters the forest alone beat the combination", () => {
  const s = backtestSummary([
    {
      quarter: "2026-01-01",
      mdape: { ensemble: 5, comparables: 6, forest: 4.8 },
    },
    {
      quarter: "2026-04-01",
      mdape: { ensemble: 5, comparables: 6, forest: 5.2 },
    },
    {
      quarter: "2026-07-01",
      mdape: { ensemble: 4.7, comparables: 4.5, forest: 4.9 },
    },
    {
      quarter: "2026-10-01",
      mdape: { ensemble: null, comparables: 6, forest: 5 },
    },
  ]);
  assert.equal(s.quarters, 3);
  assert.equal(s.forestBeatsEnsemble, 1);
  assert.equal(s.ensembleBeatsComparables, 2);
  assert.deepEqual(
    s.best.map((b) => b.method),
    ["forest", "ensemble", "comparables"],
  );
});
