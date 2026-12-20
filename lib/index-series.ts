// Monthly index series from core.index_values (loaded by the hagstofa_indices
// job), cached for an hour. Undefined without a database, so the file-only
// deployment keeps working: no time adjustment, no inflation-adjusted prices.
import type { TimeIndex } from "./analytics";
import { databaseConfigured, getPool } from "./db/pool";

const cache = new Map<string, { at: number; index: TimeIndex | undefined }>();

export async function seriesIndex(
  code: string,
): Promise<TimeIndex | undefined> {
  if (!databaseConfigured()) return undefined;
  const hit = cache.get(code);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.index;
  let index: TimeIndex | undefined;
  try {
    const r = await getPool().query<{ period: string; value: number }>(
      "SELECT to_char(period, 'YYYY-MM') AS period, value FROM core.index_values WHERE series_code = $1",
      [code],
    );
    index = r.rowCount
      ? new Map(r.rows.map((x) => [x.period, Number(x.value)]))
      : undefined;
  } catch {
    index = undefined;
  }
  cache.set(code, { at: Date.now(), index });
  return index;
}

// House price index for time-adjusting comparables (docs/DECISIONS.md D9).
export const timeIndexFor = (type: "apartment" | "house") =>
  seriesIndex(
    type === "apartment"
      ? "house_price_capital_multi"
      : "house_price_capital_single",
  );

// Consumer price index (Hagstofa VIS01000), for prices in today's money.
export const cpiIndex = () => seriesIndex("cpi");
