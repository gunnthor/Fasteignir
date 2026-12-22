-- 0020: the trained tree model of the valuation ensemble (MASTER_PROMPT §8.3,
-- docs/DECISIONS.md D35/D36).
--
-- The job valuation_model_train (lib/valuation/model-store.ts) trains
-- gradient-boosted regression trees on the last five years of Kaupskrá sales
-- about once a week and stores the whole model here as JSON (trees as flat
-- arrays, postcode means and centres, the residual band). valuations_refresh
-- and the site read the newest row and blend its value with the
-- comparable-sales estimate (geometric mean). The last three models are kept.

CREATE TABLE analytics.valuation_models (
  model_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- gbm-v1: lib/valuation/gbm.ts
  name text NOT NULL,
  trained_on date NOT NULL,
  sales integer NOT NULL,
  trees integer NOT NULL,
  validation_sales integer NOT NULL,
  -- Median absolute percentage error on the validation months (the last six
  -- before trained_on, held out while the number of trees was chosen).
  validation_mdape numeric(6, 3),
  -- 10th and 90th percentile of the log residuals on the validation months.
  band_low numeric(8, 6) NOT NULL,
  band_high numeric(8, 6) NOT NULL,
  params jsonb NOT NULL,
  info jsonb NOT NULL,
  model jsonb NOT NULL,
  run_id bigint REFERENCES ops.job_runs,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX valuation_models_latest_idx ON analytics.valuation_models (name, trained_on DESC, model_id DESC);

COMMENT ON TABLE analytics.valuation_models IS
  'Trained tree models for the valuation ensemble (D36); newest row is in use; asking prices are never inputs.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON analytics.valuation_models TO fasteign_web;
  END IF;
END $$;
