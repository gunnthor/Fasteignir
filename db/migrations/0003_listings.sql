-- 0003 Advertised listings: observations (raw), listings with price and
-- status history (core), renovation evidence (core), duplicate grouping.
--
-- A listing disappearing from a source never means "sold". Lifecycle:
--   active → unavailable (missed a complete sync) → removed (after the grace
--   period) → relisted (seen again) ; sold_reported (the source says so) ;
--   sold_confirmed (a matching registered sale in Kaupskrá).

INSERT INTO ops.data_sources (source_code, name, homepage, access_method, classification, enabled, min_request_interval_ms, attribution, terms_note, config)
VALUES
  ('listings_visir', 'Fasteignir.is (leitarþjónusta á fasteignir.visir.is)', 'https://fasteignir.visir.is/',
   'Óskjalfest leitarþjónusta (JSON), 500 auglýsingar á síðu, 1,5 s hlé', 'restricted', true, 1500,
   'Fasteignir.is', 'Ekkert leyfi til endurnota; eigandi tók áhættuákvörðun um notkun til einkarannsókna 2026-10-18. Aðeins staðreyndareitir vistaðir, engar myndir eða lýsingartextar.',
   '{"retain_history": true}'),
  ('listings_fasteignir', 'Fasteignir.is samstarfsforritaskil', 'https://fasteignir.is/',
   'Lokuð forritaskil með notandanafni og lykilorði', 'registration', true, 1000,
   'Fasteignir.is', 'Krefst samnings og leyfis (docs/EIGNAVAKT.md).', '{"retain_history": false}'),
  ('listings_feed', 'Leyfisbundið JSON-straumur', NULL, 'JSON-straumur með lykli', 'api_key', true, 1000,
   NULL, 'Virkt aðeins með skriflegu leyfi.', '{"retain_history": false}'),
  ('listings_manual', 'Handvirkur innflutningur auglýsinga', NULL, 'Skrá frá rekstraraðila (lib/listing-manual.ts)', 'verified_working', true, 0,
   NULL, 'Rekstraraðili ber ábyrgð á heimild til notkunar.', '{"retain_history": true}'),
  ('listings_fixture', 'Prófunargögn (tilbúnar auglýsingar)', NULL, 'Innbyggð prófunargögn', 'verified_working', true, 0,
   NULL, 'Aðeins í þróun; aldrei raunveruleg gögn.', '{"retain_history": true}')
ON CONFLICT (source_code) DO NOTHING;

-- One row per change of a listing's structured fields (no descriptions,
-- no images). Unchanged sightings only update core.listings.last_seen_*.
CREATE TABLE raw.listing_observations (
  observation_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code text NOT NULL REFERENCES ops.data_sources,
  provider_listing_id text NOT NULL,
  batch_id bigint NOT NULL REFERENCES ops.import_batches,
  observed_at timestamptz NOT NULL,
  payload_hash text NOT NULL,
  payload jsonb NOT NULL
);
CREATE INDEX listing_observations_listing_idx ON raw.listing_observations (source_code, provider_listing_id, observed_at DESC);

