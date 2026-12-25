// One advertisement as the site shows it (/auglysingar/[id], D31): the
// stored listing, its derived facts (analytics.listing_facts), the page read
// by the listing_details job (photos, description, features) and its history.
// Server only; signed-in users only (the source is unlicensed).
import type { Queryable } from "./db/pool";
import { TYPE_LABEL } from "./listing-analytics";
import { COMPONENT } from "./listing-renovations";
import { renovationSummaries } from "./listing-search";

export type AdPhoto = { large: string; thumb: string };

export type AdView = {
  listingId: number;
  providerListingId: string;
  source: string;
  url: string | null;
  status: string;
  address: string;
  postcode: string | null;
  municipality: string | null;
  type: string;
  typeLabel: string;
  category: string | null;
  price: number | null;
  originalPrice: number | null;
  pricePerM2: number | null;
  areaM2: number | null;
  rooms: number | null;
  bedrooms: number | null;
  firstSeen: string;
  lastSeen: string;
  removedAt: string | null;
  days: number;
  daysKnown: boolean;
  reductions: number;
  fastnum: string | null; // matched registered unit
  statedFastnum: string | null; // as the advertisement states it
  registerBuiltYear: number | null;
  agency: string | null;
  soldPrice: number | null;
  soldDate: string | null;
  estimate: {
    central: number;
    low: number | null;
    high: number | null;
    on: string;
    // "listing": from the advertisement's own facts (D43).
    basis: "unit" | "listing";
    // No construction year given: valued as a new building (D43).
    builtAssumed: boolean;
    // The page's fasteignamat went into it.
    assessed: boolean;
  } | null;
  photos: AdPhoto[];
  details: {
    fetchedAt: string;
    description: string | null;
    features: string[];
    // Named in the description only (lib/listing-features.ts).
    described: string[];
    builtYear: number | null;
    bathrooms: number | null;
    fasteignamat: number | null;
    brunabotamat: number | null;
    encumbrances: number | null;
    listedOn: string | null;
  } | null;
  priceHistory: { at: string; price: number | null }[];
  events: { at: string; event: string }[];
  works: { label: string; year: number | null; verified: boolean }[];
  otherAds: {
    listingId: number;
    agency: string | null;
    status: string;
    price: number | null;
  }[];
};

const n = (v: unknown) => (v == null ? null : Number(v));

