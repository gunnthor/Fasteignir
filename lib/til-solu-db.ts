// /til-solu (Eignavakt's map) from the database: the advertisements that the
// worker's listings_sync keeps current (D27) in the snapshot's Listing shape,
// so the explorer, filters and cards need no second code path (D32). Like
// /eignaleit (D28) and /auglysingar (D18), only signed-in users get them.
import type pg from "pg";
import { databaseConfigured } from "./db/pool";
import { getConfig } from "./eignavakt-config";
import { postcodeScope } from "./etl/scope";
import { readOnly, scopeRanges } from "./listing-analytics";
import type { Renovation } from "./listing-renovations";
import type {
  Listing,
  ListingSnapshot,
  ListingStatus,
  ListingType,
  ProviderSyncStatus,
} from "./listing-types";

// The Eignavakt store stays the source when one is configured (alerts and
// the local fixtures run on its snapshot); without one, as on the server,
// the database is.
export const tilSoluFromDatabase = () =>
  databaseConfigured() && !getConfig().store;

// The Vísir provider's id, so keys match the snapshot path (`visir:<id>`)
// and ?eign= links keep working.
export const DB_PROVIDER = "visir";
const SOURCE = "listings_visir";
// listings_sync runs every three hours on the server.
const INTERVAL_HOURS = 3;

type Row = {
  listing_id: string;
  id: string;
  url: string;
  status: string;
  provider_status: string | null;
  street: string | null;
  house_number: string | null;
  unit_designation: string | null;
  postcode: string | null;
  municipality: string | null;
  address_text: string;
  property_type: string | null;
  size: number | null;
  rooms: number | null;
  bedrooms: number | null;
  built: number | null;
  price: number | null;
  lon: number | null;
  lat: number | null;
  first_seen_at: string;
  last_seen_at: string;
  missing_runs: number;
  fastnum: string | null;
  property_key: string | null;
  image: string | null;
  agency: string | null;
  prices: { at: string; price: number }[] | null;
  works:
    | {
        component: Renovation["component"];
        action: Renovation["action"];
        scope: Renovation["scope"];
        stage: Renovation["stage"];
        extent: Renovation["extent"];
        from: number | null;
        to: number | null;
        estimated: boolean;
        confidence: Renovation["confidence"];
        verified: boolean;
        evidence: string | null;
        discovered: string;
      }[]
    | null;
};

const COLUMNS = `
  l.listing_id, l.provider_listing_id AS id, l.url, l.status, l.provider_status,
  l.street, l.house_number, l.unit_designation, l.postcode, l.municipality, l.address_text,
  l.property_type, l.area_m2::float8 AS size, l.rooms::float8 AS rooms,
  l.bedrooms::float8 AS bedrooms, coalesce(l.built_year, d.built_year) AS built,
  nullif(l.current_price, 0)::float8 AS price,
  ST_X(coalesce(l.geom, ad.geom)) AS lon, ST_Y(coalesce(l.geom, ad.geom)) AS lat,
  l.first_seen_at, l.last_seen_at, l.missing_runs,
  CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.fastnum END AS fastnum,
  l.property_key, coalesce(l.image_url, d.thumbnails[1]) AS image, l.agency,
  (SELECT json_agg(json_build_object('at', h.observed_at, 'price', h.price) ORDER BY h.observed_at)
     FROM (SELECT observed_at, price FROM core.listing_price_history
           WHERE listing_id = l.listing_id ORDER BY observed_at DESC LIMIT 12) h) AS prices,
  (SELECT json_agg(json_build_object(
       'component', r.component, 'action', r.action, 'scope', r.scope, 'stage', r.stage,
       'extent', r.extent, 'from', r.year_from, 'to', r.year_to, 'estimated', r.estimated,
       'confidence', r.confidence, 'verified', r.verification_status = 'verified',
       'evidence', r.evidence, 'discovered', r.discovered_at) ORDER BY r.renovation_id)
     FROM core.renovation_events r
     WHERE r.listing_id = l.listing_id AND r.verification_status <> 'rejected') AS works`;

