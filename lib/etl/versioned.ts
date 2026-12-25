// Versioned raw tables for full-snapshot sources. Each table has
// (<key>, version, row_hash, payload, first_batch_id, ended_batch_id, end_reason)
// with a unique "current" index on <key> where ended_batch_id is null.
import type pg from "pg";
import { insertUnnest } from "./bulk";

export type VersionStats = {
  rows: number;
  inserted: number;
  restored: number;
  changed: number;
  removed: number;
  outOfScope: number;
  unchanged: number;
};

const TABLES = {
  "raw.hms_kaupskra": "row_key",
  "raw.hms_stadfangaskra": "hnitnum",
  "raw.lukr_units": "row_key",
} as const;
export type VersionedTable = keyof typeof TABLES;

// rows: [key, hash, payload JSON]. Keys must be unique. outOfScope: keys in
// the file left out by the postcode scope; current rows with these keys end
// as 'out_of_scope' rather than 'removed'.
export async function applyVersioned(
  client: pg.ClientBase,
  table: VersionedTable,
  batchId: number,
  rows: [string, string, string][],
  outOfScope: string[] = [],
): Promise<VersionStats> {
  const key = TABLES[table];
  const tmp = `tmp_${table.replace(".", "_")}`;
  await client.query(
    `CREATE TEMP TABLE ${tmp} (k text PRIMARY KEY, h text NOT NULL, p jsonb NOT NULL) ON COMMIT DROP`,
  );
  await insertUnnest(
    client,
    tmp,
    [
      { name: "k", type: "text" },
      { name: "h", type: "text" },
      { name: "p", type: "jsonb" },
    ],
    rows,
  );
  await client.query(`ANALYZE ${tmp}`);
  const changed = await client.query(
    `UPDATE ${table} r SET ended_batch_id = $1, end_reason = 'changed'
     FROM ${tmp} t WHERE r.${key} = t.k AND r.ended_batch_id IS NULL AND r.row_hash <> t.h`,
    [batchId],
  );
  const scopedOut = outOfScope.length
    ? await client.query(
        `UPDATE ${table} r SET ended_batch_id = $1, end_reason = 'out_of_scope'
         WHERE r.ended_batch_id IS NULL AND r.${key} = ANY($2::text[])
           AND NOT EXISTS (SELECT 1 FROM ${tmp} t WHERE t.k = r.${key})`,
        [batchId, outOfScope],
      )
    : { rowCount: 0 };
  const removed = await client.query(
    `UPDATE ${table} r SET ended_batch_id = $1, end_reason = 'removed'
     WHERE r.ended_batch_id IS NULL AND NOT EXISTS (SELECT 1 FROM ${tmp} t WHERE t.k = r.${key})`,
    [batchId],
  );
  const inserted = await client.query<{ later: boolean }>(
    `INSERT INTO ${table} (${key}, version, row_hash, payload, first_batch_id)
     SELECT t.k, coalesce(v.max_version, 0) + 1, t.h, t.p, $1
     FROM ${tmp} t
     LEFT JOIN (SELECT ${key} AS k, max(version) AS max_version FROM ${table} GROUP BY ${key}) v ON v.k = t.k
     WHERE NOT EXISTS (SELECT 1 FROM ${table} c WHERE c.${key} = t.k AND c.ended_batch_id IS NULL)
     RETURNING version > 1 AS later`,
    [batchId],
  );
  const later = inserted.rows.filter((r) => r.later).length;
  const changedCount = changed.rowCount ?? 0;
  const total = inserted.rowCount ?? 0;
  return {
    rows: rows.length,
    inserted: total - later,
    restored: later - changedCount,
    changed: changedCount,
    removed: removed.rowCount ?? 0,
    outOfScope: scopedOut.rowCount ?? 0,
    unchanged: rows.length - total,
  };
}
