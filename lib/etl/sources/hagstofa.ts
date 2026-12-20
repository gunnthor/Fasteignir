// Monthly index series from Hagstofa Íslands' PX-Web API (CC BY 4.0).
// Endpoints and variable codes verified 2026-12-20 (docs/DATA_SOURCES.md).
// The English API is used because its variable codes are ASCII.
import { createHash } from "node:crypto";
import type pg from "pg";
import { politeFetch } from "../http";
import type { Job, JobContext } from "../runner";

export const SOURCE = "hagstofa_indices";
const BASE = "https://px.hagstofa.is/pxen/api/v1/en/Efnahagur/visitolur";

type Query = { code: string; values: string[] }[];
export type SeriesSpec = { series: string; table: string; query: Query };

export const SERIES: SeriesSpec[] = [
  {
    series: "cpi",
    table: "1_vnv/1_vnv/VIS01000.px",
    query: [
      { code: "Index", values: ["CPI"] },
      { code: "Item", values: ["index"] },
    ],
  },
  {
    series: "construction_cost",
    table: "2_byggingarvisitala/byggingarvisitala/VIS13001.px",
    query: [{ code: "Base", values: ["B1987"] }],
  },
  {
    series: "house_price_total",
    table: "1_vnv/3_greiningarvisitolur/VIS01106.px",
    query: [{ code: "Index", values: ["RI_total"] }],
  },
  {
    series: "house_price_capital_multi",
    table: "1_vnv/3_greiningarvisitolur/VIS01106.px",
    query: [{ code: "Index", values: ["RI_cap_mult"] }],
  },
  {
    series: "house_price_capital_single",
    table: "1_vnv/3_greiningarvisitolur/VIS01106.px",
    query: [{ code: "Index", values: ["RI_cap_single"] }],
  },
  {
    series: "house_price_outside_capital",
    table: "1_vnv/3_greiningarvisitolur/VIS01106.px",
    query: [{ code: "Index", values: ["RI_outside_cap"] }],
  },
];

