-- 0006 Accounts (invite-only), sessions, private user data, monitoring and a
-- durable notification outbox; privileges of the website role.
--
-- Every row of private data carries user_id; every query in lib/app/* filters
-- by the session's user, never by an id taken from the request alone.

CREATE TABLE app.users (
  user_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL,
  display_name text,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  password_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  password_changed_at timestamptz
);
CREATE UNIQUE INDEX users_email_idx ON app.users (lower(email));

-- Tokens are random; only their SHA-256 is stored.
CREATE TABLE app.invitations (
  invitation_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  email text NOT NULL,
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  invited_by bigint REFERENCES app.users,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE app.sessions (
  session_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  user_agent text
);
CREATE INDEX sessions_user_idx ON app.sessions (user_id);

CREATE TABLE app.password_resets (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

-- Failed sign-ins, keyed by a hash of the email (no plain addresses).
CREATE TABLE app.login_attempts (
  key_hash text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  success boolean NOT NULL
);
CREATE INDEX login_attempts_key_idx ON app.login_attempts (key_hash, at DESC);

CREATE TABLE app.audit_log (
  audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint REFERENCES app.users ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text,
  entity_key text,
  detail jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_at_idx ON app.audit_log (at DESC);

-- Mínar eignir: properties a user owns, is buying or follows. Private.
CREATE TABLE app.user_properties (
  user_property_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  fastnum text,
  heinum text,
  relation text NOT NULL DEFAULT 'following' CHECK (relation IN ('owner', 'buying', 'following', 'comparing')),
  label text,
  purchase_price bigint,
  purchase_date date,
  notes text CHECK (char_length(notes) <= 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (fastnum IS NOT NULL OR heinum IS NOT NULL),
  UNIQUE NULLS NOT DISTINCT (user_id, fastnum, heinum)
);

-- Saved maintenance worksheets and scenarios (Viðhaldsskuld), private.
CREATE TABLE app.maintenance_plans (
  plan_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  fastnum text,
  name text NOT NULL,
  inputs jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX maintenance_plans_user_idx ON app.maintenance_plans (user_id);

-- Vöktun: what a user watches. target_key by type:
--   property: fastnum · address: heinum · street: "<street key>|<postcode>"
--   area: postcode · listing: listing_id · search: filter JSON in settings
CREATE TABLE app.watchlist_items (
  watch_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('property', 'address', 'street', 'area', 'listing', 'search')),
  target_key text NOT NULL,
  label text,
  events text[] NOT NULL DEFAULT ARRAY['listed', 'price_changed', 'removed', 'relisted', 'sold_reported', 'sold_confirmed', 'registered_sale'],
  frequency text NOT NULL DEFAULT 'daily' CHECK (frequency IN ('instant', 'daily', 'weekly')),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, target_type, target_key)
);
CREATE INDEX watchlist_target_idx ON app.watchlist_items (target_type, target_key) WHERE active;

-- In-app notifications; dedupe_key makes event generation idempotent.
CREATE TABLE app.notifications (
  notification_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES app.users ON DELETE CASCADE,
  watch_id bigint REFERENCES app.watchlist_items ON DELETE SET NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  url text,
  entity_type text,
  entity_key text,
  event_at timestamptz NOT NULL,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_user_idx ON app.notifications (user_id, created_at DESC);

-- Durable email queue. Development writes files instead of sending.
CREATE TABLE app.notification_outbox (
  outbox_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint REFERENCES app.users ON DELETE CASCADE,
  to_address text NOT NULL,
  subject text NOT NULL,
  body_text text NOT NULL,
  body_html text,
  kind text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'suppressed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX notification_outbox_pending_idx ON app.notification_outbox (next_attempt_at) WHERE status = 'pending';

-- Where each user's digest left off.
CREATE TABLE app.notification_cursors (
  user_id bigint PRIMARY KEY REFERENCES app.users ON DELETE CASCADE,
  last_digest_at timestamptz
);

-- Website role: read the shared data, write only app.* and the few
-- administrative tables the admin pages change. Never DDL, never raw/staging writes.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT USAGE ON SCHEMA core, analytics, app, ops, staging TO fasteign_web;
    GRANT SELECT ON ALL TABLES IN SCHEMA core, analytics, ops TO fasteign_web;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO fasteign_web;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA app, ops TO fasteign_web;
    GRANT SELECT, UPDATE (status, reviewed_at, reviewed_by) ON staging.match_candidates TO fasteign_web;
    GRANT UPDATE (fastnum, heinum, match_method, match_confidence, match_status, matched_at, property_key, updated_at) ON core.listings TO fasteign_web;
    GRANT UPDATE (verification_status, verified_by, verified_at) ON core.renovation_events TO fasteign_web;
    GRANT UPDATE (status, resolved_at) ON ops.data_quality_issues TO fasteign_web;
    GRANT INSERT ON ops.job_requests TO fasteign_web;
    GRANT UPDATE (status) ON ops.job_requests TO fasteign_web;
    GRANT UPDATE (enabled) ON ops.job_definitions TO fasteign_web;
    GRANT UPDATE (enabled) ON ops.data_sources TO fasteign_web;
    GRANT UPDATE (value, updated_at) ON ops.system_settings TO fasteign_web;
    ALTER DEFAULT PRIVILEGES IN SCHEMA core, analytics, ops GRANT SELECT ON TABLES TO fasteign_web;
    ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fasteign_web;
    ALTER DEFAULT PRIVILEGES IN SCHEMA app, ops GRANT USAGE ON SEQUENCES TO fasteign_web;
  END IF;
END $$;
