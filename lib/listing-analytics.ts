// Listing-market statistics from the database (MASTER_PROMPT §10, §17):
// inventory, new and removed listings, confirmed sales, days on market and
// price reductions per month and per postcode, municipality or property type.
//
// Rules:
//  * A property advertised by several agencies (or several times) counts
//    once: everything is aggregated per core.listings.property_key.
//  * Asking prices and registered sale prices never share one figure; sales
//    are compared with asking prices only as a percentage difference.
//  * Listings seen in a source's first sync were already on the market when
//    collection began, so they are not "new" and their days on market are
//    unknown (they are left out of day statistics and counted as censored).
//  * Medians and means with fewer than SAMPLE.median observations are
//    suppressed, and flagged below SAMPLE.warn; counts are always shown.
//  * Only postcodes inside the tracked scope (lib/etl/scope.ts) are counted:
//    rows stored before the scope existed stay "active" forever (D14).
import type pg from "pg";
import type { Queryable } from "./db/pool";
import { postcodeScope } from "./etl/scope";
import { SAMPLE } from "./sample";

export type Stat = {
  n: number;
  value: number | null;
  flag: "ok" | "low" | "suppressed";
};

// Central values need enough observations to be shown at all.
export function stat(n: number, value: number | null | undefined): Stat {
  const v = value == null || !Number.isFinite(value) ? null : value;
  if (n < SAMPLE.median || v === null)
    return { n, value: null, flag: "suppressed" };
  return { n, value: v, flag: n < SAMPLE.warn ? "low" : "ok" };
}

export const DIMENSIONS = {
  all: "Allt svæðið",
  municipality: "Sveitarfélag",
  postcode: "Póstnúmer",
  type: "Tegund eignar",
} as const;
export type Dimension = keyof typeof DIMENSIONS;

// Months back from the current month; null = all collected history.
export const PERIODS = {
  "3": { label: "3 mánuðir", months: 3 },
  "6": { label: "6 mánuðir", months: 6 },
  "12": { label: "1 ár", months: 12 },
  "36": { label: "3 ár", months: 36 },
  "60": { label: "5 ár", months: 60 },
  allt: { label: "Allt", months: null },
} as const;
export type Period = keyof typeof PERIODS;

export const TYPE_LABEL: Record<string, string> = {
  apartment: "Fjölbýli",
  house: "Einbýli",
  terraced: "Rað-/parhús",
  other: "Annað",
};

export type MarketParams = { dimension: Dimension; period: Period };
export const DEFAULT_MARKET: MarketParams = { dimension: "all", period: "12" };

// URL parameters of the /markadur section: ag (grouping), at (period).
export function parseMarketParams(
  p: Record<string, string | string[] | undefined>,
): MarketParams {
  const one = (k: string) => {
    const v = p[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const d = one("ag") ?? "";
  const t = one("at") ?? "";
  return {
    dimension: Object.hasOwn(DIMENSIONS, d)
      ? (d as Dimension)
      : DEFAULT_MARKET.dimension,
    period: Object.hasOwn(PERIODS, t) ? (t as Period) : DEFAULT_MARKET.period,
  };
}

// First day (UTC, YYYY-MM-DD) of the first month in the period.
export function periodStart(period: Period, now: Date): string | null {
  const months = PERIODS[period].months;
  if (months === null) return null;
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1),
  );
  return d.toISOString().slice(0, 10);
}

// The postcode scope as integer ranges for SQL; null = no restriction.
export function scopeRanges(
  spec: string = postcodeScope().spec,
): { lo: number[]; hi: number[] } | null {
  if (spec === "all") return null;
  const lo: number[] = [],
    hi: number[] = [];
  for (const part of spec.split(",")) {
    const m = /^(\d{3})(?:-(\d{3}))?$/u.exec(part.trim());
    if (!m) throw Error(`Ógilt póstnúmerabil: "${part}"`);
    lo.push(Number(m[1]));
    hi.push(Number(m[2] ?? m[1]));
  }
  return { lo, hi };
}