// "2026M11" → "2026-11-01"
export function monthOf(code: string): string | null {
  const m = /^(\d{4})M(\d{2})$/u.exec(code);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${m[1]}-${m[2]}-01`;
}

// PX-Web JSON: {"columns":[...],"data":[{"key":["2026M11","CPI","index"],"values":["696.6"]}]}
export function parsePx(json: unknown): { period: string; value: number }[] {
  const data = (json as { data?: { key?: unknown[]; values?: unknown[] }[] })
    ?.data;
  if (!Array.isArray(data)) throw Error("Óvænt svar frá Hagstofu: vantar data");
  const out: { period: string; value: number }[] = [];
  for (const row of data) {
    const period =
      (row.key ?? []).map(String).map(monthOf).find(Boolean) ?? null;
    const raw = String(row.values?.[0] ?? "");
    // ".." or "-" mark missing values in PX tables.
    const value = Number(raw);
    if (!period || !raw || !Number.isFinite(value) || value <= 0) continue;
    out.push({ period, value });
  }
  return out;
}

export async function storeSeries(
  client: pg.ClientBase,
  series: string,
  rows: { period: string; value: number }[],
  batchId: number | null,
) {
  const r = await client.query<{
    inserted: number;
    revised: number;
    unchanged: number;
  }>(
    `WITH incoming AS (
       SELECT $1::text AS series_code, p::date AS period, v::numeric(14,4) AS value
       FROM unnest($2::text[], $3::numeric[]) AS u(p, v)
     ), revised AS (
       INSERT INTO core.index_revisions (series_code, period, old_value, new_value, batch_id)
       SELECT i.series_code, i.period, c.value, i.value, $4 FROM incoming i
       JOIN core.index_values c USING (series_code, period) WHERE c.value <> i.value
       RETURNING 1
     ), upserted AS (
       INSERT INTO core.index_values (series_code, period, value, batch_id)
       SELECT series_code, period, value, $4 FROM incoming
       ON CONFLICT (series_code, period) DO UPDATE SET value = excluded.value, batch_id = excluded.batch_id, updated_at = now()
       WHERE core.index_values.value <> excluded.value
       RETURNING (xmax = 0) AS inserted
     )
     SELECT count(*) FILTER (WHERE inserted)::int AS inserted, (SELECT count(*) FROM revised)::int AS revised,
       ((SELECT count(*) FROM incoming) - count(*))::int AS unchanged
     FROM upserted`,
    [series, rows.map((r) => r.period), rows.map((r) => r.value), batchId],
  );
  return r.rows[0];
}

async function load(ctx: JobContext) {
  const months = Number(ctx.params.months ?? 0); // 0 = whole series
  const hash = createHash("sha256");
  const fetched: [SeriesSpec, { period: string; value: number }[]][] = [];
  for (const spec of SERIES) {
    ctx.throwIfAborted();
    const body = JSON.stringify({
      query: [
        ...spec.query.map((q) => ({
          code: q.code,
          selection: { filter: "item", values: q.values },
        })),
        ...(months > 0
          ? [
              {
                code: "Month",
                selection: { filter: "top", values: [String(months)] },
              },
            ]
          : []),
      ],
      response: { format: "json" },
    });
    const res = await politeFetch(`${BASE}/${spec.table}`, {
      method: "POST",
      body,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      minIntervalMs: 1000,
      signal: ctx.signal,
    });
    hash.update(res.body);
    const rows = parsePx(JSON.parse(res.body.toString("utf8")));
    if (!rows.length) throw Error(`${spec.series}: engin gildi`);
    fetched.push([spec, rows]);
    ctx.counts.extracted += rows.length;
  }
  // Same responses as the last loaded batch: nothing to do.
  const digest = hash.digest("hex");
  const same = await ctx.db.query(
    "SELECT 1 FROM ops.import_batches WHERE source_code = $1 AND content_sha256 = $2 AND status = 'loaded'",
    [SOURCE, digest],
  );
  if (same.rowCount) {
    ctx.counts.unchanged = ctx.counts.extracted;
    return {
      status: "skipped" as const,
      message: "Óbreytt frá síðasta innlestri",
    };
  }
  const batch = await ctx.db.query<{ batch_id: number }>(
    `INSERT INTO ops.import_batches (source_code, run_id, source_url, retrieved_at, content_sha256, row_count, status)
     VALUES ($1, $2, $3, now(), $4, $5, 'loading') RETURNING batch_id`,
    [SOURCE, ctx.runId, BASE, digest, ctx.counts.extracted],
  );
  const batchId = batch.rows[0].batch_id;
  const client = await ctx.db.connect();
  try {
    await client.query("BEGIN");
    const summary: Record<string, unknown> = {};
    for (const [spec, rows] of fetched) {
      const r = await storeSeries(client, spec.series, rows, batchId);
      ctx.counts.inserted += r.inserted;
      ctx.counts.updated += r.revised;
      ctx.counts.unchanged += r.unchanged;
      const latest = rows.reduce((a, b) => (a.period > b.period ? a : b));
      summary[spec.series] = { ...r, latest };
      await ctx.setWatermark(client, `latest_${spec.series}`, latest.period);
    }
    await client.query(
      "UPDATE ops.import_batches SET status = 'loaded', completed_at = now() WHERE batch_id = $1",
      [batchId],
    );
    if (ctx.dryRun) await client.query("ROLLBACK");
    else await client.query("COMMIT");
    ctx.summary.series = summary;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    await ctx.db
      .query(
        "UPDATE ops.import_batches SET status = 'failed', completed_at = now() WHERE batch_id = $1",
        [batchId],
      )
      .catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (ctx.dryRun)
    await ctx.db.query(
      "UPDATE ops.import_batches SET status = 'failed', completed_at = now() WHERE batch_id = $1",
      [batchId],
    );
}

export const hagstofaJob: Job = {
  name: "hagstofa_indices",
  description:
    "Vísitölur Hagstofunnar (neysluverð, byggingarkostnaður, íbúðaverð) mánaðarlega; endurskoðanir skráðar.",
  source: SOURCE,
  frequency: "monthly",
  runOrder: 10,
  run: load,
};
