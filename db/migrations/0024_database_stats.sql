-- 0024: operational statistics (MASTER_PROMPT §20 daily "generate
-- operational statistics", monthly "review database growth"; D41).
--
-- The daily job ops_statistics (lib/etl/ops-stats.ts) stores the size and
-- estimated row count of every table of the project's schemas, and of the
-- whole database (schema_name = '', table_name = ''), once per day. Daily
-- rows are kept for 120 days, then only the first of each month.

CREATE TABLE ops.database_stats (
  measured_on date NOT NULL,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  -- pg_class.reltuples after ANALYZE: an estimate, -1 when never analysed.
  row_estimate bigint NOT NULL,
  -- Table, indexes and TOAST (pg_total_relation_size); the database's size
  -- for the '' row.
  total_bytes bigint NOT NULL,
  run_id bigint REFERENCES ops.job_runs,
  PRIMARY KEY (measured_on, schema_name, table_name)
);

COMMENT ON TABLE ops.database_stats IS
  'Daily size and row estimate per table, and the database total (schema '''' table ''''); D41.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON ops.database_stats TO fasteign_web;
  END IF;
END $$;
