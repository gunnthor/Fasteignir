-- 0011 Listing analytics and advanced listing search (lib/listing-analytics.ts,
-- lib/listing-search.ts): one row of derived facts per stored advertisement.
--
-- Rules carried by the view:
--  * Our own observation dates (first_seen_at, last_seen_at) are kept apart
--    from the source's publication date (published_at).
--  * Days on market run from the property's earliest advertisement (its
--    property_key), so a second agency's advertisement does not restart them.
--  * A property first seen in a source's first sync was already on the market
--    when collection began: its start, and so its days on market and earlier
--    price reductions, are unknown (days are then a lower bound).
--  * Price reductions compare consecutive known asking prices, as
--    lib/etl/listings/plan.ts priceSummary does; hidden prices are skipped.
--  * Construction year comes from the register (HMS), never the advertisement:
--    the matched unit, else the matched address when all its units agree.
--  * Asking prices and registered sale prices stay in separate columns.
-- Postcode scope (lib/etl/scope.ts) is applied by the queries, not here:
-- rows stored before the scope existed stay in core.listings (D14).

CREATE VIEW analytics.listing_facts AS
WITH starts AS (
  SELECT source_code, min(first_seen_at) AS collection_started_at
  FROM core.listings WHERE NOT fixture GROUP BY source_code
), priced AS (
  SELECT h.listing_id, h.observed_at, h.price,
         lag(h.price) OVER (PARTITION BY h.listing_id ORDER BY h.observed_at) AS previous
  FROM core.listing_price_history h
  WHERE h.price IS NOT NULL
), cuts AS (
  SELECT listing_id,
         count(*)::int AS reductions,
         sum(previous - price) AS reduced_by,
         max(observed_at) AS last_reduction_at,
         max(100.0 * (previous - price) / previous) FILTER (WHERE observed_at > now() - interval '30 days') AS max_cut_pct_30d
  FROM priced
  WHERE previous IS NOT NULL AND price < previous AND previous > 0
  GROUP BY listing_id
), l AS (
  -- Start of the property's time on the market: its earliest advertisement.
  SELECT x.*, s.collection_started_at,
         min(x.first_seen_at) OVER w AS property_first_seen_at,
         min(x.published_at) OVER w AS property_published_at
  FROM core.listings x
  JOIN starts s USING (source_code)
  WHERE NOT x.fixture
  WINDOW w AS (PARTITION BY x.property_key)
)
SELECT
  l.listing_id, l.source_code, l.provider_listing_id, l.url, l.property_key, l.status, l.agency,
  l.address_text, l.street, l.house_number, l.unit_designation, l.postcode, l.municipality,
  coalesce(l.property_type, 'other') AS property_type, l.area_m2, l.rooms, l.bedrooms,
  l.first_seen_at, l.last_seen_at, l.published_at, l.removed_at, l.relisted_count,
  l.collection_started_at, l.property_first_seen_at,
  l.first_seen_at <= l.collection_started_at AS in_first_sync,
  coalesce(l.property_published_at,
    CASE WHEN l.property_first_seen_at > l.collection_started_at THEN l.property_first_seen_at END) AS known_start_at,
  floor(extract(epoch FROM l.last_seen_at - coalesce(l.property_published_at, l.property_first_seen_at)) / 86400)::int AS days_on_market,
  (l.property_published_at IS NOT NULL OR l.property_first_seen_at > l.collection_started_at) AS days_known,
  l.original_price, l.current_price, l.price_changed_at,
  CASE WHEN l.current_price > 0 AND l.area_m2 >= 10 THEN round(l.current_price / l.area_m2)::bigint END AS price_per_m2,
  coalesce(c.reductions, 0) AS reductions,
  coalesce(c.reduced_by, 0)::bigint AS reduced_by,
  c.last_reduction_at,
  c.max_cut_pct_30d,
  CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.fastnum END AS fastnum,
  CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.heinum END AS heinum,
  l.match_status,
  coalesce(coalesce(u.built_year, b.built_year), a.built_year) AS built_year,
  CASE WHEN coalesce(u.built_year, b.built_year) IS NOT NULL THEN 'unit'
       WHEN a.built_year IS NOT NULL THEN 'address' END AS built_year_source,
  ST_X(l.geom) AS lon, ST_Y(l.geom) AS lat,
  l.sold_price, l.sold_date, l.sold_faerslunumer
FROM l
LEFT JOIN cuts c USING (listing_id)
LEFT JOIN core.property_units u
  ON u.fastnum = l.fastnum AND l.match_status IN ('auto_accepted', 'accepted')
LEFT JOIN core.buildings b ON b.building_id = u.building_id
LEFT JOIN (
  SELECT u2.heinum,
         CASE WHEN min(coalesce(u2.built_year, b2.built_year)) = max(coalesce(u2.built_year, b2.built_year))
              THEN min(coalesce(u2.built_year, b2.built_year)) END AS built_year
  FROM core.property_units u2
  LEFT JOIN core.buildings b2 ON b2.building_id = u2.building_id
  WHERE u2.heinum IS NOT NULL
  GROUP BY u2.heinum
) a ON a.heinum = l.heinum AND l.fastnum IS NULL AND l.match_status IN ('auto_accepted', 'accepted');

COMMENT ON VIEW analytics.listing_facts IS
  'One row per stored advertisement (fixtures excluded) with derived observation, price-reduction and register facts. Apply the postcode scope in queries.';

-- Analytics group by month of these timestamps and filter by street prefix.
CREATE INDEX listings_first_seen_idx ON core.listings (first_seen_at);
CREATE INDEX listings_street_idx ON core.listings (lower(street) text_pattern_ops);

-- Default privileges (0006) cover new relations created by the owner role;
-- grant explicitly so the site role can read the view in any case.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON analytics.listing_facts TO fasteign_web;
  END IF;
END $$;