export async function loadAd(
  db: Queryable,
  listingId: number,
): Promise<AdView | null> {
  const r = await db.query(
    `SELECT l.listing_id, l.provider_listing_id, l.source_code, l.url, l.status, l.address_text, l.postcode,
       l.municipality, coalesce(l.property_type, 'other') AS property_type, l.area_m2, l.rooms, l.bedrooms,
       l.first_seen_at, l.last_seen_at, l.removed_at, l.original_price, l.current_price, l.agency,
       l.source_fastnum, l.image_url, l.sold_price, l.sold_date, l.property_key,
       f.price_per_m2, f.days_on_market, f.days_known, f.reductions, f.fastnum, f.built_year,
       d.fetched_at, d.description, d.images, d.thumbnails, d.features, d.described_features, d.built_year AS ad_built_year,
       d.bathrooms, d.fasteignamat, d.brunabotamat, d.encumbrances, d.listed_on::text AS listed_on,
       d.agency AS ad_agency
     FROM core.listings l
     LEFT JOIN analytics.listing_facts f USING (listing_id)
     LEFT JOIN core.listing_details d USING (listing_id)
     WHERE l.listing_id = $1 AND NOT l.fixture`,
    [listingId],
  );
  const x = r.rows[0];
  if (!x) return null;
  // One after another: the caller may pass one read-only client, and pg
  // will refuse overlapping queries on a client (pg@9).
  const prices = await db.query(
    `SELECT observed_at AS at, price FROM core.listing_price_history WHERE listing_id = $1 ORDER BY observed_at`,
    [listingId],
  );
  const events = await db.query(
    `SELECT at, event FROM core.listing_status_history WHERE listing_id = $1 ORDER BY at, event_id`,
    [listingId],
  );
  // The unit's estimate, else the one from the advertisement's own facts
  // (D43: unmatched, or the unit has none).
  const estimate = await db.query(
    `(SELECT central, low, high, valued_on::text AS on, 'unit' AS basis,
        coalesce((inputs->>'built_assumed')::boolean, false) AS built_assumed,
        coalesce((inputs->>'assessed')::boolean, false) AS assessed, 1 AS pref
      FROM analytics.property_valuations
      WHERE $2::text IS NOT NULL AND fastnum = $2 AND available ORDER BY valued_on DESC, model DESC LIMIT 1)
     UNION ALL
     (SELECT central, low, high, valued_on::text AS on, 'listing' AS basis,
        coalesce((inputs->>'built_assumed')::boolean, false) AS built_assumed,
        coalesce((inputs->>'assessed')::boolean, false) AS assessed, 2 AS pref
      FROM analytics.listing_valuations WHERE listing_id = $1 AND available)
     ORDER BY pref LIMIT 1`,
    [listingId, x.fastnum ?? null],
  );
  const works = await renovationSummaries(db, [listingId]);
  const others = await db.query(
    `SELECT listing_id, agency, status, current_price FROM core.listings
     WHERE property_key = $1 AND listing_id <> $2 AND NOT fixture AND property_key NOT LIKE 'src:%'
     ORDER BY last_seen_at DESC LIMIT 10`,
    [x.property_key, listingId],
  );
  const images: string[] = x.images ?? [];
  const thumbs: string[] = x.thumbnails ?? [];
  const photos: AdPhoto[] = images.length
    ? images.map((large, i) => ({ large, thumb: thumbs[i] ?? large }))
    : x.image_url
      ? [{ large: x.image_url, thumb: x.image_url }]
      : [];
  const e = estimate.rows[0];
  return {
    listingId: Number(x.listing_id),
    providerListingId: x.provider_listing_id,
    source: x.source_code,
    url: x.url,
    status: x.status,
    address: x.address_text,
    postcode: x.postcode,
    municipality: x.municipality,
    type: x.property_type,
    typeLabel: TYPE_LABEL[x.property_type] ?? x.property_type,
    category: null,
    price: n(x.current_price),
    originalPrice: n(x.original_price),
    pricePerM2: n(x.price_per_m2),
    areaM2: n(x.area_m2),
    rooms: n(x.rooms),
    bedrooms: n(x.bedrooms),
    firstSeen: x.first_seen_at,
    lastSeen: x.last_seen_at,
    removedAt: x.removed_at,
    days: Number(x.days_on_market ?? 0),
    daysKnown: Boolean(x.days_known),
    reductions: Number(x.reductions ?? 0),
    fastnum: x.fastnum,
    statedFastnum: x.source_fastnum,
    registerBuiltYear: n(x.built_year),
    agency: x.ad_agency ?? x.agency,
    soldPrice: n(x.sold_price),
    soldDate: x.sold_date,
    estimate: e
      ? {
          central: Number(e.central),
          low: n(e.low),
          high: n(e.high),
          on: String(e.on),
          basis: e.basis === "listing" ? "listing" : "unit",
          builtAssumed: Boolean(e.built_assumed),
          assessed: Boolean(e.assessed),
        }
      : null,
    photos,
    details: x.fetched_at
      ? {
          fetchedAt: x.fetched_at,
          description: x.description,
          features: x.features ?? [],
          described: ((x.described_features ?? []) as string[]).filter(
            (f) => !(x.features ?? []).includes(f),
          ),
          builtYear: n(x.ad_built_year),
          bathrooms: n(x.bathrooms),
          fasteignamat: n(x.fasteignamat),
          brunabotamat: n(x.brunabotamat),
          encumbrances: n(x.encumbrances),
          listedOn: x.listed_on,
        }
      : null,
    priceHistory: prices.rows.map((p) => ({ at: p.at, price: n(p.price) })),
    events: events.rows.map((v) => ({ at: v.at, event: v.event })),
    works: (works.get(listingId) ?? []).map((w) => ({
      label: COMPONENT[w.component as keyof typeof COMPONENT] ?? w.component,
      year: w.year,
      verified: w.verified,
    })),
    otherAds: others.rows.map((o) => ({
      listingId: Number(o.listing_id),
      agency: o.agency,
      status: o.status,
      price: n(o.current_price),
    })),
  };
}

export const adHref = (listingId: number) => `/auglysingar/${listingId}`;