// Joins: the staðfang point when the advertisement has none of its own (as
// D28; a rejected match is ignored) and the advertisement page (D31).
const JOINS = `
LEFT JOIN core.addresses ad
  ON ad.heinum = l.heinum AND l.match_status IS DISTINCT FROM 'rejected'
LEFT JOIN core.listing_details d ON d.listing_id = l.listing_id`;

// Active or reserved advertisements in the postcode scope, one per property
// (its most recently seen advertisement), as on /eignaleit.
export const TIL_SOLU_SQL = `
SELECT DISTINCT ON (l.property_key) ${COLUMNS}
FROM (
  SELECT * FROM core.listings
  WHERE NOT fixture AND source_code = $3 AND status IN ('active', 'reserved')
    AND ($1::int[] IS NULL OR (postcode ~ '^[0-9]{3}$'
      AND EXISTS (SELECT 1 FROM unnest($1::int[], $2::int[]) r(lo, hi) WHERE postcode::int BETWEEN r.lo AND r.hi)))
) l ${JOINS}
ORDER BY l.property_key, l.last_seen_at DESC, l.listing_id DESC`;

// Every advertisement of one key or one registered unit, whatever its status.
const HISTORY_SQL = `
SELECT ${COLUMNS}
FROM core.listings l ${JOINS}
WHERE NOT l.fixture AND l.source_code = $1
  AND (l.provider_listing_id = $2 OR ($3::text IS NOT NULL AND l.fastnum = $3
       AND l.match_status IN ('auto_accepted', 'accepted')))
ORDER BY l.first_seen_at DESC
LIMIT 51`;

const STATUS: Record<string, ListingStatus> = {
  active: "active",
  reserved: "reserved",
  unavailable: "unavailable",
  removed: "withdrawn",
  out_of_scope: "withdrawn",
  sold_reported: "sold",
  sold_confirmed: "sold",
};
const TYPES = new Set<ListingType>(["apartment", "house", "terraced", "other"]);
const iso = (t: string) => new Date(t).toISOString();

// Listings first seen within an hour of the source's first sync were already
// on the market then (D32).
const BASELINE_MS = 3_600_000;

export function toListing(r: Row, firstSync: number | null = null): Listing {
  const status = STATUS[r.status] ?? "unknown",
    firstSeen = iso(r.first_seen_at),
    lastSeen = iso(r.last_seen_at),
    fastnum = r.fastnum,
    baseline =
      firstSync !== null && Date.parse(firstSeen) - firstSync < BASELINE_MS;
  // "Borgartún 24A (207), 105 Reykjavík" when the parts are missing.
  const street = r.street ?? r.address_text.replace(/,\s*\d{3}(?:\s.*)?$/u, "");
  return {
    key: `${DB_PROVIDER}:${r.id}`,
    canonical: fastnum
      ? `fn:${fastnum}`
      : r.property_key
        ? `pk:${r.property_key}`
        : `p:${DB_PROVIDER}:${r.id}`,
    provider: DB_PROVIDER,
    providerId: r.id,
    url: r.url,
    adPage: `/auglysingar/${r.listing_id}`,
    status,
    providerStatus: r.provider_status,
    address: {
      street,
      number: r.street ? r.house_number : null,
      unit: r.unit_designation,
      postcode: r.postcode,
      municipality: r.municipality,
    },
    // The agency's point or the staðfang of an exact address match; both
    // locate the building, so both count as exact.
    location:
      r.lon != null && r.lat != null
        ? { coordinates: [Number(r.lon), Number(r.lat)], precision: "exact" }
        : null,
    price: r.price,
    type: TYPES.has(r.property_type as ListingType)
      ? (r.property_type as ListingType)
      : r.property_type
        ? "other"
        : null,
    size: r.size,
    rooms: r.rooms,
    bedrooms: r.bedrooms,
    built: r.built,
    fastnum,
    openHouse: null,
    image: r.image,
    sourceUpdated: null,
    agency: r.agency,
    firstSeen,
    lastSeen,
    lastVerified: lastSeen,
    missingRuns: r.missing_runs,
    priceHistory: (r.prices ?? []).map((p) => ({
      at: iso(p.at),
      price: Number(p.price),
    })),
    // Seen continuously since first seen: the days on market count from it,
    // unknown for listings already advertised at the first sync.
    ...(baseline
      ? { baseline }
      : { statusHistory: [{ at: firstSeen, status }] }),
    renovations: (r.works ?? []).map((w) => ({
      component: w.component,
      action: w.action,
      scope: w.scope,
      stage: w.stage,
      extent: w.extent,
      from: w.from,
      to: w.to,
      estimated: w.estimated,
      confidence: w.confidence,
      verified: w.verified,
      ...(w.evidence ? { evidence: w.evidence } : {}),
      discoveredAt: iso(w.discovered),
    })),
    fixture: false,
  };
}

