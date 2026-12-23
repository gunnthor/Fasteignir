-- 0021: the continuing comparison of the three estimates the site shows
-- (docs/DECISIONS.md D38): the combination in use (ensemble-v2), the
-- comparable sales alone and the random forest alone.
--
-- The weekly job valuation_backtest (lib/valuation/backtest-job.ts) values
-- every sale of the latest complete quarters with models that saw only the
-- sales registered before the quarter began, and stores one row per quarter
-- and method. Recomputing a quarter replaces its rows (late registrations
-- add sales), so the table always holds the latest result of each quarter.
-- Metrics are over the sales all three methods valued.

CREATE TABLE analytics.valuation_backtests (
  quarter date NOT NULL,
  -- ensemble | comparables | forest (lib/valuation/backtest.ts)
  method text NOT NULL,
  -- Sales in the quarter; those all three methods valued.
  tested integer NOT NULL,
  paired integer NOT NULL,
  -- Training sales of the quarter's forest.
  training integer NOT NULL,
  mdape numeric(6, 3),
  within10 numeric(6, 4),
  band_coverage numeric(6, 4),
  -- Median (high − low) / central.
  band_width numeric(6, 4),
  -- lib/valuation-accuracy.ts Accuracy, also per type (apartment, house).
  metrics jsonb NOT NULL,
  by_type jsonb NOT NULL DEFAULT '{}',
  run_id bigint REFERENCES ops.job_runs,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (quarter, method),
  CHECK (method IN ('ensemble', 'comparables', 'forest'))
);

COMMENT ON TABLE analytics.valuation_backtests IS
  'Rolling-origin backtest per quarter of the combined estimate, the comparables and the forest (D38); asking prices are never inputs.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON analytics.valuation_backtests TO fasteign_web;
  END IF;
END $$;
