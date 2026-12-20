-- 0001 Foundation: layered schemas, pipeline operations, HMS raw/staging/core.
--
-- Layers (docs/DATABASE_SCHEMA.md):
--   raw       original source values, versioned; never edited after load
--   staging   typed, validated working copy of the latest batch
--   core      canonical entities (parcels, addresses, buildings, units, sales)
--   analytics derived datasets (later migrations)
--   app       private per-user data (later migrations)
--   ops       pipeline runs, batches, watermarks, rejections, data quality
--
-- All timestamps are timestamptz stored in UTC. Money is whole ISK (bigint).
-- Source identifiers are kept as text exactly as published.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE SCHEMA IF NOT EXISTS ops;
CREATE SCHEMA IF NOT EXISTS raw;
CREATE SCHEMA IF NOT EXISTS staging;
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS analytics;
CREATE SCHEMA IF NOT EXISTS app;

-- ---------------------------------------------------------------- ops ----

CREATE TABLE ops.data_sources (
  source_code text PRIMARY KEY CHECK (source_code ~ '^[a-z0-9_]+$'),
  name text NOT NULL,
  homepage text,
  access_method text NOT NULL,
  classification text NOT NULL CHECK (classification IN (
    'verified_working', 'registration', 'api_key', 'paid',
    'further_investigation', 'unavailable', 'restricted')),
  enabled boolean NOT NULL DEFAULT true,
  -- Politeness: the HTTP client waits at least this long between requests.
  min_request_interval_ms integer NOT NULL DEFAULT 1000 CHECK (min_request_interval_ms >= 0),
  attribution text,
  terms_note text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ops.job_definitions (
  job_name text PRIMARY KEY CHECK (job_name ~ '^[a-z0-9_.-]+$'),
  description text NOT NULL,
  source_code text REFERENCES ops.data_sources,
  frequency text NOT NULL CHECK (frequency IN ('every_3h', 'daily', 'weekly', 'monthly', 'on_demand')),
  -- Order within one scheduled pass (lower first).
  run_order integer NOT NULL DEFAULT 100,
  enabled boolean NOT NULL DEFAULT true,
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  timeout_seconds integer NOT NULL DEFAULT 3600 CHECK (timeout_seconds > 0),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ops.job_runs (
  run_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_name text NOT NULL REFERENCES ops.job_definitions,
  source_code text REFERENCES ops.data_sources,
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'manual', 'retry', 'backfill', 'admin')),
  dry_run boolean NOT NULL DEFAULT false,
  attempt integer NOT NULL DEFAULT 1,
  retry_of bigint REFERENCES ops.job_runs,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped', 'cancelled')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  duration_ms bigint GENERATED ALWAYS AS
    ((extract(epoch FROM (finished_at - started_at)) * 1000)::bigint) STORED,
  extracted integer NOT NULL DEFAULT 0,
  inserted integer NOT NULL DEFAULT 0,
  updated integer NOT NULL DEFAULT 0,
  unchanged integer NOT NULL DEFAULT 0,
  removed integer NOT NULL DEFAULT 0,
  rejected integer NOT NULL DEFAULT 0,
  unmatched integer NOT NULL DEFAULT 0,
  duplicated integer NOT NULL DEFAULT 0,
  watermark_before text,
  watermark_after text,
  batch_id bigint,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  error_detail text,
  host text,
  pid integer
);
CREATE INDEX job_runs_job_started_idx ON ops.job_runs (job_name, started_at DESC);
CREATE INDEX job_runs_open_idx ON ops.job_runs (status) WHERE status IN ('running', 'failed');

-- Structured log lines per run, for drill-down in the admin dashboard.
CREATE TABLE ops.job_run_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id bigint NOT NULL REFERENCES ops.job_runs ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  level text NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
  message text NOT NULL,
  detail jsonb
);
CREATE INDEX job_run_events_run_idx ON ops.job_run_events (run_id, event_id);

-- Runs requested from the admin dashboard; the worker picks them up.
CREATE TABLE ops.job_requests (
  request_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_name text NOT NULL REFERENCES ops.job_definitions,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'started', 'done', 'failed', 'cancelled')),
  picked_at timestamptz,
  run_id bigint REFERENCES ops.job_runs
);
CREATE INDEX job_requests_pending_idx ON ops.job_requests (requested_at) WHERE status = 'pending';

