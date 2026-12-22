// Nearby recent sales and active advertisements around one property (§18
// "Nearby recent sales", "Nearby active listings"). Distances are measured
// from the property's staðfang point; a staðfang without an agreed point
// (address_location_ambiguous) has no neighbourhood here.
import type pg from "pg";

export const NEARBY_RADIUS_M = 500;
export const NEARBY_MONTHS = 12;

export type NearbySale = {
  faerslunumer: string;
  fastnum: string;
  address: string;
  contract_date: string;
  price_isk: number;
  area_m2: number | null;
  property_type: string | null;
  distance_m: number;
  lon: number;
  lat: number;
};
export type NearbyListing = {
  listing_id: number;
  fastnum: string | null;
  address: string;
  status: string;
  current_price: number | null;
  area_m2: number | null;
  property_type: string | null;
  first_seen_at: string;
  url: string | null;
  distance_m: number;
  lon: number;
  lat: number;
};
export type Nearby = {
  located: boolean;
  // The property's staðfang point when located.
  point: { lon: number; lat: number } | null;
  sales: NearbySale[];
  listings: NearbyListing[];
};

// Degrees of latitude and longitude that cover the radius at Icelandic
// latitudes (cos 66° ≈ 0,41), used as an index-friendly box before the exact
// geography distance.
const box = (m: number) => m / 111_320 / Math.cos((66.6 * Math.PI) / 180);

export async function nearby(
  db: pg.Pool,
  fastnum: string,
  opts: { radius?: number; months?: number; limit?: number } = {},
): Promise<Nearby> {
  const radius = opts.radius ?? NEARBY_RADIUS_M;
  const months = opts.months ?? NEARBY_MONTHS;
  const limit = opts.limit ?? 8;
  const me = await db.query<{ lon: number | null; lat: number | null }>(
    `SELECT ST_X(a.geom) AS lon, ST_Y(a.geom) AS lat FROM core.property_units u JOIN core.addresses a ON a.heinum = u.heinum
     WHERE u.fastnum = $1`,
    [fastnum],
  );
  const at = me.rows[0];
  if (at?.lon == null || at.lat == null)
    return { located: false, point: null, sales: [], listings: [] };
  const [sales, listings] = await Promise.all([
    db.query<NearbySale>(
      `WITH me AS (
         SELECT a.geom FROM core.property_units u JOIN core.addresses a ON a.heinum = u.heinum WHERE u.fastnum = $1
       )
       SELECT t.faerslunumer, pu.fastnum, coalesce(pu.address_text, a.street || ' ' || a.house_number) AS address,
         t.contract_date::text, t.price_isk, pu.area_m2::float8 AS area_m2, pu.property_type,
         round(ST_Distance(a.geom::geography, me.geom::geography))::int AS distance_m,
         ST_X(a.geom) AS lon, ST_Y(a.geom) AS lat
       FROM me JOIN core.addresses a ON a.geom && ST_Expand(me.geom, $4)
       JOIN core.property_units pu ON pu.heinum = a.heinum
       JOIN core.transaction_properties tp ON tp.fastnum = pu.fastnum
       JOIN core.transactions t ON t.faerslunumer = tp.faerslunumer
       WHERE ST_DWithin(a.geom::geography, me.geom::geography, $2) AND pu.fastnum <> $1
         AND t.removed_batch_id IS NULL AND t.suitable_for_valuation AND t.probable_duplicate_of IS NULL
         AND t.contract_date >= current_date - make_interval(months => $3)
       ORDER BY t.contract_date DESC, distance_m LIMIT $5`,
      [fastnum, radius, months, box(radius), limit],
    ),
    db.query<NearbyListing>(
      `WITH me AS (
         SELECT a.geom FROM core.property_units u JOIN core.addresses a ON a.heinum = u.heinum WHERE u.fastnum = $1
       )
       SELECT l.listing_id, l.fastnum, l.address_text AS address, l.status, l.current_price, l.area_m2::float8 AS area_m2,
         l.property_type, l.first_seen_at, l.url,
         round(ST_Distance(coalesce(l.geom, a.geom)::geography, me.geom::geography))::int AS distance_m,
         ST_X(coalesce(l.geom, a.geom)) AS lon, ST_Y(coalesce(l.geom, a.geom)) AS lat
       FROM me JOIN core.listings l ON NOT l.fixture AND l.status IN ('active', 'reserved')
       LEFT JOIN core.addresses a ON a.heinum = l.heinum
       WHERE coalesce(l.geom, a.geom) && ST_Expand(me.geom, $3)
         AND ST_DWithin(coalesce(l.geom, a.geom)::geography, me.geom::geography, $2)
         AND l.fastnum IS DISTINCT FROM $1
       ORDER BY distance_m, l.first_seen_at DESC LIMIT $4`,
      [fastnum, radius, box(radius), limit],
    ),
  ]);
  return {
    located: true,
    point: { lon: Number(at.lon), lat: Number(at.lat) },
    sales: sales.rows,
    listings: listings.rows,
  };
}
