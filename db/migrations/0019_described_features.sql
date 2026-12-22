-- 0019: features read from an advertisement's description (§15 filters
-- Elevator, Garage, Balcony, Garden, Parking).
--
-- The advertisement page's own feature list is short: locally Svalir was
-- ticked on 14 of 798 pages and Garður on 6, while most descriptions of flats
-- mention a balcony. lib/listing-features.ts reads the description with
-- deterministic word rules (negation and "möguleiki á" excluded) and the
-- listing_details job stores only the labels here, never text. The search's
-- feature filter uses both lists. described_version records which rules
-- produced the labels; the job re-reads stored descriptions when the rules
-- change (DESCRIBED_VERSION), without fetching the page again.

ALTER TABLE core.listing_details
  ADD COLUMN described_features text[] NOT NULL DEFAULT '{}',
  ADD COLUMN described_version smallint NOT NULL DEFAULT 0;

CREATE INDEX listing_details_described_idx ON core.listing_details USING gin (described_features);

COMMENT ON COLUMN core.listing_details.described_features IS
  'Features named in the description (Svalir, Garður, Lyfta, Bílskúr, Bílastæði), lib/listing-features.ts';
COMMENT ON COLUMN core.listing_details.described_version IS
  'DESCRIBED_VERSION of the rules that produced described_features; 0 = not read yet';