-- One downloaded file (or API response set) per batch.
CREATE TABLE ops.import_batches (
  batch_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code text NOT NULL REFERENCES ops.data_sources,
  run_id bigint REFERENCES ops.job_runs,
  source_url text,
  retrieved_at timestamptz NOT NULL,
  source_last_modified timestamptz,
  source_etag text,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint,
  row_count integer,
  archive_path text,
  status text NOT NULL CHECK (status IN ('loading', 'loaded', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
-- The same file is loaded at most once per source (idempotent imports).
CREATE UNIQUE INDEX import_batches_loaded_uq
  ON ops.import_batches (source_code, content_sha256) WHERE status = 'loaded';
CREATE INDEX import_batches_source_idx ON ops.import_batches (source_code, batch_id DESC);

-- High watermarks. Advanced only inside the transaction that commits the load.
CREATE TABLE ops.source_watermarks (
  source_code text NOT NULL REFERENCES ops.data_sources,
  watermark_key text NOT NULL,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  run_id bigint REFERENCES ops.job_runs,
  PRIMARY KEY (source_code, watermark_key)
);

-- Records that failed validation are kept with reasons, never dropped silently.
CREATE TABLE ops.rejected_records (
  rejection_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_code text NOT NULL REFERENCES ops.data_sources,
  batch_id bigint REFERENCES ops.import_batches,
  run_id bigint REFERENCES ops.job_runs,
  record_key text,
  reasons text[] NOT NULL CHECK (cardinality(reasons) > 0),
  payload jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reprocessed', 'ignored')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX rejected_records_open_idx ON ops.rejected_records (source_code, created_at DESC) WHERE status = 'open';
CREATE UNIQUE INDEX rejected_records_open_uq ON ops.rejected_records (source_code, record_key) WHERE status = 'open';

CREATE TABLE ops.data_quality_checks (
  check_code text PRIMARY KEY CHECK (check_code ~ '^[a-z0-9_]+$'),
  description text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
  entity_type text NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);

-- One row per (check, entity); re-detection updates last_detected_at.
CREATE TABLE ops.data_quality_issues (
  issue_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  check_code text NOT NULL REFERENCES ops.data_quality_checks,
  entity_type text NOT NULL,
  entity_key text NOT NULL,
  message text NOT NULL,
  detail jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'accepted')),
  first_detected_at timestamptz NOT NULL DEFAULT now(),
  last_detected_at timestamptz NOT NULL DEFAULT now(),
  last_run_id bigint REFERENCES ops.job_runs,
  resolved_at timestamptz,
  UNIQUE (check_code, entity_type, entity_key)
);
CREATE INDEX data_quality_issues_open_idx ON ops.data_quality_issues (check_code) WHERE status = 'open';

CREATE TABLE ops.reconciliation_results (
  result_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id bigint REFERENCES ops.job_runs,
  batch_id bigint REFERENCES ops.import_batches,
  check_code text NOT NULL,
  left_label text NOT NULL,
  left_count bigint NOT NULL,
  right_label text NOT NULL,
  right_count bigint NOT NULL,
  expected_difference bigint NOT NULL DEFAULT 0,
  passed boolean NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reconciliation_results_run_idx ON ops.reconciliation_results (run_id);

CREATE TABLE ops.system_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  description text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);

-- ---------------------------------------------------------------- raw ----

-- HMS Kaupskrá fasteigna: one version per change of a row's transaction
-- fields. row_key = FAERSLUNUMER|FASTNUM (unique within every snapshot seen).
-- payload holds every original column except the three current-register
-- columns, which HMS revises for all rows each year (raw.hms_register_values).
CREATE TABLE raw.hms_kaupskra (
  row_key text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  row_hash text NOT NULL,
  payload jsonb NOT NULL,
  first_batch_id bigint NOT NULL REFERENCES ops.import_batches,
  -- Set when a newer version replaced this one or the row left the source.
  ended_batch_id bigint REFERENCES ops.import_batches,
  end_reason text CHECK (end_reason IN ('changed', 'removed')),
  PRIMARY KEY (row_key, version),
  CHECK ((ended_batch_id IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX hms_kaupskra_current_uq ON raw.hms_kaupskra (row_key) WHERE ended_batch_id IS NULL;

-- Current-register values per property (FASTNUM) from Kaupskrá, versioned on change.
CREATE TABLE raw.hms_register_values (
  fastnum text NOT NULL,
  field text NOT NULL CHECK (field IN ('fasteignamat_gildandi', 'fyrirhugad_fasteignamat', 'brunabotamat_gildandi')),
  value text NOT NULL,
  first_batch_id bigint NOT NULL REFERENCES ops.import_batches,
  ended_batch_id bigint REFERENCES ops.import_batches,
  PRIMARY KEY (fastnum, field, first_batch_id)
);
CREATE UNIQUE INDEX hms_register_values_current_uq
  ON raw.hms_register_values (fastnum, field) WHERE ended_batch_id IS NULL;

-- HMS Staðfangaskrá, keyed by HNITNUM (unique per row). FID is excluded from
-- the hash because it is a per-export feature id.
CREATE TABLE raw.hms_stadfangaskra (
  hnitnum text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  row_hash text NOT NULL,
  payload jsonb NOT NULL,
  first_batch_id bigint NOT NULL REFERENCES ops.import_batches,
  ended_batch_id bigint REFERENCES ops.import_batches,
  end_reason text CHECK (end_reason IN ('changed', 'removed')),
  PRIMARY KEY (hnitnum, version),
  CHECK ((ended_batch_id IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX hms_stadfangaskra_current_uq ON raw.hms_stadfangaskra (hnitnum) WHERE ended_batch_id IS NULL;

-- ------------------------------------------------------------ staging ----

-- Typed copy of the latest Kaupskrá batch. Rebuilt on every load.
CREATE TABLE staging.hms_transactions (
  batch_id bigint NOT NULL REFERENCES ops.import_batches,
  row_key text NOT NULL,
  faerslunumer text,
  fastnum text,
  emnr text,
  skjalanumer text,
  heinum text,
  address_text text,
  postcode text,
  municipality_code text,
  municipality_name text,
  contract_date date,
  registered_at timestamp,
  price_isk bigint,
  assessment_isk bigint,
  built_year integer,
  fepilog text,
  area_m2 numeric(10, 2),
  lot_area numeric(14, 2),
  lot_unit text,
  rooms integer,
  property_type_source text,
  property_type text CHECK (property_type IN ('apartment', 'house', 'other')),
  complete boolean,
  hms_suitability text,
  valid boolean NOT NULL,
  reasons text[] NOT NULL DEFAULT '{}',
  warnings text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (batch_id, row_key)
);

-- Candidate matches between source records and canonical entities. Anything
-- below the auto-accept threshold waits for manual review.
CREATE TABLE staging.match_candidates (
  candidate_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_type text NOT NULL,
  source_key text NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('property_unit', 'address', 'building', 'land_parcel')),
  target_key text NOT NULL,
  method text NOT NULL,
  confidence numeric(4, 3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  status text NOT NULL CHECK (status IN ('auto_accepted', 'pending_review', 'accepted', 'rejected', 'superseded')),
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by text,
  UNIQUE (source_type, source_key, target_type, target_key)
);
CREATE INDEX match_candidates_review_idx ON staging.match_candidates (created_at) WHERE status = 'pending_review';
CREATE INDEX match_candidates_source_idx ON staging.match_candidates (source_type, source_key);

-- --------------------------------------------------------------- core ----

-- Landnúmer: a registered land parcel. Several addresses can share one.
CREATE TABLE core.land_parcels (
  landnr text PRIMARY KEY CHECK (landnr ~ '^[0-9]+$'),
  municipality_code text,
  first_batch_id bigint REFERENCES ops.import_batches,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Staðfang (HEINUM): an official address. Not a building, not a unit.
CREATE TABLE core.addresses (
  heinum text PRIMARY KEY CHECK (heinum ~ '^[0-9]+$'),
  landnr text REFERENCES core.land_parcels,
  street text NOT NULL,
  street_dative text,
  house_number integer,
  house_letter text,
  -- e.g. '49-51' for a building with a range of entrances (source VIDSK).
  number_suffix text,
  special_name text,
  postcode text,
  municipality_code text,
  -- Lowercase NFC 'street number[letter]' for matching (lib/matching/address.ts).
  normalized_key text NOT NULL,
  -- Single agreed point when all source points lie within 60 m; else null.
  geom geometry(Point, 4326),
  location_status text NOT NULL CHECK (location_status IN ('single', 'agreed', 'ambiguous', 'none')),
  point_count integer NOT NULL DEFAULT 0,
  first_batch_id bigint REFERENCES ops.import_batches,
  updated_batch_id bigint REFERENCES ops.import_batches,
  removed_batch_id bigint REFERENCES ops.import_batches,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX addresses_key_idx ON core.addresses (normalized_key, postcode);
CREATE INDEX addresses_landnr_idx ON core.addresses (landnr);
CREATE INDEX addresses_geom_idx ON core.addresses USING gist (geom);
CREATE INDEX addresses_street_trgm_idx ON core.addresses USING gin (street gin_trgm_ops);

-- Individual coordinate points (entrances or estimates) of an address.
CREATE TABLE core.address_points (
  hnitnum text PRIMARY KEY,
  heinum text NOT NULL REFERENCES core.addresses,
  geom geometry(Point, 4326) NOT NULL,
  -- Staðfangaskrá TEGHNIT 0–5, YFIRFARID 0/1/2/9, NAKV_XY metres.
  point_type smallint,
  review_status smallint,
  accuracy_m numeric(8, 1),
  updated_batch_id bigint REFERENCES ops.import_batches
);
CREATE INDEX address_points_heinum_idx ON core.address_points (heinum);

-- Alternative spellings and ranges that resolve to official addresses.
CREATE TABLE core.address_aliases (
  alias_key text NOT NULL,
  postcode text NOT NULL DEFAULT '',
  heinum text NOT NULL REFERENCES core.addresses,
  kind text NOT NULL CHECK (kind IN ('official', 'range', 'dative', 'historical', 'manual')),
  source text NOT NULL,
  PRIMARY KEY (alias_key, postcode, heinum)
);

-- Matshluti on a land parcel: a physical building (FEPILOG digits 1–2).
CREATE TABLE core.buildings (
  building_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  landnr text NOT NULL REFERENCES core.land_parcels,
  matshluti text NOT NULL CHECK (matshluti ~ '^[0-9]{2}$'),
  built_year integer,
  built_year_sources integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (landnr, matshluti)
);

-- Fasteign (FASTNUM): a separately registered property unit, e.g. one
-- apartment, a house or a garage. Attributes come from the latest registered
-- contract, so only units sold since the start of Kaupskrá are present.
CREATE TABLE core.property_units (
  fastnum text PRIMARY KEY CHECK (fastnum ~ '^[0-9]{7}$'),
  heinum text,
  building_id bigint REFERENCES core.buildings,
  fepilog text,
  -- Decoded only for six-digit FEPILOG: matshluti, floor number, position.
  matshluti text,
  floor_code text,
  position_code text,
  property_type text CHECK (property_type IN ('apartment', 'house', 'other')),
  property_type_source text,
  area_m2 numeric(10, 2),
  rooms integer,
  built_year integer,
  address_text text,
  postcode text,
  municipality_code text,
  attributes_row_key text,
  attributes_date date,
  first_batch_id bigint REFERENCES ops.import_batches,
  updated_batch_id bigint REFERENCES ops.import_batches,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX property_units_heinum_idx ON core.property_units (heinum);
CREATE INDEX property_units_building_idx ON core.property_units (building_id);

-- Official assessments per unit, with the period during which each value was
-- observed in the source (HMS publishes only the current value).
CREATE TABLE core.property_assessments (
  fastnum text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('fasteignamat', 'fasteignamat_fyrirhugad', 'brunabotamat')),
  value_isk bigint NOT NULL,
  first_batch_id bigint NOT NULL REFERENCES ops.import_batches,
  ended_batch_id bigint REFERENCES ops.import_batches,
  PRIMARY KEY (fastnum, kind, first_batch_id)
);
CREATE UNIQUE INDEX property_assessments_current_uq
  ON core.property_assessments (fastnum, kind) WHERE ended_batch_id IS NULL;

-- A registered purchase agreement (FAERSLUNUMER). Can cover several units.
CREATE TABLE core.transactions (
  faerslunumer text PRIMARY KEY,
  emnr text,
  skjalanumer text,
  contract_date date NOT NULL,
  registered_at timestamp,
  -- KAUPVERD covers the whole agreement, repeated on each unit row.
  price_isk bigint,
  property_count integer NOT NULL,
  municipality_code text,
  complete boolean,
  hms_suitability text,
  -- Eligible as a comparable sale (single unit, suitable, complete, priced).
  suitable_for_valuation boolean NOT NULL,
  exclusion_reasons text[] NOT NULL DEFAULT '{}',
  probable_duplicate_of text,
  first_batch_id bigint REFERENCES ops.import_batches,
  updated_batch_id bigint REFERENCES ops.import_batches,
  removed_batch_id bigint REFERENCES ops.import_batches,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX transactions_date_idx ON core.transactions (contract_date);
CREATE INDEX transactions_registered_idx ON core.transactions (registered_at);

CREATE TABLE core.transaction_properties (
  faerslunumer text NOT NULL REFERENCES core.transactions ON DELETE CASCADE,
  fastnum text NOT NULL,
  row_key text NOT NULL UNIQUE,
  heinum text,
  address_text text,
  postcode text,
  area_m2 numeric(10, 2),
  rooms integer,
  built_year integer,
  property_type text,
  fepilog text,
  assessment_at_sale_isk bigint,
  PRIMARY KEY (faerslunumer, fastnum)
);
CREATE INDEX transaction_properties_fastnum_idx ON core.transaction_properties (fastnum);
CREATE INDEX transaction_properties_heinum_idx ON core.transaction_properties (heinum);

-- Convenience view: current raw Kaupskrá rows.
CREATE VIEW raw.hms_kaupskra_current AS
  SELECT row_key, version, row_hash, payload, first_batch_id
  FROM raw.hms_kaupskra WHERE ended_batch_id IS NULL;
