-- 0016 Saved property comparisons (MASTER_PROMPT §16, D26).
--
-- A comparison is two to five fastanúmer and the user's own ownership cost
-- inputs (purchase offer, immediate renovation, five- and ten-year
-- maintenance per property). Private: every query filters by the session's
-- user id (lib/app/property-compare.ts). The properties of saved comparisons
-- are valued daily by `valuations_refresh` like Mínar eignir.

CREATE TABLE app.property_comparisons (
  comparison_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  fastnums text[] NOT NULL CHECK (
    cardinality(fastnums) BETWEEN 1 AND 5
    AND array_to_string(fastnums, ',') ~ '^[0-9]{7}(,[0-9]{7})*$'),
  inputs jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(inputs) = 'object' AND octet_length(inputs::text) <= 8192),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);
CREATE INDEX property_comparisons_fastnums_idx ON app.property_comparisons USING gin (fastnums);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON app.property_comparisons TO fasteign_web;
  END IF;
END $$;
