-- 0013 Valuation history (MASTER_PROMPT §8.4 "Historical estimated value",
-- §15 "estimated market value" filters, §18 "Historical estimated market
-- value"). Written by the valuations_refresh job (lib/valuation/jobs.ts) for
-- units that are advertised, owned, followed or watched.
--
-- A row is kept when the estimate is new, changed by at least 0,5 %, changed
-- availability, or the previous row is four weeks old; a rerun on the same day
-- replaces that day's row. So the table is a history of changes, not a daily
-- copy of every estimate.

CREATE TABLE analytics.property_valuations (
  valuation_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fastnum text NOT NULL,
  valued_on date NOT NULL,
  -- comparables-v1 (no time adjustment) or comparables-v1-index (D9).
  model text NOT NULL,
  available boolean NOT NULL,
  central bigint,
  low bigint,
  high bigint,
  ppm bigint,
  comparables integer NOT NULL DEFAULT 0,
  effective numeric(8, 2),
  confidence text CHECK (confidence IN ('low', 'moderate')),
  -- The register characteristics the estimate used (postcode, type, area, rooms, built).
  inputs jsonb NOT NULL,
  reason text,
  run_id bigint REFERENCES ops.job_runs,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fastnum, valued_on, model),
  CHECK (NOT available OR (central IS NOT NULL AND low IS NOT NULL AND high IS NOT NULL))
);
CREATE INDEX property_valuations_latest_idx ON analytics.property_valuations (fastnum, valued_on DESC);

COMMENT ON TABLE analytics.property_valuations IS
  'History of comparable-sales estimates per unit (changes only); asking prices are never inputs.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON analytics.property_valuations TO fasteign_web;
  END IF;
END $$;
