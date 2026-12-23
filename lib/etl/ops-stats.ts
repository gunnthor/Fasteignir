// Operational statistics (MASTER_PROMPT §20 daily "generate operational
// statistics" and monthly "review database growth"; D41, migration 0024):
// the size and estimated rows of every table of the project's schemas and
// of the whole database, once a day, so /kerfisstjorn shows how the
// database grows and which tables drive it.
import type pg from "pg";
import type { Job } from "./runner";

export const SCHEMAS = ["raw", "staging", "core", "analytics", "app", "ops"];
// Daily rows are kept this long; older days only on the first of a month.
export const KEEP_DAILY_DAYS = 120;

export async function measureDatabase(
  db: pg.Pool | pg.ClientBase,
  on: string,
  runId: number | null,
) {
  const r = await db.query<{ tables: number; bytes: string }>(
    `WITH t AS (
       INSERT INTO ops.database_stats (measured_on, schema_name, table_name, row_estimate, total_bytes, run_id)
       SELECT $1::date, n.nspname, c.relname, greatest(c.reltuples, -1)::bigint, pg_total_relation_size(c.oid), $3::bigint
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p', 'm') AND n.nspname = ANY($2::text[])
       UNION ALL
       SELECT $1::date, '', '', -1, pg_database_size(current_database()), $3::bigint
       ON CONFLICT (measured_on, schema_name, table_name) DO UPDATE
         SET row_estimate = excluded.row_estimate, total_bytes = excluded.total_bytes, run_id = excluded.run_id
       RETURNING table_name, total_bytes
     )
     SELECT count(*) FILTER (WHERE table_name <> '')::int AS tables,
       max(total_bytes) FILTER (WHERE table_name = '')::text AS bytes FROM t`,
    [on, SCHEMAS, runId],
  );
  // Thin out: daily rows for KEEP_DAILY_DAYS, then the first of each month.
  const pruned = await db.query(
    `DELETE FROM ops.database_stats
     WHERE measured_on < $1::date - $2::int AND extract(day FROM measured_on) <> 1`,
    [on, KEEP_DAILY_DAYS],
  );
  return {
    tables: r.rows[0].tables,
    databaseBytes: Number(r.rows[0].bytes),
    pruned: pruned.rowCount ?? 0,
  };
}

export type Growth = {
  schema: string;
  table: string;
  bytes: number;
  rows: number;
  // Change since the nearest measurement at least `days` earlier; null
  // without one.
  bytesBefore: number | null;
  rowsBefore: number | null;
};

// The latest measurement against the newest one at least `days` older
// (parameter $1). The SQL and the row mapping are exported apart so the
// admin read model runs them through its session-checked q()
// (lib/admin/queries.ts).
export type GrowthRow = {
  on: string;
  before: string | null;
  schema_name: string;
  table_name: string;
  total_bytes: string;
  row_estimate: string;
  bytes_before: string | null;
  rows_before: string | null;
};
export const GROWTH_SQL = `WITH last AS (SELECT max(measured_on) AS d FROM ops.database_stats),
    prev AS (SELECT max(measured_on) AS d FROM ops.database_stats, last WHERE measured_on <= last.d - $1::int)
  SELECT last.d::text AS on, prev.d::text AS before, s.schema_name, s.table_name, s.total_bytes::text, s.row_estimate::text,
    p.total_bytes::text AS bytes_before, p.row_estimate::text AS rows_before
  FROM last CROSS JOIN prev
  JOIN ops.database_stats s ON s.measured_on = last.d
  LEFT JOIN ops.database_stats p ON p.measured_on = prev.d AND p.schema_name = s.schema_name AND p.table_name = s.table_name
  ORDER BY s.total_bytes DESC`;
export const growthFromRows = (
  rows: GrowthRow[],
): { on: string | null; before: string | null; rows: Growth[] } => ({
  on: rows[0]?.on ?? null,
  before: rows[0]?.before ?? null,
  rows: rows.map((x) => ({
    schema: x.schema_name,
    table: x.table_name,
    bytes: Number(x.total_bytes),
    rows: Number(x.row_estimate),
    bytesBefore: x.bytes_before === null ? null : Number(x.bytes_before),
    rowsBefore: x.rows_before === null ? null : Number(x.rows_before),
  })),
});
export const databaseGrowth = async (
  db: pg.Pool | pg.ClientBase,
  days: number,
) => growthFromRows((await db.query<GrowthRow>(GROWTH_SQL, [days])).rows);

// The database's size per measured day (the '' row) over the last $1 days,
// oldest first.
export type SizeRow = { on: string; bytes: string };
export const SIZE_SERIES_SQL = `SELECT measured_on::text AS on, total_bytes::text AS bytes FROM ops.database_stats
  WHERE schema_name = '' AND table_name = '' AND measured_on > current_date - $1::int ORDER BY measured_on`;
export const seriesFromRows = (rows: SizeRow[]) =>
  rows.map((x) => ({ on: x.on, bytes: Number(x.bytes) }));
export const databaseSizeSeries = async (
  db: pg.Pool | pg.ClientBase,
  days = 400,
) => seriesFromRows((await db.query<SizeRow>(SIZE_SERIES_SQL, [days])).rows);

export const opsStatisticsJob: Job = {
  name: "ops_statistics",
  description:
    "Rekstrartölfræði: stærð og áætlaður raðafjöldi hverrar töflu og gagnagrunnsins alls, einu sinni á dag.",
  frequency: "daily",
  runOrder: 95,
  async run(ctx) {
    const on = new Date().toISOString().slice(0, 10);
    const client = await ctx.db.connect();
    try {
      await client.query("BEGIN");
      const m = await measureDatabase(client, on, ctx.runId);
      if (ctx.dryRun) await client.query("ROLLBACK");
      else await client.query("COMMIT");
      ctx.counts.inserted = m.tables + 1;
      ctx.counts.removed = m.pruned;
      ctx.summary.statistics = { on, ...m };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  },
};
