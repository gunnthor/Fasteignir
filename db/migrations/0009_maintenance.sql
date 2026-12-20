-- 0009 Maintenance (Viðhaldsskuld): administrator overrides of the service-life
-- assumptions and limits on saved plans.
--
-- The default assumptions live in code (lib/maintenance-assumptions.ts) so the
-- planner works without a database. A row here replaces the default for one
-- component; `basis` says whether it rests on a verified source.

CREATE TABLE core.maintenance_assumptions (
  component text PRIMARY KEY CHECK (char_length(component) BETWEEN 1 AND 60),
  life_min integer NOT NULL CHECK (life_min BETWEEN 1 AND 200),
  life_typical integer NOT NULL CHECK (life_typical BETWEEN 1 AND 200),
  life_max integer NOT NULL CHECK (life_max BETWEEN 1 AND 200),
  basis text NOT NULL DEFAULT 'assumption' CHECK (basis IN ('assumption', 'verified')),
  source text NOT NULL CHECK (char_length(source) BETWEEN 1 AND 200),
  note text CHECK (char_length(note) <= 500),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint REFERENCES app.users ON DELETE SET NULL,
  CHECK (life_min <= life_typical AND life_typical <= life_max)
);

-- Saved plans: the property they belong to may be a staðfang (heinum) when
-- the user plans for a whole building. Names are unique per user; the stored
-- worksheet is bounded so one user cannot fill the database.
ALTER TABLE app.maintenance_plans
  ADD COLUMN heinum text,
  ADD CONSTRAINT maintenance_plans_name_len CHECK (char_length(name) BETWEEN 1 AND 80),
  ADD CONSTRAINT maintenance_plans_fastnum_fmt CHECK (fastnum IS NULL OR fastnum ~ '^[0-9]{7}$'),
  ADD CONSTRAINT maintenance_plans_inputs_size CHECK (octet_length(inputs::text) <= 262144);
CREATE UNIQUE INDEX maintenance_plans_user_name_idx ON app.maintenance_plans (user_id, lower(name));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON core.maintenance_assumptions TO fasteign_web;
  END IF;
END $$;