async function firstSyncAt(
  c: { query: pg.Pool["query"] },
  source: string,
): Promise<number | null> {
  const r = await c.query<{ at: string | null }>(
    "SELECT min(first_seen_at) AS at FROM core.listings WHERE source_code = $1 AND NOT fixture",
    [source],
  );
  return r.rows[0]?.at ? Date.parse(r.rows[0].at) : null;
}

// The newest observation stands in for the last successful sync: when
// listings_sync stops succeeding it stops moving and the page warns.
function providerStatus(listings: Listing[]): ProviderSyncStatus {
  let last = 0;
  for (const l of listings) last = Math.max(last, Date.parse(l.lastSeen));
  const at = last ? new Date(last).toISOString() : null;
  return {
    provider: DB_PROVIDER,
    name: "Fasteignir.is",
    attribution: "Fasteignir.is",
    fixture: false,
    lastAttempt: at,
    lastSuccess: at,
    lastError: null,
    failures: 0,
    active: listings.length,
    rejected: 0,
    expectedIntervalHours: INTERVAL_HOURS,
  };
}

export async function databaseSnapshot(
  db: pg.Pool,
  opts: { scope?: string; source?: string } = {},
): Promise<ListingSnapshot> {
  const ranges = scopeRanges(opts.scope ?? postcodeScope().spec);
  const source = opts.source ?? SOURCE;
  const { rows, firstSync } = await readOnly(db, async (c) => ({
    rows: (
      await c.query<Row>(TIL_SOLU_SQL, [
        ranges?.lo ?? null,
        ranges?.hi ?? null,
        source,
      ])
    ).rows,
    firstSync: await firstSyncAt(c, source),
  }));
  const listings = rows.map((r) => toListing(r, firstSync));
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    providers: listings.length ? [providerStatus(listings)] : [],
    listings,
  };
}

// The data changes at most every three hours: keep it for ten minutes.
const CACHE_MS = 10 * 60_000;
let cached: { at: number; value: Promise<ListingSnapshot> } | undefined;
export function cachedDatabaseSnapshot(db: pg.Pool) {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value = databaseSnapshot(db);
  value.catch(() => (cached = undefined));
  cached = { at: Date.now(), value };
  return value;
}

// Advertisement history for one key (`visir:<id>`) or one fastanúmer.
export async function databaseHistory(
  db: pg.Pool,
  query: { key: string } | { fastnum: string },
  opts: { source?: string } = {},
): Promise<{ listings: Listing[]; truncated: boolean }> {
  const id =
    "key" in query
      ? query.key.startsWith(`${DB_PROVIDER}:`)
        ? query.key.slice(DB_PROVIDER.length + 1)
        : null
      : null;
  const fastnum = "fastnum" in query ? query.fastnum : null;
  if (!id && !fastnum) return { listings: [], truncated: false };
  const source = opts.source ?? SOURCE;
  const { rows, firstSync } = await readOnly(db, async (c) => ({
    rows: (await c.query<Row>(HISTORY_SQL, [source, id ?? "", fastnum])).rows,
    firstSync: await firstSyncAt(c, source),
  }));
  return {
    listings: rows.slice(0, 50).map((r) => toListing(r, firstSync)),
    truncated: rows.length > 50,
  };
}
