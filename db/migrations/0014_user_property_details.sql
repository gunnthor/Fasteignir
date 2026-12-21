-- 0014 Mínar eignir details (MASTER_PROMPT §18): ownership share next to the
-- purchase price, date and private notes already in app.user_properties.
-- Private to the user like the rest of the row.

ALTER TABLE app.user_properties
  ADD COLUMN ownership_pct numeric(5, 2) CHECK (ownership_pct > 0 AND ownership_pct <= 100);
