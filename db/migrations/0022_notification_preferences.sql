-- 0022: notification preferences (MASTER_PROMPT §9 "website notifications
-- only", §25 "email preferences" and "unsubscribe handling"; D39).
--
-- * A watch can notify on the website only: frequency 'web' creates
--   notifications on Mínar eignir and never queues an email.
-- * app.users.email_notifications switches every notification email of the
--   account off (digests and instant mails are not queued, mails already
--   queued are suppressed at delivery).
-- * app.users.unsubscribe_token goes into every notification email (a link
--   and the List-Unsubscribe header). It lets whoever holds the email turn
--   email off, for one watch or the whole account, without signing in, and
--   can do nothing else. The worker writes it into mails, so it is stored as
--   is (unlike session and invitation tokens, which only ever need a hash).

ALTER TABLE app.watchlist_items DROP CONSTRAINT watchlist_items_frequency_check;
ALTER TABLE app.watchlist_items ADD CONSTRAINT watchlist_items_frequency_check
  CHECK (frequency IN ('instant', 'daily', 'weekly', 'web'));

ALTER TABLE app.users
  ADD COLUMN email_notifications boolean NOT NULL DEFAULT true,
  ADD COLUMN email_notifications_changed_at timestamptz,
  -- How email was last turned off: 'account' (Mínar eignir) or 'link'.
  ADD COLUMN email_notifications_changed_by text
    CHECK (email_notifications_changed_by IN ('account', 'link')),
  ADD COLUMN unsubscribe_token text;

-- 64 hex characters (two random UUIDs, 244 random bits).
UPDATE app.users
SET unsubscribe_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
WHERE unsubscribe_token IS NULL;
ALTER TABLE app.users
  ALTER COLUMN unsubscribe_token SET DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  ALTER COLUMN unsubscribe_token SET NOT NULL;
CREATE UNIQUE INDEX users_unsubscribe_token_idx ON app.users (unsubscribe_token);

COMMENT ON COLUMN app.users.unsubscribe_token IS
  'In notification emails; only turns email off (D39). Not a sign-in credential.';
