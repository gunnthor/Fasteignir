-- 0008 Rows left out because their postcode is outside the tracked area
-- (lib/etl/scope.ts) end with their own reason instead of 'removed', so the
-- history does not claim the source dropped them.
ALTER TABLE raw.hms_kaupskra DROP CONSTRAINT hms_kaupskra_end_reason_check,
  ADD CONSTRAINT hms_kaupskra_end_reason_check CHECK (end_reason IN ('changed', 'removed', 'out_of_scope'));
ALTER TABLE raw.hms_stadfangaskra DROP CONSTRAINT hms_stadfangaskra_end_reason_check,
  ADD CONSTRAINT hms_stadfangaskra_end_reason_check CHECK (end_reason IN ('changed', 'removed', 'out_of_scope'));

-- A batch is a file loaded with a scope: the same file may be loaded again
-- under another scope. Batches from before have no scope recorded.
ALTER TABLE ops.import_batches ADD COLUMN postcode_scope text;
DROP INDEX ops.import_batches_loaded_uq;
CREATE UNIQUE INDEX import_batches_loaded_uq
  ON ops.import_batches (source_code, content_sha256, coalesce(postcode_scope, '')) WHERE status = 'loaded';