// How long we have watched the market, in plain words.
export function observationSpan(startedAt: string, lastSeenAt: string) {
  const hours = Math.max(
    0,
    (Date.parse(lastSeenAt) - Date.parse(startedAt)) / 3_600_000,
  );
  const days = Math.floor(hours / 24);
  return {
    hours,
    days,
    text:
      hours < 1
        ? "innan við klukkustund"
        : hours < 48
          ? `${Math.floor(hours)} klukkustund${Math.floor(hours) % 10 === 1 && Math.floor(hours) % 100 !== 11 ? "" : "ir"}`
          : `${days} dag${days % 10 === 1 && days % 100 !== 11 ? "ur" : "ar"}`,
    // Day statistics need listings whose whole spell we observed.
    short: hours < 24 * 30,
  };
}

export type MarketRow = {
  month: string | null; // YYYY-MM, null for the whole period
  group: string;
  label: string;
  observed: boolean; // false: before collection began (no inventory known)
  inventory: number | null; // distinct properties at month end (now for the current month)
  newListings: number;
  removed: number;
  sold: number;
  soldBeforeSeen: number;
  daysOnMarket: { median: Stat; mean: Stat; censored: number };
  saleVsLast: Stat; // median % of sale price vs last asking price
  saleVsOriginal: Stat; // median % vs original asking price
  reductions: {
    events: number;
    properties: number;
    medianPct: Stat;
    medianAmount: Stat;
  };
};

export type MarketWindow = {
  startedAt: string; // first observation by us (not publication)
  lastSeenAt: string;
  syncs: number;
  lastSyncAt: string | null;
  publishedKnown: number; // listings whose source gave a publication date
  span: ReturnType<typeof observationSpan>;
};

export type MarketCurrent = {
  properties: number; // distinct properties advertised now
  ads: number; // advertisements behind them
  unavailable: number; // missed the latest sync, not yet removed
  baseline: number; // on the market when collection began
  newSinceStart: number;
  reducedProperties: number;
  sold: number;
  age: { median: Stat; censored: number }; // days advertised, known start only
};

export type ListingMarket = {
  window: MarketWindow;
  current: MarketCurrent;
  months: MarketRow[];
  groups: MarketRow[];
  params: MarketParams;
  scope: string;
};

const GROUP: Record<Dimension, string> = {
  all: "'all'",
  municipality: "coalesce(p.municipality, '?')",
  postcode: "coalesce(p.postcode, '?')",
  type: "p.property_type",
};

// Facts restricted to the scope ($1, $2) and to what existed at $3, rolled
// up to one row per property.
const PROPS = `
f AS (
  SELECT * FROM analytics.listing_facts
  WHERE ($1::int[] IS NULL OR (postcode ~ '^[0-9]{3}$'
         AND EXISTS (SELECT 1 FROM unnest($1::int[], $2::int[]) r(lo, hi) WHERE postcode::int BETWEEN r.lo AND r.hi)))
    AND first_seen_at <= $3::timestamptz
), p0 AS (
  SELECT property_key,
    (array_agg(postcode ORDER BY last_seen_at DESC, listing_id DESC))[1] AS postcode,
    (array_agg(municipality ORDER BY last_seen_at DESC, listing_id DESC))[1] AS municipality,
    (array_agg(property_type ORDER BY last_seen_at DESC, listing_id DESC))[1] AS property_type,
    count(*) AS ads,
    count(*) FILTER (WHERE status IN ('active', 'reserved')) AS active_ads,
    min(first_seen_at) AS first_seen_at,
    max(last_seen_at) AS last_seen_at,
    bool_or(in_first_sync) AS in_first_sync,
    bool_or(in_first_sync AND published_at IS NULL) AS start_unknown,
    min(coalesce(published_at, first_seen_at)) AS start_at,
    bool_or(status IN ('active', 'reserved')) AS active_now,
    bool_or(status = 'unavailable') AS unavailable_any,
    bool_and(status = 'removed') AS removed,
    max(removed_at) AS removed_at,
    max(reductions) AS reductions,
    (array_agg(sold_date ORDER BY sold_date DESC) FILTER (WHERE status = 'sold_confirmed'))[1] AS sold_date,
    (array_agg(sold_price ORDER BY sold_date DESC) FILTER (WHERE status = 'sold_confirmed'))[1] AS sold_price,
    (array_agg(original_price ORDER BY first_seen_at, listing_id) FILTER (WHERE original_price IS NOT NULL))[1] AS original_price,
    (array_agg(current_price ORDER BY last_seen_at DESC, listing_id DESC) FILTER (WHERE current_price IS NOT NULL))[1] AS last_price
  FROM f GROUP BY property_key
), p AS (
  SELECT p0.*,
    CASE WHEN NOT in_first_sync THEN first_seen_at END AS new_at,
    CASE WHEN sold_date IS NOT NULL THEN sold_date::timestamp AT TIME ZONE 'UTC'
         WHEN removed THEN removed_at END AS ended_at,
    CASE WHEN start_unknown THEN NULL
         WHEN sold_date IS NOT NULL THEN
           CASE WHEN sold_date >= (start_at AT TIME ZONE 'UTC')::date THEN sold_date - (start_at AT TIME ZONE 'UTC')::date END
         WHEN removed THEN floor(extract(epoch FROM last_seen_at - start_at) / 86400)::int END AS ended_days
  FROM p0
)`;

