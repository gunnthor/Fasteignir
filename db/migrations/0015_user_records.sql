-- 0015 Mínar eignir records and documents (MASTER_PROMPT §18), personal
-- corrections of register facts, and "meaningful valuation change"
-- notifications (§9).
--
-- Everything in app.* here is private to its user: every query filters by the
-- session's user id (lib/app/records.ts). Documents are stored in the database
-- (bytea) so they are covered by the nightly backup; sizes are capped per file
-- and per user (D23).

-- Completed renovations, expenses, inspection reports, contractor quotes and
-- maintenance projects for one of the user's properties.
CREATE TABLE app.user_property_records (
  record_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  user_property_id bigint NOT NULL REFERENCES app.user_properties ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('renovation', 'expense', 'inspection', 'quote', 'project')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  -- Maintenance component (lib/maintenance.ts keys), optional.
  component text CHECK (char_length(component) <= 60),
  happened_on date,
  amount_isk bigint CHECK (amount_isk >= 0 AND amount_isk < 100000000000),
  -- Projects and quotes: planned, in progress, done, declined.
  status text CHECK (status IN ('planned', 'in_progress', 'done', 'declined')),
  contractor text CHECK (char_length(contractor) <= 120),
  notes text CHECK (char_length(notes) <= 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_property_records_user_idx ON app.user_property_records (user_id, user_property_id);

-- Uploaded files. The type is decided from the file's first bytes, never from
-- the browser's claim; downloads are served as attachments with nosniff.
CREATE TABLE app.user_documents (
  document_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  user_property_id bigint NOT NULL REFERENCES app.user_properties ON DELETE CASCADE,
  record_id bigint REFERENCES app.user_property_records ON DELETE SET NULL,
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 160),
  content_type text NOT NULL CHECK (content_type IN (
    'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content bytea NOT NULL,
  description text CHECK (char_length(description) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(content) = size_bytes)
);
CREATE INDEX user_documents_user_idx ON app.user_documents (user_id, user_property_id);

-- Personal corrections of register facts (area, rooms, construction year,
-- type). They change only what this user sees, never core.*.
ALTER TABLE app.user_properties
  ADD COLUMN corrections jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(corrections) = 'object' AND octet_length(corrections::text) <= 2048);

INSERT INTO ops.system_settings (key, value, description) VALUES
  ('notifications.valuation_change_pct', '5',
   'Lágmarksbreyting á áætluðu markaðsverði (%) sem telst marktæk og sendir tilkynningu til þeirra sem vakta eignina.'),
  ('documents.max_bytes_per_user', '52428800',
   'Hámarksstærð allra skjala eins notanda í bætum (sjálfgefið 50 MB).')
ON CONFLICT (key) DO NOTHING;

-- Property watches notify about valuation changes by default from now on;
-- existing ones get the new event too (the choice did not exist before).
ALTER TABLE app.watchlist_items ALTER COLUMN events SET DEFAULT
  ARRAY['listed', 'price_changed', 'removed', 'relisted', 'sold_reported', 'sold_confirmed', 'registered_sale', 'valuation_changed'];
UPDATE app.watchlist_items SET events = events || ARRAY['valuation_changed']
WHERE target_type = 'property' AND NOT events @> ARRAY['valuation_changed'];

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON app.user_property_records, app.user_documents TO fasteign_web;
  END IF;
END $$;
