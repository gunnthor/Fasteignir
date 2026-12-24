-- 0025 Estimates of advertised properties from the advertisement's own facts
-- (D43). valuations_refresh (lib/valuation/listing-valuations.ts) values
-- every followed advertisement in the postcode scope that is not matched to
-- a registered unit — new buildings and units that have not sold since 2006
-- are not in the Kaupskrá-based register, so most advertisements had no
-- estimate — from the advertised size, rooms, construction year and the
-- fasteignamat and floor on the advertisement page, with the same estimate
-- as a registered unit (lib/valuation/estimate.ts). One current row per
-- advertisement (no history); rows of advertisements that are matched or no
-- longer followed are deleted by the job. Asking prices are never inputs.

CREATE TABLE analytics.listing_valuations (
  listing_id bigint PRIMARY KEY REFERENCES core.listings ON DELETE CASCADE,
  valued_on date NOT NULL,
  model text NOT NULL,
  available boolean NOT NULL,
  central bigint,
  low bigint,
  high bigint,
  ppm bigint,
  comparables integer NOT NULL DEFAULT 0,
  effective numeric(8, 2),
  confidence text CHECK (confidence IN ('low', 'moderate')),
  -- The advertised facts the estimate used (postcode, type, area, rooms,
  -- built, fasteignamat and its year, floor) and the parts of the estimate.
  inputs jsonb NOT NULL,
  reason text,
  run_id bigint REFERENCES ops.job_runs,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT available OR (central IS NOT NULL AND low IS NOT NULL AND high IS NOT NULL))
);

COMMENT ON TABLE analytics.listing_valuations IS
  'Current estimate of each followed advertisement not matched to a registered unit, from its advertised facts (D43); asking prices are never inputs.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON analytics.listing_valuations TO fasteign_web;
  END IF;
END $$;
