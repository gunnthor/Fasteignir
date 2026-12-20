// Set-based bulk inserts with unnest(): one statement per chunk, parameterized.
import type pg from "pg";

// `type` is the element type sent as an array parameter; `cast` optionally
// converts the value in the SELECT (e.g. a '{a,b}' text literal to text[]).
export type Column = { name: string; type: string; cast?: string };

const IDENT = /^[a-z_][a-z0-9_]*$/u;
const TYPE = /^[a-z0-9_ ()[\]]+$/u;

export async function insertUnnest(
  client: pg.ClientBase,
  table: string,
  columns: Column[],
  rows: unknown[][],
  chunk = 5000,
): Promise<number> {
  if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/u.test(table))
    throw Error(`bad table name ${table}`);
  for (const c of columns)
    if (
      !IDENT.test(c.name) ||
      !TYPE.test(c.type) ||
      (c.cast && !TYPE.test(c.cast))
    )
      throw Error(`bad column ${c.name}`);
  const select = columns
    .map((c) => (c.cast ? `u.${c.name}::${c.cast}` : `u.${c.name}`))
    .join(", ");
  const sql = `INSERT INTO ${table} (${columns.map((c) => c.name).join(", ")})
    SELECT ${select} FROM unnest(${columns.map((c, i) => `$${i + 1}::${c.type}[]`).join(", ")})
    AS u(${columns.map((c) => c.name).join(", ")})`;
  let n = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const arrays = columns.map((_, ci) => part.map((r) => r[ci] ?? null));
    const res = await client.query(sql, arrays);
    n += res.rowCount ?? 0;
  }
  return n;
}
