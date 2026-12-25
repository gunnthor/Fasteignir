-- 0026 Reykjavík's per-unit register (D44). The register this project built
-- came from Kaupskrá alone, so a unit not sold since 2006, and every new
-- building, was missing: about 19 000 of Reykjavík's 62 000 homes. LUKR's
-- open layer "Mannvirkjaupplýsingar – herbergi" lists every space of every
-- fasteign in Reykjavík (fastanúmer, landnúmer, matshluti, floor, unit,
-- use, floor area, rooms, construction year, house, land and fire-insurance
-- values), current at download. Its values agree with Kaupskrá where both
-- have the unit: area (sum of the spaces) 89 %, construction year 99,6 %,
-- FEPILOG 99,2 %, fasteignamat (house + land value) 99,7 %.
--
-- raw.lukr_units keeps every downloaded row (versioned like the HMS files);
-- core.register_units one row per fastanúmer with its staðfang. Homes that
-- Kaupskrá does not have are added to core.property_units with
-- attributes_source 'register'; a later Kaupskrá contract replaces their
-- attributes (attributes_source 'kaupskra'). Their fasteignamat is read from
-- core.register_units with the assessment year stamped at load
-- (lib/valuation/assessment-db.ts), never written to core.property_assessments,
-- which stays Kaupskrá's.

INSERT INTO ops.data_sources (source_code, name, homepage, access_method, classification, enabled,
  min_request_interval_ms, attribution, terms_note, config)
VALUES ('lukr_units', 'Reykjavíkurborg – LUKR, mannvirkjaupplýsingar eftir eignum',
  'https://reykjavik.is/landupplysingar',
  'ArcGIS REST (FeatureServer query, 2 000 línur í beiðni, um 46 beiðnir) sótt vikulega',
  'verified_working', true, 1500,
  'Eignir í Reykjavík sem ekki eru í kaupskrá: Reykjavíkurborg — LUKR.',
  'Gjaldfrjáls gögn LUKR; tilkynna þarf lukr@reykjavik.is hvaða gögn voru sótt og hvenær (docs/LUKR_NOTIFICATION.md). Engar persónuupplýsingar eru í laginu.',
  '{"url": "https://lukrgatt.reykjavik.is/server/rest/services/OpinGognTolfraedi/Mannvirkjaupplysingar_herbergi/FeatureServer/0/query"}')
ON CONFLICT (source_code) DO NOTHING;

CREATE TABLE raw.lukr_units (
  -- FASTANUMER|FNUM|MHLNR|HAED|EIN (#n for repeated rows): OBJECTID changes
  -- when the city republishes the layer.
  row_key text NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  row_hash text NOT NULL,
  payload jsonb NOT NULL,
  first_batch_id bigint NOT NULL REFERENCES ops.import_batches,
  ended_batch_id bigint REFERENCES ops.import_batches,
  end_reason text CHECK (end_reason IN ('changed', 'removed', 'out_of_scope')),
  PRIMARY KEY (row_key, version),
  CHECK ((ended_batch_id IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX lukr_units_current_uq ON raw.lukr_units (row_key) WHERE ended_batch_id IS NULL;

CREATE TABLE core.register_units (
  fastnum text PRIMARY KEY CHECK (fastnum ~ '^[0-9]{7}$'),
  source_code text NOT NULL DEFAULT 'lukr_units' REFERENCES ops.data_sources,
  landnr text,
  matshluti text,
  floor_code text,
  unit_code text,
  -- MHLNR + HAED + EIN: the FEPILOG Kaupskrá would give the unit.
  fepilog text,
  street text,
  house_number text,
  -- The main space's use (the one carrying the value, else the largest) and
  -- every use among the fasteign's spaces.
  use_text text,
  uses text[] NOT NULL DEFAULT '{}',
  type_code text,
  residential boolean NOT NULL,
  -- Spaces with a home's use. A fasteign with more than two is a block let
  -- as one property (student and rental buildings), not a home.
  home_spaces integer NOT NULL DEFAULT 0,
  property_type text NOT NULL CHECK (property_type IN ('apartment', 'house', 'other')),
  -- Sum over the fasteign's spaces, as Kaupskrá's EINFLM.
  area_m2 numeric(10, 2),
  -- LUKR counts more rooms than Kaupskrá (the kitchen, and in larger homes
  -- another): rooms is Kaupskrá's count (lukr-units-parse.ts kaupskraRooms).
  register_rooms integer,
  rooms integer,
  built_year integer,
  -- House value + land value, as Kaupskrá's FASTEIGNAMAT.
  fasteignamat_isk bigint,
  lodamat_isk bigint,
  brunabotamat_isk bigint,
  -- The assessment year of the values in this load, from their agreement
  -- with Kaupskrá's current values; null when it could not be told.
  assessment_year integer,
  heinum text,
  heinum_method text CHECK (heinum_method IN ('exact', 'building', 'street', 'parcel', 'nearest')),
  geom geometry(Point, 4326),
  row_count integer NOT NULL,
  first_batch_id bigint NOT NULL REFERENCES ops.import_batches,
  updated_batch_id bigint NOT NULL REFERENCES ops.import_batches,
  removed_batch_id bigint REFERENCES ops.import_batches,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX register_units_heinum_idx ON core.register_units (heinum);
CREATE INDEX register_units_building_idx ON core.register_units (landnr, matshluti);

COMMENT ON TABLE core.register_units IS
  'Reykjavík per-unit register from LUKR (D44): one row per fastanúmer, current at the last load; removed_batch_id when the layer no longer has it.';

ALTER TABLE core.property_units
  ADD COLUMN attributes_source text NOT NULL DEFAULT 'kaupskra'
  CHECK (attributes_source IN ('kaupskra', 'register'));
COMMENT ON COLUMN core.property_units.attributes_source IS
  'kaupskra: attributes from the unit''s latest contract; register: a home Kaupskrá does not have, from core.register_units (D44).';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON core.register_units TO fasteign_web;
  END IF;
END $$;
