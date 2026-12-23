// Operational statistics (§20, D41, 0024): daily table sizes and row
// estimates, growth against an earlier day, thinning of old rows, and the
// job through the runner (idempotent within a day).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  databaseGrowth,
  databaseSizeSeries,
  measureDatabase,
  opsStatisticsJob,
} from "../../lib/etl/ops-stats";
import { runJob } from "../../lib/etl/runner";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;

before(async () => {
  db = await freshDatabase([opsStatisticsJob]);
});
after(async () => {
  await db?.end();
});

test("a measurement covers every table of the project's schemas and the database", async (t) => {
  if (!db) return t.skip("no database");
  const m = await measureDatabase(db, "2026-12-23", null);
  assert.ok(m.tables > 40, `only ${m.tables} tables`);
  assert.ok(m.databaseBytes > 1_000_000);
  const r = await db.query<{ schema_name: string; n: number }>(
    "SELECT schema_name, count(*)::int AS n FROM ops.database_stats WHERE measured_on = '2026-12-23' GROUP BY 1 ORDER BY 1",
  );
  assert.deepEqual(
    r.rows.map((x) => x.schema_name),
    ["", "analytics", "app", "core", "ops", "raw", "staging"],
  );
  // Again the same day: replaced, not duplicated.
  const again = await measureDatabase(db, "2026-12-23", null);
  assert.equal(again.tables, m.tables);
});

test("growth compares with the newest day at least 30 days older", async (t) => {
  if (!db) return t.skip("no database");
  // Earlier synthetic days: half the size, and a day too recent to compare.
  for (const on of ["2026-11-20", "2026-12-10"])
    await db.query(
      `INSERT INTO ops.database_stats (measured_on, schema_name, table_name, row_estimate, total_bytes)
       SELECT $1::date, schema_name, table_name, row_estimate, total_bytes / 2 FROM ops.database_stats WHERE measured_on = '2026-12-23'`,
      [on],
    );
  const g = await databaseGrowth(db, 30);
  assert.equal(g.on, "2026-12-23");
  assert.equal(g.before, "2026-11-20");
  const total = g.rows.find((r) => r.table === "")!;
  assert.equal(total.bytesBefore, Math.floor(total.bytes / 2));
  // Largest first.
  assert.ok(g.rows[0].bytes >= g.rows.at(-1)!.bytes);
  const series = await databaseSizeSeries(db, 10_000);
  assert.deepEqual(
    series.map((s) => s.on),
    ["2026-11-20", "2026-12-10", "2026-12-23"],
  );
});

test("old daily rows are thinned to the first of each month", async (t) => {
  if (!db) return t.skip("no database");
  for (const on of ["2026-06-01", "2026-06-15"])
    await db.query(
      `INSERT INTO ops.database_stats (measured_on, schema_name, table_name, row_estimate, total_bytes)
       VALUES ($1, '', '', -1, 1000)`,
      [on],
    );
  const m = await measureDatabase(db, "2026-12-23", null);
  assert.equal(m.pruned, 1);
  const left = await db.query<{ on: string }>(
    "SELECT DISTINCT measured_on::text AS on FROM ops.database_stats ORDER BY 1",
  );
  assert.deepEqual(
    left.rows.map((r) => r.on),
    ["2026-06-01", "2026-11-20", "2026-12-10", "2026-12-23"],
  );
});

test("the job runs through the runner and records its run", async (t) => {
  if (!db) return t.skip("no database");
  const r = await runJob(opsStatisticsJob, { trigger: "manual" }, db);
  assert.equal(r.status, "succeeded");
  assert.ok(r.counts.inserted > 40);
  const today = new Date().toISOString().slice(0, 10);
  const rows = await db.query<{ run_id: string | null }>(
    "SELECT run_id::text FROM ops.database_stats WHERE measured_on = $1 AND table_name = ''",
    [today],
  );
  assert.equal(rows.rows[0].run_id, String(r.runId));
  // A dry run measures nothing.
  await db.query("DELETE FROM ops.database_stats WHERE measured_on = $1", [
    today,
  ]);
  const dry = await runJob(
    opsStatisticsJob,
    { trigger: "manual", dryRun: true },
    db,
  );
  assert.equal(dry.status, "succeeded");
  const none = await db.query(
    "SELECT 1 FROM ops.database_stats WHERE measured_on = $1",
    [today],
  );
  assert.equal(none.rowCount, 0);
});
