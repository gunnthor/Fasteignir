// /eignaleit from the database (D28): the advertisements that listings_sync
// keeps current, one per property, in the shape of the snapshot file's rows
// (lib/listings.ts) so the explorer needs no second code path.
import type pg from "pg";
import { postcodeScope } from "./etl/scope";
import { readOnly, scopeRanges, TYPE_LABEL } from "./listing-analytics";
import type { ListingType } from "./listings";

export type MapListing = {
  id: string;
  address: string;
  postcode: string;
  town: string;
  category: string;
  type: ListingType;
  size: number | null;
  rooms: number | null;
  bedrooms: number | null;
  price: number | null;
  // Cover photo, hotlinked from the source (D31).
  image: string | null;
  coordinates: [number, number] | null;
  firstSeen: string;
  // The registered unit, when the advertisement was matched to one.
  fastnum: string | null;
  // Our advertisement page (/auglysingar/[id]).
  listingId: number;
};

// The explorer's types: terraced houses count as "Sérbýli" there.
const EXPLORER_TYPE: Record<string, ListingType> = {
  apartment: "apartment",
  house: "house",
  terraced: "house",
};

type DbRow = {
  id: string;
  listing_id: number | string;
  image: string | null;
  address_text: string;
  postcode: string | null;
  municipality: string | null;
  property_type: string | null;
  size: number | null;
  rooms: number | null;
  bedrooms: number | null;
  price: number | null;
  lon: number | null;
  lat: number | null;
  first_seen_at: string; // ISO (lib/db/pool.ts parses timestamptz)
  last_seen_at: string;
  fastnum: string | null;
};

// Active (or reserved) advertisements in the postcode scope. A property that
// several agencies advertise appears once: its most recently seen listing.
// Location: the advertisement's own point, else its staðfang's. Without a
// point of its own a listing gets a heinum only from an exact street, number
// and postcode match, so the address point is used even when the unit is
// still under review (only a rejected match is ignored).
export const MAP_FEED_SQL = `
SELECT DISTINCT ON (l.property_key)
  l.provider_listing_id AS id, l.address_text, l.postcode, l.municipality, l.property_type,
  l.area_m2::float8 AS size, l.rooms::float8 AS rooms, l.bedrooms::float8 AS bedrooms,
  nullif(l.current_price, 0)::float8 AS price,
  ST_X(coalesce(l.geom, ad.geom)) AS lon, ST_Y(coalesce(l.geom, ad.geom)) AS lat,
  l.first_seen_at, l.last_seen_at, l.listing_id, coalesce(l.image_url, d.thumbnails[1]) AS image,
  CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.fastnum END AS fastnum
FROM (
  SELECT * FROM core.listings
  WHERE NOT fixture AND source_code = $3 AND status IN ('active', 'reserved')
    AND ($1::int[] IS NULL OR (postcode ~ '^[0-9]{3}$'
      AND EXISTS (SELECT 1 FROM unnest($1::int[], $2::int[]) r(lo, hi) WHERE postcode::int BETWEEN r.lo AND r.hi)))
) l
LEFT JOIN core.addresses ad
  ON ad.heinum = l.heinum AND l.match_status IS DISTINCT FROM 'rejected'
LEFT JOIN core.listing_details d ON d.listing_id = l.listing_id
ORDER BY l.property_key, l.last_seen_at DESC, l.listing_id DESC`;

export function toMapListing(r: DbRow): MapListing {
  const type = EXPLORER_TYPE[r.property_type ?? ""] ?? "other";
  return {
    id: r.id,
    // "Borgartún 24A (207), 105 Reykjavík": the place has its own fields.
    address: r.address_text.replace(/,\s*\d{3}(?:\s.*)?$/u, ""),
    postcode: r.postcode ?? "",
    town: r.municipality ?? "",
    category: TYPE_LABEL[r.property_type ?? "other"] ?? TYPE_LABEL.other,
    type,
    size: r.size,
    rooms: r.rooms,
    bedrooms: r.bedrooms,
    price: r.price,
    image: r.image,
    coordinates:
      r.lon != null && r.lat != null ? [Number(r.lon), Number(r.lat)] : null,
    firstSeen: r.first_seen_at,
    fastnum: r.fastnum,
    listingId: Number(r.listing_id),
  };
}

export async function databaseListings(
  db: pg.Pool,
  opts: { scope?: string; source?: string } = {},
): Promise<{ listings: MapListing[]; scrapedAt: string | null }> {
  const ranges = scopeRanges(opts.scope ?? postcodeScope().spec);
  const rows = await readOnly(db, async (c) => {
    const r = await c.query<DbRow>(MAP_FEED_SQL, [
      ranges?.lo ?? null,
      ranges?.hi ?? null,
      opts.source ?? "listings_visir",
    ]);
    return r.rows;
  });
  let last = 0;
  for (const r of rows) last = Math.max(last, Date.parse(r.last_seen_at));
  return {
    listings: rows.map(toMapListing),
    scrapedAt: last ? new Date(last).toISOString() : null,
  };
}

// The data changes at most every three hours: keep it for ten minutes.
const CACHE_MS = 10 * 60_000;
let cached:
  { at: number; value: ReturnType<typeof databaseListings> } | undefined;
export function cachedDatabaseListings(db: pg.Pool) {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value = databaseListings(db);
  value.catch(() => (cached = undefined));
  cached = { at: Date.now(), value };
  return value;
}