// Buckets: calendar months from $4 to the month of $3, or one bucket for the
// whole period whose end is "now" ($3).
const BUCKETS = (byMonth: boolean) =>
  byMonth
    ? `b AS (SELECT gs::date AS month, (gs + interval '1 month')::date AS month_end
         FROM generate_series(date_trunc('month', $4::date), date_trunc('month', $3::timestamptz AT TIME ZONE 'UTC'), interval '1 month') gs)`
    : `b AS (SELECT $4::date AS month, ($3::timestamptz AT TIME ZONE 'UTC')::date + 1 AS month_end)`;

function mainSql(dimension: Dimension, byMonth: boolean) {
  const g = GROUP[dimension];
  const inMonth = (col: string) =>
    `(${col} AT TIME ZONE 'UTC') >= b.month AND (${col} AT TIME ZONE 'UTC') < b.month_end`;
  const soldIn = `p.sold_date >= b.month AND p.sold_date < b.month_end`;
  const vsLast = `100.0 * (p.sold_price - p.last_price) / p.last_price`;
  const vsOrig = `100.0 * (p.sold_price - p.original_price) / p.original_price`;
  return `WITH ${PROPS}, ${BUCKETS(byMonth)}
SELECT ${byMonth ? "to_char(b.month, 'YYYY-MM')" : "NULL"} AS month, ${g} AS grp,
  mode() WITHIN GROUP (ORDER BY p.municipality) AS municipality,
  b.month_end > (SELECT (min(first_seen_at) AT TIME ZONE 'UTC')::date FROM f) AS observed,
  count(*) FILTER (WHERE CASE WHEN b.month_end > ($3::timestamptz AT TIME ZONE 'UTC')::date
      THEN p.active_now AND p.sold_date IS NULL
      ELSE (p.first_seen_at AT TIME ZONE 'UTC') < b.month_end AND (p.last_seen_at AT TIME ZONE 'UTC') >= b.month_end
           AND (p.sold_date IS NULL OR p.sold_date >= b.month_end) END)::int AS inventory,
  count(*) FILTER (WHERE ${inMonth("p.new_at")})::int AS new_listings,
  count(*) FILTER (WHERE p.removed AND p.sold_date IS NULL AND ${inMonth("p.removed_at")})::int AS removed,
  count(*) FILTER (WHERE ${soldIn})::int AS sold,
  count(*) FILTER (WHERE ${soldIn} AND p.sold_date < (p.first_seen_at AT TIME ZONE 'UTC')::date)::int AS sold_before_seen,
  count(p.ended_days) FILTER (WHERE ${inMonth("p.ended_at")})::int AS dom_n,
  count(*) FILTER (WHERE ${inMonth("p.ended_at")} AND p.ended_days IS NULL)::int AS dom_censored,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY p.ended_days) FILTER (WHERE ${inMonth("p.ended_at")}) AS dom_median,
  avg(p.ended_days) FILTER (WHERE ${inMonth("p.ended_at")})::float8 AS dom_mean,
  count(*) FILTER (WHERE ${soldIn} AND p.sold_price > 0 AND p.last_price > 0)::int AS vs_last_n,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ${vsLast}) FILTER (WHERE ${soldIn} AND p.sold_price > 0 AND p.last_price > 0) AS vs_last,
  count(*) FILTER (WHERE ${soldIn} AND p.sold_price > 0 AND p.original_price > 0)::int AS vs_orig_n,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ${vsOrig}) FILTER (WHERE ${soldIn} AND p.sold_price > 0 AND p.original_price > 0) AS vs_orig
FROM b CROSS JOIN p
GROUP BY b.month, b.month_end, grp
ORDER BY b.month DESC, grp`;
}