CREATE TABLE core.listings (
  listing_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code text NOT NULL REFERENCES ops.data_sources,
  provider_listing_id text NOT NULL,
  fixture boolean NOT NULL DEFAULT false,
  url text,
  status text NOT NULL CHECK (status IN ('active', 'reserved', 'unavailable', 'removed', 'sold_reported', 'sold_confirmed')),
  provider_status text,
  -- Our own observation dates; published_at is the source's claim, when given.
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  last_seen_batch_id bigint REFERENCES ops.import_batches,
  published_at timestamptz,
  removed_at timestamptz,
  relisted_count integer NOT NULL DEFAULT 0,
  missing_runs integer NOT NULL DEFAULT 0,
  -- Earlier listing of the same property under another id (cross-id relisting).
  relist_of bigint REFERENCES core.listings,
  original_price bigint,
  current_price bigint,
  price_changed_at timestamptz,
  address_text text NOT NULL,
  street text,
  house_number text,
  unit_designation text,
  postcode text,
  municipality text,
  property_type text CHECK (property_type IN ('apartment', 'house', 'terraced', 'other')),
  area_m2 numeric(10, 2),
  rooms numeric(5, 1),
  bedrooms numeric(5, 1),
  built_year integer,
  agency text,
  geom geometry(Point, 4326),
  location_precision text,
  source_fastnum text,
  -- Matching result (lib/matching/property.ts).
  fastnum text,
  heinum text,
  match_method text,
  match_confidence numeric(4, 3),
  match_status text CHECK (match_status IN ('auto_accepted', 'pending_review', 'accepted', 'rejected', 'unmatched')),
  matched_at timestamptz,
  -- Same property across sources/agencies: fn:<fastnum>, ad:<heinum>|<unit>, or src:<source>:<id>.
  property_key text NOT NULL,
  payload_hash text NOT NULL,
  description_hash text,
  sold_faerslunumer text,
  sold_price bigint,
  sold_date date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_code, provider_listing_id)
);
CREATE INDEX listings_status_idx ON core.listings (status);
CREATE INDEX listings_property_key_idx ON core.listings (property_key);
CREATE INDEX listings_fastnum_idx ON core.listings (fastnum);
CREATE INDEX listings_heinum_idx ON core.listings (heinum);
CREATE INDEX listings_postcode_idx ON core.listings (postcode);
CREATE INDEX listings_geom_idx ON core.listings USING gist (geom);

CREATE TABLE core.listing_price_history (
  listing_id bigint NOT NULL REFERENCES core.listings ON DELETE CASCADE,
  observed_at timestamptz NOT NULL,
  batch_id bigint REFERENCES ops.import_batches,
  price bigint,
  previous_price bigint,
  PRIMARY KEY (listing_id, observed_at)
);

CREATE TABLE core.listing_status_history (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  listing_id bigint NOT NULL REFERENCES core.listings ON DELETE CASCADE,
  at timestamptz NOT NULL,
  batch_id bigint REFERENCES ops.import_batches,
  event text NOT NULL CHECK (event IN ('listed', 'price_increased', 'price_reduced', 'price_hidden', 'price_shown',
    'unavailable', 'seen_again', 'removed', 'relisted', 'reserved', 'sold_reported', 'sold_confirmed', 'details_changed')),
  status text NOT NULL,
  detail jsonb
);
CREATE INDEX listing_status_history_listing_idx ON core.listing_status_history (listing_id, at);
CREATE INDEX listing_status_history_event_idx ON core.listing_status_history (event, at DESC);

-- Renovation evidence from any source. Conflicting claims are all kept.
CREATE TABLE core.renovation_events (
  renovation_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_kind text NOT NULL CHECK (source_kind IN ('listing', 'manual', 'permit', 'inspection', 'user', 'historical')),
  source_ref text NOT NULL,
  listing_id bigint REFERENCES core.listings,
  fastnum text,
  heinum text,
  building_id bigint REFERENCES core.buildings,
  component text NOT NULL,
  action text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('unit', 'building', 'unknown')),
  stage text NOT NULL,
  extent text NOT NULL CHECK (extent IN ('full', 'partial', 'unknown')),
  year_from integer,
  year_to integer,
  estimated boolean NOT NULL DEFAULT false,
  confidence text NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  evidence text CHECK (char_length(evidence) <= 200),
  published_at timestamptz,
  discovered_at timestamptz NOT NULL DEFAULT now(),
  verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified', 'verified', 'rejected', 'conflicting')),
  verified_by text,
  verified_at timestamptz,
  UNIQUE NULLS NOT DISTINCT (source_kind, source_ref, component, action, stage, scope, extent, year_from, year_to)
);
CREATE INDEX renovation_events_fastnum_idx ON core.renovation_events (fastnum);
CREATE INDEX renovation_events_heinum_idx ON core.renovation_events (heinum);
CREATE INDEX renovation_events_building_idx ON core.renovation_events (building_id);

-- Distinct properties currently advertised (duplicates across agencies collapse).
CREATE VIEW analytics.active_listing_properties AS
  SELECT property_key, count(*) AS listing_count, array_agg(listing_id ORDER BY first_seen_at) AS listing_ids,
         min(current_price) AS min_price, max(current_price) AS max_price, min(first_seen_at) AS first_seen_at
  FROM core.listings
  WHERE status IN ('active', 'reserved', 'unavailable') AND NOT fixture
  GROUP BY property_key;
