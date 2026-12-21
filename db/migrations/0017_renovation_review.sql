-- 0017: renovation history entered and reviewed on the website
-- (MASTER_PROMPT §11 manual correction and verification, §12 renovation
-- filters, §9 "newly discovered renovation"; D29).
--
-- Signed-in users can add renovation claims to a property, either extracted
-- from a text they paste (an advertisement, an inspection report, minutes of
-- a residents' meeting) or entered by hand. They are stored here as
-- source_kind 'user', unverified, and count as evidence only after an
-- administrator verifies them. Administrators add facts from building permits
-- or other records directly (verified) and correct a claim by adding a new
-- one that supersedes it; the original is kept (rejected), so conflicting
-- evidence is never overwritten. Only the short evidence excerpt is stored,
-- never the pasted text.

ALTER TABLE core.renovation_events
  ADD COLUMN submitted_by bigint REFERENCES app.users ON DELETE SET NULL,
  ADD COLUMN source_label text CHECK (char_length(source_label) <= 120),
  ADD COLUMN supersedes bigint REFERENCES core.renovation_events ON DELETE SET NULL,
  ADD COLUMN review_note text CHECK (char_length(review_note) <= 300);

CREATE INDEX renovation_events_submitted_idx ON core.renovation_events (submitted_by) WHERE submitted_by IS NOT NULL;
CREATE INDEX renovation_events_review_idx ON core.renovation_events (verification_status, discovered_at DESC);
CREATE INDEX renovation_events_listing_idx ON core.renovation_events (listing_id) WHERE listing_id IS NOT NULL;

-- Claims that count as evidence, resolved to the property they describe:
-- rejected claims and unverified user claims are left out. A claim from an
-- advertisement takes the advertisement's matched unit and staðfang; a unit
-- gives its building. work_year is the (latest) completion year, stated_year
-- the year the source said it (publication, else when we found it), which
-- dates a negation such as "gluggar upprunalegir".
CREATE VIEW analytics.renovation_evidence AS
SELECT r.renovation_id, r.source_kind, r.component, r.action, r.scope, r.stage, r.extent,
  r.year_from, r.year_to, coalesce(r.year_to, r.year_from) AS work_year,
  extract(year FROM coalesce(r.published_at, r.discovered_at) AT TIME ZONE 'UTC')::int AS stated_year,
  r.estimated, r.confidence, r.verification_status = 'verified' AS verified,
  coalesce(r.fastnum, m.fastnum) AS fastnum,
  coalesce(r.heinum, u.heinum, m.heinum) AS heinum,
  coalesce(r.building_id, u.building_id) AS building_id,
  l.property_key, r.listing_id, r.discovered_at, r.published_at
FROM core.renovation_events r
LEFT JOIN core.listings l ON l.listing_id = r.listing_id
LEFT JOIN LATERAL (
  SELECT CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.fastnum END AS fastnum,
         CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.heinum END AS heinum
) m ON true
LEFT JOIN core.property_units u ON u.fastnum = coalesce(r.fastnum, m.fastnum)
WHERE r.verification_status <> 'rejected'
  AND (r.source_kind <> 'user' OR r.verification_status = 'verified')
  AND (r.listing_id IS NULL OR NOT l.fixture);

COMMENT ON VIEW analytics.renovation_evidence IS
  'Renovation claims usable as evidence (not rejected; user claims only when verified), resolved to unit, staðfang, building and advertised property.';

-- "Newly discovered renovation" for property and staðfang watches: new
-- watches get it by default, existing ones too (the choice did not exist).
ALTER TABLE app.watchlist_items ALTER COLUMN events SET DEFAULT
  ARRAY['listed', 'price_changed', 'removed', 'relisted', 'sold_reported', 'sold_confirmed', 'registered_sale',
        'valuation_changed', 'renovation_found'];
UPDATE app.watchlist_items SET events = events || ARRAY['renovation_found']
WHERE target_type IN ('property', 'address') AND NOT events @> ARRAY['renovation_found'];

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    -- The website inserts claims (never the listing extractor's columns
    -- listing_id or discovered_at) and changes only the review columns.
    GRANT INSERT (source_kind, source_ref, fastnum, heinum, building_id, component, action, scope, stage, extent,
                  year_from, year_to, estimated, confidence, evidence, published_at, verification_status,
                  verified_by, verified_at, submitted_by, source_label, supersedes, review_note)
      ON core.renovation_events TO fasteign_web;
    GRANT UPDATE (review_note) ON core.renovation_events TO fasteign_web;
    GRANT SELECT ON analytics.renovation_evidence TO fasteign_web;
  END IF;
END $$;