// Price reductions between consecutive known asking prices; the same cut
// seen on several advertisements of one property counts once.
function reductionSql(dimension: Dimension, byMonth: boolean) {
  const g = GROUP[dimension];
  return `WITH ${PROPS}, r AS (
  SELECT DISTINCT ON (f.property_key, (h.observed_at AT TIME ZONE 'UTC')::date, h.price)
    f.property_key, h.observed_at, h.previous, h.price
  FROM (SELECT listing_id, observed_at, price, lag(price) OVER (PARTITION BY listing_id ORDER BY observed_at) AS previous
        FROM core.listing_price_history WHERE price IS NOT NULL) h
  JOIN f USING (listing_id)
  WHERE h.previous > h.price AND (h.observed_at AT TIME ZONE 'UTC') >= $4::date AND h.observed_at <= $3::timestamptz
  ORDER BY f.property_key, (h.observed_at AT TIME ZONE 'UTC')::date, h.price, h.observed_at
)
SELECT ${byMonth ? "to_char(r.observed_at AT TIME ZONE 'UTC', 'YYYY-MM')" : "NULL"} AS month, ${g} AS grp,
  count(*)::int AS events, count(DISTINCT r.property_key)::int AS properties,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY 100.0 * (r.previous - r.price) / r.previous) AS median_pct,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY r.previous - r.price) AS median_amount
FROM r JOIN p USING (property_key)
GROUP BY 1, 2`;
}

const WINDOW_SQL = `WITH ${PROPS}
SELECT
  (SELECT min(first_seen_at) FROM f) AS started_at,
  (SELECT max(last_seen_at) FROM f) AS last_seen_at,
  (SELECT count(*) FROM f WHERE published_at IS NOT NULL)::int AS published_known,
  (SELECT count(*) FROM ops.import_batches WHERE status = 'loaded' AND source_code IN (SELECT DISTINCT source_code FROM f))::int AS syncs,
  (SELECT max(retrieved_at) FROM ops.import_batches WHERE status = 'loaded' AND source_code IN (SELECT DISTINCT source_code FROM f)) AS last_sync_at,
  count(*) FILTER (WHERE active_now AND sold_date IS NULL)::int AS properties,
  coalesce(sum(active_ads) FILTER (WHERE active_now AND sold_date IS NULL), 0)::int AS ads,
  count(*) FILTER (WHERE unavailable_any AND NOT active_now AND sold_date IS NULL)::int AS unavailable,
  count(*) FILTER (WHERE active_now AND sold_date IS NULL AND in_first_sync)::int AS baseline,
  count(*) FILTER (WHERE new_at IS NOT NULL)::int AS new_since_start,
  count(*) FILTER (WHERE reductions > 0)::int AS reduced,
  count(*) FILTER (WHERE sold_date IS NOT NULL)::int AS sold,
  count(*) FILTER (WHERE active_now AND sold_date IS NULL AND NOT start_unknown)::int AS age_n,
  count(*) FILTER (WHERE active_now AND sold_date IS NULL AND start_unknown)::int AS age_censored,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY floor(extract(epoch FROM last_seen_at - start_at) / 86400))
    FILTER (WHERE active_now AND sold_date IS NULL AND NOT start_unknown) AS age_median
FROM p`;

type Num = number | string | null;
const n = (v: Num) => (v == null ? null : Number(v));

function groupLabel(
  dimension: Dimension,
  group: string,
  municipality: string | null,
) {
  if (dimension === "all") return DIMENSIONS.all;
  if (dimension === "type") return TYPE_LABEL[group] ?? group;
  if (dimension === "postcode")
    return group === "?"
      ? "Óþekkt"
      : `${group}${municipality ? ` ${municipality}` : ""}`;
  return group === "?" ? "Óþekkt" : group;
}

