-- 0023: a user's own inputs to the estimate of a property on Mínar eignir
-- (MASTER_PROMPT §8.4 "exclude individual comparables", "adjust
-- assumptions"; D40). Private like the corrections of 0015: shown on the
-- user's own pages and passed to /verdmat in its URL, never written to the
-- shared valuation history (analytics.property_valuations).
--
-- { "exclude": ["2001234", ...],   -- comparable keys, at most 50
--   "assumptions": { "kitchen": 2500000, "roof": -1000000, ... } }  -- krónur

ALTER TABLE app.user_properties
  ADD COLUMN valuation_inputs jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(valuation_inputs) = 'object' AND octet_length(valuation_inputs::text) <= 4096);
