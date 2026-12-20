// Matches listings to official addresses and property units and records
// uncertain candidates for manual review. Never overwrites a match that an
// administrator accepted or rejected.
import type pg from "pg";
import { addressKey, parseAddress } from "../../matching/address";
import {
  matchProperty,
  type AddressCandidate,
  type UnitCandidate,
} from "../../matching/property";

type Pending = {
  listing_id: number;
  street: string | null;
  house_number: string | null;
  unit_designation: string | null;
  postcode: string | null;
  address_text: string;
  property_type: "apartment" | "house" | "terraced" | "other" | null;
  area_m2: number | null;
  source_fastnum: string | null;
  lon: number | null;
  lat: number | null;
};

export async function matchListings(
  client: pg.ClientBase,
  opts: { all?: boolean; threshold?: number } = {},
) {
  const pending = await client.query<Pending>(
    `SELECT listing_id, street, house_number, unit_designation, postcode, address_text, property_type, area_m2,
       source_fastnum, ST_X(geom) AS lon, ST_Y(geom) AS lat
     FROM core.listings
     WHERE coalesce(match_status, '') NOT IN ('accepted', 'rejected') ${opts.all ? "" : "AND matched_at IS NULL"}`,
  );
  if (!pending.rowCount) return { matched: 0, review: 0, unmatched: 0 };
  const postcodes = [
    ...new Set(pending.rows.map((r) => r.postcode).filter(Boolean)),
  ] as string[];
  const settings = await client.query<{ value: number }>(
    "SELECT value::text::numeric AS value FROM ops.system_settings WHERE key = 'matching.auto_accept_threshold'",
  );
  const threshold = opts.threshold ?? settings.rows[0]?.value ?? 0.8;

  // Candidate addresses and aliases in the listings' postcodes (or all when unknown).
  const addresses = await client.query<AddressCandidate & { alias: string }>(
    `SELECT a.heinum, k.alias_key AS key, a.postcode, ST_X(a.geom) AS lon, ST_Y(a.geom) AS lat
     FROM core.address_aliases k JOIN core.addresses a ON a.heinum = k.heinum
     WHERE a.removed_batch_id IS NULL AND ($1::text[] IS NULL OR a.postcode = ANY($1::text[]))
     UNION
     SELECT a.heinum, a.normalized_key, a.postcode, ST_X(a.geom), ST_Y(a.geom)
     FROM core.addresses a WHERE a.removed_batch_id IS NULL AND ($1::text[] IS NULL OR a.postcode = ANY($1::text[]))`,
    [pending.rows.some((r) => !r.postcode) ? null : postcodes],
  );
  const byKey = new Map<string, AddressCandidate[]>();
  for (const a of addresses.rows) {
    const list = byKey.get(a.key) ?? [];
    if (!list.some((x) => x.heinum === a.heinum)) list.push(a);
    byKey.set(a.key, list);
  }
  const heinums = [...new Set(addresses.rows.map((a) => a.heinum))];
  const units = await client.query<UnitCandidate & { heinum: string }>(
    `SELECT fastnum, heinum, fepilog, property_type AS "propertyType", area_m2 AS "areaM2"
     FROM core.property_units WHERE heinum = ANY($1::text[])`,
    [heinums],
  );
  const byHeinum = new Map<string, UnitCandidate[]>();
  for (const u of units.rows) {
    const list = byHeinum.get(u.heinum) ?? [];
    list.push(u);
    byHeinum.set(u.heinum, list);
  }
  const fastnums = pending.rows
    .map((r) => r.source_fastnum)
    .filter(Boolean) as string[];
  const official = fastnums.length
    ? await client.query<UnitCandidate>(
        `SELECT fastnum, heinum, fepilog, property_type AS "propertyType", area_m2 AS "areaM2" FROM core.property_units WHERE fastnum = ANY($1::text[])`,
        [fastnums],
      )
    : { rows: [] as UnitCandidate[] };
  const byFastnum = new Map(official.rows.map((u) => [u.fastnum, u]));
  // Staðföng within 25 m of listings that have exact coordinates: review
  // suggestions only, never accepted automatically.
  const near = await client.query<AddressCandidate & { listing_id: number }>(
    `SELECT l.listing_id, a.heinum, a.normalized_key AS key, a.postcode, ST_X(a.geom) AS lon, ST_Y(a.geom) AS lat
     FROM core.listings l
     JOIN LATERAL (
       SELECT * FROM core.addresses a
       WHERE a.removed_batch_id IS NULL AND a.geom IS NOT NULL
         -- Index-friendly box first (0.001° ≥ 48 m at 64°N), then true metres.
         AND a.geom && ST_Expand(l.geom, 0.001)
         AND ST_DWithin(a.geom::geography, l.geom::geography, 25)
       ORDER BY a.geom <-> l.geom LIMIT 5
     ) a ON true
     WHERE l.listing_id = ANY($1::bigint[]) AND l.geom IS NOT NULL AND coalesce(l.location_precision, 'exact') = 'exact'`,
    [pending.rows.map((r) => r.listing_id)],
  );
  const nearBy = new Map<number, AddressCandidate[]>();
  for (const a of near.rows)
    nearBy.set(a.listing_id, [...(nearBy.get(a.listing_id) ?? []), a]);

  let matched = 0,
    review = 0,
    unmatched = 0;
  for (const l of pending.rows) {
    const address =
      [
        [l.street, l.house_number].filter(Boolean).join(" "),
        l.unit_designation ? `íbúð ${l.unit_designation}` : null,
      ]
        .filter(Boolean)
        .join(", ") || l.address_text;
    const m = matchProperty(
      {
        fastnum: l.source_fastnum,
        address,
        postcode: l.postcode,
        unit: l.unit_designation,
        areaM2: l.area_m2,
        propertyType: l.property_type,
        lon: l.lon,
        lat: l.lat,
      },
      {
        addressesByKey: (k) => byKey.get(k) ?? [],
        unitsByHeinum: (h) => byHeinum.get(h) ?? [],
        unitByFastnum: (f) => byFastnum.get(f) ?? null,
        nearestAddresses: () => nearBy.get(l.listing_id) ?? [],
      },
      threshold,
    );
    const accepted = m.status === "auto_accepted";
    if (accepted) matched++;
    else if (m.status === "pending_review") review++;
    else unmatched++;
    // The building is known when the address is certain, even if the flat is not.
    const heinum = accepted ? m.heinum : m.addressHeinum;
    const fastnum = accepted ? m.fastnum : null;
    // Unit designation written into the heading ("Breiðhöfði 15 (202)").
    const unit = l.unit_designation ?? parseAddress(address)?.unit ?? null;
    const key = fastnum
      ? `fn:${fastnum}`
      : heinum && unit
        ? `ad:${heinum}|${unit.replace(/^0+/u, "")}`
        : null;
    await client.query(
      `UPDATE core.listings SET fastnum = $2, heinum = $3, match_method = $4, match_confidence = $5, match_status = $6,
         matched_at = now(), property_key = coalesce($7, 'src:' || source_code || ':' || provider_listing_id),
         unit_designation = coalesce(unit_designation, $8), updated_at = now()
       WHERE listing_id = $1`,
      [
        l.listing_id,
        fastnum,
        heinum,
        m.method,
        m.confidence,
        m.status === "unmatched" ? "unmatched" : m.status,
        key,
        unit,
      ],
    );
    if (m.status === "pending_review")
      for (const c of m.candidates)
        await client.query(
          `INSERT INTO staging.match_candidates (source_type, source_key, target_type, target_key, method, confidence, status, detail)
           VALUES ('listing', $1, $2, $3, $4, $5, 'pending_review', $6)
           ON CONFLICT (source_type, source_key, target_type, target_key) DO UPDATE SET method = excluded.method,
             confidence = excluded.confidence, detail = excluded.detail
           WHERE staging.match_candidates.status = 'pending_review'`,
          [
            String(l.listing_id),
            c.targetType === "address" ? "address" : "property_unit",
            c.key,
            m.method,
            m.confidence,
            JSON.stringify({ reason: c.reason, note: m.note, address }),
          ],
        );
  }
  // Cross-id relisting: a new advertisement for a property whose earlier
  // advertisement was removed within the last year.
  await client.query(
    `UPDATE core.listings n SET relist_of = o.listing_id
     FROM core.listings o
     WHERE n.relist_of IS NULL AND n.property_key NOT LIKE 'src:%' AND o.property_key = n.property_key
       AND o.listing_id <> n.listing_id AND o.status = 'removed' AND o.removed_at < n.first_seen_at
       AND o.removed_at > n.first_seen_at - interval '365 days' AND n.fixture = o.fixture`,
  );
  return { matched, review, unmatched };
}

export { addressKey };