function rows(
  dimension: Dimension,
  main: Record<string, Num>[],
  cuts: Record<string, Num>[],
): MarketRow[] {
  const key = (r: Record<string, Num>) => `${r.month ?? ""}|${r.grp}`;
  const byKey = new Map(cuts.map((c) => [key(c), c]));
  return main.map((r) => {
    const c = byKey.get(key(r));
    const domN = Number(r.dom_n);
    return {
      month: (r.month as string | null) ?? null,
      group: String(r.grp),
      label: groupLabel(
        dimension,
        String(r.grp),
        r.municipality as string | null,
      ),
      observed: Boolean(r.observed),
      inventory: r.observed ? Number(r.inventory) : null,
      newListings: Number(r.new_listings),
      removed: Number(r.removed),
      sold: Number(r.sold),
      soldBeforeSeen: Number(r.sold_before_seen),
      daysOnMarket: {
        median: stat(domN, n(r.dom_median)),
        mean: stat(domN, n(r.dom_mean)),
        censored: Number(r.dom_censored),
      },
      saleVsLast: stat(Number(r.vs_last_n), n(r.vs_last)),
      saleVsOriginal: stat(Number(r.vs_orig_n), n(r.vs_orig)),
      reductions: {
        events: Number(c?.events ?? 0),
        properties: Number(c?.properties ?? 0),
        medianPct: stat(Number(c?.events ?? 0), n(c?.median_pct ?? null)),
        medianAmount: stat(Number(c?.events ?? 0), n(c?.median_amount ?? null)),
      },
    };
  });
}

// Runs read-only queries on one connection without JIT compilation: the
// planner's estimates for these views are high enough to trigger JIT, which
// costs more than the queries themselves (measured 1,4 s vs 0,6 s).
export async function readOnly<T>(
  db: pg.Pool,
  fn: (client: Queryable) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL jit = off");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// The data changes at most every few hours: keep results for ten minutes.
const cache = new Map<
  string,
  { at: number; value: Promise<ListingMarket | null> }
>();
const CACHE_MS = 10 * 60_000;
export function cachedListingMarket(db: pg.Pool, params: MarketParams) {
  const key = `${params.dimension}|${params.period}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = readOnly(db, (c) => listingMarket(c, params));
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

// Null when no listing has been collected inside the scope.
export async function listingMarket(
  db: Queryable,
  params: MarketParams = DEFAULT_MARKET,
  opts: { now?: Date; scope?: string } = {},
): Promise<ListingMarket | null> {
  const now = opts.now ?? new Date();
  const spec = opts.scope ?? postcodeScope().spec;
  const ranges = scopeRanges(spec);
  const base = [ranges?.lo ?? null, ranges?.hi ?? null, now.toISOString()];
  const w = (await db.query(WINDOW_SQL, base)).rows[0];
  if (!w?.started_at) return null;
  // Months reach back to the period start, or to the earliest month with a
  // listing or a confirmed sale of an advertised property.
  const earliest = (
    await db.query<{ d: string | null }>(
      `WITH ${PROPS} SELECT least(min((first_seen_at AT TIME ZONE 'UTC')::date), min(sold_date))::text AS d FROM p`,
      base,
    )
  ).rows[0]?.d;
  const from = periodStart(params.period, now);
  const start = from && earliest && from > earliest ? from : earliest!;
  const args = [...base, start];
  // One after another: the caller may pass a single client (readOnly).
  const monthMain = await db.query(mainSql("all", true), args);
  const monthCuts = await db.query(reductionSql("all", true), args);
  const groupMain = await db.query(mainSql(params.dimension, false), args);
  const groupCuts = await db.query(reductionSql(params.dimension, false), args);
  return {
    params,
    scope: spec,
    window: {
      startedAt: w.started_at,
      lastSeenAt: w.last_seen_at,
      syncs: w.syncs,
      lastSyncAt: w.last_sync_at,
      publishedKnown: w.published_known,
      span: observationSpan(w.started_at, w.last_seen_at),
    },
    current: {
      properties: w.properties,
      ads: w.ads,
      unavailable: w.unavailable,
      baseline: w.baseline,
      newSinceStart: w.new_since_start,
      reducedProperties: w.reduced,
      sold: w.sold,
      age: { median: stat(w.age_n, n(w.age_median)), censored: w.age_censored },
    },
    months: rows("all", monthMain.rows, monthCuts.rows),
    groups: rows(params.dimension, groupMain.rows, groupCuts.rows).sort(
      (a, b) =>
        (b.inventory ?? 0) - (a.inventory ?? 0) ||
        a.label.localeCompare(b.label, "is"),
    ),
  };
}
