// Read models for the administration pages (/kerfisstjorn). Each query checks
// requireAdmin() itself; nothing here filters by user.
import { requireAdmin } from "../auth/session";
import { getPool } from "../db/pool";
import {
  GROWTH_SQL,
  growthFromRows,
  type GrowthRow,
  SIZE_SERIES_SQL,
  seriesFromRows,
  type SizeRow,
} from "../etl/ops-stats";

// Every query checks the session itself (cached per request), so no page can
// read admin data by forgetting the check.
const q = async <T>(sql: string, params: unknown[] = []) => {
  await requireAdmin();
  return (await getPool().query(sql, params)).rows as T[];
};

export type SourceRow = {
  source_code: string;
  name: string;
  classification: string;
  enabled: boolean;
  attribution: string | null;
  last_loaded_at: string | null;
  last_rows: number | null;
  last_failed_at: string | null;
  watermarks: Record<string, string> | null;
};
export const sources = () =>
  q<SourceRow>(`
    SELECT s.source_code, s.name, s.classification, s.enabled, s.attribution,
      (SELECT max(completed_at) FROM ops.import_batches b WHERE b.source_code = s.source_code AND b.status = 'loaded') AS last_loaded_at,
      (SELECT row_count FROM ops.import_batches b WHERE b.source_code = s.source_code AND b.status = 'loaded' ORDER BY completed_at DESC LIMIT 1) AS last_rows,
      (SELECT max(completed_at) FROM ops.import_batches b WHERE b.source_code = s.source_code AND b.status = 'failed') AS last_failed_at,
      (SELECT jsonb_object_agg(watermark_key, value) FROM ops.source_watermarks w WHERE w.source_code = s.source_code) AS watermarks
    FROM ops.data_sources s ORDER BY s.source_code`);

export type JobRow = {
  job_name: string;
  description: string;
  frequency: string;
  enabled: boolean;
  max_attempts: number;
  timeout_seconds: number;
  source_code: string | null;
  last_status: string | null;
  last_started_at: string | null;
  last_duration_ms: number | null;
  last_error: string | null;
  last_success_at: string | null;
  pending_requests: number;
};
export const jobs = () =>
  q<JobRow>(`
    SELECT d.job_name, d.description, d.frequency, d.enabled, d.max_attempts, d.timeout_seconds, d.source_code,
      r.status AS last_status, r.started_at AS last_started_at, r.duration_ms AS last_duration_ms, r.error_message AS last_error,
      (SELECT max(finished_at) FROM ops.job_runs x WHERE x.job_name = d.job_name AND x.status = 'succeeded') AS last_success_at,
      (SELECT count(*)::int FROM ops.job_requests x WHERE x.job_name = d.job_name AND x.status IN ('pending', 'started')) AS pending_requests
    FROM ops.job_definitions d
    LEFT JOIN LATERAL (SELECT * FROM ops.job_runs r WHERE r.job_name = d.job_name ORDER BY r.started_at DESC LIMIT 1) r ON true
    ORDER BY d.frequency, d.run_order, d.job_name`);

export type RunRow = {
  run_id: number;
  job_name: string;
  trigger: string;
  dry_run: boolean;
  attempt: number;
  status: string;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  extracted: number;
  inserted: number;
  updated: number;
  unchanged: number;
  removed: number;
  rejected: number;
  unmatched: number;
  error_message: string | null;
  host: string | null;
};
// Sortable columns of the run history (§21): URL value → ORDER BY.
export const RUN_SORTS = {
  hofst: "started_at DESC",
  timi: "duration_ms DESC NULLS LAST, started_at DESC",
  lesid: "extracted DESC, started_at DESC",
  nytt: "inserted DESC, started_at DESC",
  breytt: "updated DESC, started_at DESC",
  hafnad: "rejected DESC, started_at DESC",
  otengt: "unmatched DESC, started_at DESC",
} as const;
export type RunSort = keyof typeof RUN_SORTS;
export type RunFilter = {
  job: string | null;
  status: string | null;
  source: string | null;
  sort: RunSort;
};

export const runs = (
  f: RunFilter = { job: null, status: null, source: null, sort: "hofst" },
  limit = 100,
) =>
  q<RunRow & { source_code: string | null }>(
    `SELECT run_id, job_name, source_code, trigger, dry_run, attempt, status, started_at, finished_at, duration_ms,
       extracted, inserted, updated, unchanged, removed, rejected, unmatched, error_message, host
     FROM ops.job_runs
     WHERE ($1::text IS NULL OR job_name = $1) AND ($2::text IS NULL OR status = $2)
       AND ($3::text IS NULL OR source_code = $3)
     ORDER BY ${RUN_SORTS[f.sort] ?? RUN_SORTS.hofst} LIMIT $4`,
    [f.job, f.status, f.source, limit],
  );

// Values for the run history's filters.
export const runFilterValues = async () => {
  const [jobs, statuses, sources] = await Promise.all([
    q<{ v: string }>(
      "SELECT DISTINCT job_name AS v FROM ops.job_runs ORDER BY 1",
    ),
    q<{ v: string }>(
      "SELECT DISTINCT status AS v FROM ops.job_runs ORDER BY 1",
    ),
    q<{ v: string; name: string }>(
      `SELECT DISTINCT r.source_code AS v, s.name FROM ops.job_runs r JOIN ops.data_sources s USING (source_code)
       ORDER BY 2`,
    ),
  ]);
  return {
    jobs: jobs.map((r) => r.v),
    statuses: statuses.map((r) => r.v),
    sources: sources.map((r) => ({ code: r.v, name: r.name })),
  };
};

// One run in full: parameters, summary, error detail, its import batch,
// reconciliation results and rejected records by reason.
export const runDetail = async (runId: number) => {
  const [run] = await q<
    RunRow & {
      source_code: string | null;
      params: Record<string, unknown>;
      summary: Record<string, unknown>;
      error_detail: string | null;
      batch_id: number | null;
      watermark_before: string | null;
      watermark_after: string | null;
      retry_of: number | null;
    }
  >(
    `SELECT run_id, job_name, source_code, trigger, dry_run, attempt, retry_of, status, started_at, finished_at, duration_ms,
       extracted, inserted, updated, unchanged, removed, rejected, unmatched, error_message, error_detail, host,
       params, summary, batch_id, watermark_before, watermark_after
     FROM ops.job_runs WHERE run_id = $1`,
    [runId],
  );
  if (!run) return null;
  const [events, checks, reasons] = await Promise.all([
    runEvents(runId),
    q<ReconciliationRow>(
      `SELECT check_code, left_label, left_count, right_label, right_count, expected_difference, passed, created_at
       FROM ops.reconciliation_results WHERE run_id = $1 ORDER BY result_id`,
      [runId],
    ),
    q<{ reason: string; n: number }>(
      `SELECT reason, count(*)::int AS n FROM ops.rejected_records, unnest(reasons) AS reason
       WHERE run_id = $1 GROUP BY reason ORDER BY n DESC LIMIT 20`,
      [runId],
    ),
  ]);
  return { run, events, checks, reasons };
};

export type ReconciliationRow = {
  check_code: string;
  left_label: string;
  left_count: number;
  right_label: string;
  right_count: number;
  expected_difference: number;
  passed: boolean;
  created_at: string;
};

// --- Import batches ("Innlestrar", §21) -----------------------------------

export type BatchRow = {
  batch_id: number;
  source_code: string;
  source_name: string;
  run_id: number | null;
  retrieved_at: string;
  completed_at: string | null;
  source_last_modified: string | null;
  status: string;
  row_count: number | null;
  bytes: number | null;
  content_sha256: string;
  load_ms: number | null;
  rejected: number;
  reconciliation_failed: number;
};

export const batches = (
  f: { source: string | null; status: string | null },
  limit = 200,
) =>
  q<BatchRow>(
    `SELECT b.batch_id, b.source_code, s.name AS source_name, b.run_id, b.retrieved_at, b.completed_at,
       b.source_last_modified, b.status, b.row_count, b.bytes, b.content_sha256,
       (extract(epoch FROM b.completed_at - b.retrieved_at) * 1000)::float8 AS load_ms,
       (SELECT count(*)::int FROM ops.rejected_records r WHERE r.batch_id = b.batch_id) AS rejected,
       (SELECT count(*)::int FROM ops.reconciliation_results c WHERE c.batch_id = b.batch_id AND NOT c.passed)
         AS reconciliation_failed
     FROM ops.import_batches b JOIN ops.data_sources s USING (source_code)
     WHERE ($1::text IS NULL OR b.source_code = $1) AND ($2::text IS NULL OR b.status = $2)
     ORDER BY b.batch_id DESC LIMIT $3`,
    [f.source, f.status, limit],
  );

export const batchSources = () =>
  q<{ code: string; name: string; n: number }>(
    `SELECT b.source_code AS code, s.name, count(*)::int AS n
     FROM ops.import_batches b JOIN ops.data_sources s USING (source_code)
     GROUP BY 1, 2 ORDER BY 2`,
  );

export const batchDetail = async (batchId: number) => {
  const [batch] = await q<
    BatchRow & {
      source_url: string | null;
      source_etag: string | null;
      archive_path: string | null;
      created_at: string;
    }
  >(
    `SELECT b.batch_id, b.source_code, s.name AS source_name, b.run_id, b.retrieved_at, b.completed_at,
       b.source_last_modified, b.status, b.row_count, b.bytes, b.content_sha256,
       (extract(epoch FROM b.completed_at - b.retrieved_at) * 1000)::float8 AS load_ms, b.source_url, b.source_etag,
       b.archive_path, b.created_at,
       (SELECT count(*)::int FROM ops.rejected_records r WHERE r.batch_id = b.batch_id) AS rejected,
       (SELECT count(*)::int FROM ops.reconciliation_results c WHERE c.batch_id = b.batch_id AND NOT c.passed)
         AS reconciliation_failed
     FROM ops.import_batches b JOIN ops.data_sources s USING (source_code) WHERE b.batch_id = $1`,
    [batchId],
  );
  if (!batch) return null;
  const [checks, reasons, samples] = await Promise.all([
    q<ReconciliationRow>(
      `SELECT check_code, left_label, left_count, right_label, right_count, expected_difference, passed, created_at
       FROM ops.reconciliation_results WHERE batch_id = $1 ORDER BY result_id`,
      [batchId],
    ),
    q<{ reason: string; n: number }>(
      `SELECT reason, count(*)::int AS n FROM ops.rejected_records, unnest(reasons) AS reason
       WHERE batch_id = $1 GROUP BY reason ORDER BY n DESC LIMIT 20`,
      [batchId],
    ),
    q<{ record_key: string | null; reasons: string[]; status: string }>(
      `SELECT record_key, reasons, status FROM ops.rejected_records WHERE batch_id = $1
       ORDER BY rejection_id LIMIT 25`,
      [batchId],
    ),
  ]);
  return { batch, checks, reasons, samples };
};

export const runEvents = (runId: number) =>
  q<{ at: string; level: string; message: string; detail: unknown }>(
    "SELECT at, level, message, detail FROM ops.job_run_events WHERE run_id = $1 ORDER BY at, event_id LIMIT 500",
    [runId],
  );

export const counts = async () =>
  (
    await q<Record<string, unknown>>(`
    SELECT
      (SELECT count(*)::int FROM core.addresses WHERE removed_batch_id IS NULL) AS addresses,
      (SELECT count(*)::int FROM core.buildings) AS buildings,
      (SELECT count(*)::int FROM core.property_units) AS units,
      (SELECT count(*)::int FROM core.transactions WHERE removed_batch_id IS NULL) AS transactions,
      (SELECT count(*)::int FROM core.listings WHERE status IN ('active', 'reserved', 'unavailable') AND NOT fixture) AS active_listings,
      (SELECT count(DISTINCT property_key)::int FROM core.listings WHERE status IN ('active', 'reserved', 'unavailable') AND NOT fixture) AS active_properties,
      (SELECT count(*)::int FROM core.listings WHERE match_status = 'pending_review') AS listings_for_review,
      (SELECT count(*)::int FROM core.listings WHERE match_status = 'unmatched') AS listings_unmatched,
      (SELECT count(*)::int FROM ops.data_quality_issues WHERE status = 'open') AS open_issues,
      (SELECT count(*)::int FROM ops.rejected_records WHERE status = 'open') AS open_rejections,
      (SELECT count(*)::int FROM core.renovation_events) AS renovation_events,
      (SELECT count(*)::int FROM core.index_values) AS index_values,
      (SELECT count(*)::int FROM app.users WHERE status = 'active') AS users,
      (SELECT count(*)::int FROM app.notification_outbox WHERE status IN ('pending', 'failed')) AS outbox_pending,
      (SELECT count(*)::int FROM core.listings WHERE status IN ('removed', 'sold_reported', 'sold_confirmed') AND NOT fixture)
        AS historical_listings,
      (SELECT count(DISTINCT property_key)::int FROM core.listings WHERE match_status IN ('auto_accepted', 'accepted') AND NOT fixture)
        AS matched_properties,
      (SELECT count(*)::int FROM ops.job_runs WHERE status = 'failed' AND started_at > now() - interval '24 hours') AS failed_runs_24h,
      (SELECT count(*)::int FROM ops.job_requests WHERE status IN ('pending', 'started')) AS pending_requests,
      pg_database_size(current_database())::float8 AS database_bytes,
      (SELECT max(contract_date)::text FROM core.transactions WHERE removed_batch_id IS NULL) AS latest_contract,
      (SELECT max(last_seen_at) FROM core.listings WHERE NOT fixture) AS latest_listing_seen`)
  )[0] as Record<string, number> & {
    latest_contract: string | null;
    latest_listing_seen: string | null;
  };

export const reconciliation = () =>
  q<{
    check_code: string;
    left_label: string;
    left_count: number;
    right_label: string;
    right_count: number;
    expected_difference: number;
    passed: boolean;
    checked_at: string;
  }>(`
    SELECT DISTINCT ON (check_code) r.check_code, r.left_label, r.left_count, r.right_label, r.right_count, r.expected_difference,
      r.passed, r.created_at AS checked_at
    FROM ops.reconciliation_results r ORDER BY check_code, r.created_at DESC`);

export const issueSummary = () =>
  q<{
    check_code: string;
    description: string;
    severity: string;
    open: number;
    accepted: number;
    last_run_at: string | null;
  }>(`
    SELECT c.check_code, c.description, c.severity,
      count(*) FILTER (WHERE i.status = 'open')::int AS open, count(*) FILTER (WHERE i.status = 'accepted')::int AS accepted,
      max(i.last_detected_at) AS last_run_at
    FROM ops.data_quality_checks c LEFT JOIN ops.data_quality_issues i USING (check_code)
    GROUP BY 1, 2, 3 ORDER BY open DESC, 1`);

export const issues = (check: string, limit = 200) =>
  q<{
    issue_id: number;
    entity_type: string;
    entity_key: string;
    message: string;
    detail: unknown;
    status: string;
    first_detected_at: string;
  }>(
    `SELECT issue_id, entity_type, entity_key, message, detail, status, first_detected_at FROM ops.data_quality_issues
     WHERE check_code = $1 AND status IN ('open', 'accepted') ORDER BY status, first_detected_at DESC, issue_id DESC LIMIT $2`,
    [check, limit],
  );

export type ReviewRow = {
  listing_id: number;
  address_text: string;
  unit_designation: string | null;
  area_m2: number | null;
  current_price: number | null;
  property_type: string | null;
  match_method: string | null;
  match_confidence: number | null;
  url: string | null;
  candidates: {
    candidate_id: number;
    target_type: string;
    target_key: string;
    reason: string | null;
    address: string | null;
    fepilog: string | null;
    area: number | null;
    unit_type: string | null;
  }[];
};
export const reviewQueue = (limit = 50, offset = 0) =>
  q<ReviewRow>(
    `SELECT l.listing_id, l.address_text, l.unit_designation, l.area_m2, l.current_price, l.property_type, l.match_method,
       l.match_confidence, l.url,
       coalesce((SELECT jsonb_agg(jsonb_build_object(
          'candidate_id', c.candidate_id, 'target_type', c.target_type, 'target_key', c.target_key,
          'reason', c.detail->>'reason',
          'address', coalesce(u.address_text, a.street || ' ' || a.house_number || coalesce(a.house_letter, '') || ', ' || a.postcode),
          'fepilog', u.fepilog, 'area', u.area_m2, 'unit_type', u.property_type) ORDER BY c.target_type DESC, c.target_key)
        FROM staging.match_candidates c
        LEFT JOIN core.property_units u ON c.target_type = 'property_unit' AND u.fastnum = c.target_key
        LEFT JOIN core.addresses a ON c.target_type = 'address' AND a.heinum = c.target_key
        WHERE c.source_type = 'listing' AND c.source_key = l.listing_id::text AND c.status = 'pending_review'), '[]') AS candidates
     FROM core.listings l
     WHERE l.match_status = 'pending_review' AND NOT l.fixture
     ORDER BY l.status = 'active' DESC, l.match_confidence DESC NULLS LAST, l.listing_id
     LIMIT $1 OFFSET $2`,
    [limit, offset],
  );

export const users = () =>
  q<{
    user_id: number;
    email: string;
    display_name: string | null;
    role: string;
    status: string;
    created_at: string;
    last_login_at: string | null;
    reset_expires_at: string | null;
  }>(
    `SELECT u.user_id, u.email, u.display_name, u.role, u.status, u.created_at, u.last_login_at,
       (SELECT max(r.expires_at) FROM app.password_resets r WHERE r.user_id = u.user_id AND r.used_at IS NULL AND r.expires_at > now())
         AS reset_expires_at
     FROM app.users u ORDER BY u.created_at`,
  );

export const invitations = () =>
  q<{
    invitation_id: number;
    email: string;
    role: string;
    created_at: string;
    expires_at: string;
    accepted_at: string | null;
    revoked_at: string | null;
  }>(
    "SELECT invitation_id, email, role, created_at, expires_at, accepted_at, revoked_at FROM app.invitations ORDER BY created_at DESC LIMIT 50",
  );

export type SettingRow = {
  key: string;
  value: unknown;
  description: string | null;
  updated_at: string;
  updated_by: string | null;
  updated_by_email: string | null;
};
export const settings = () =>
  q<SettingRow>(
    `SELECT s.key, s.value, s.description, s.updated_at, s.updated_by, u.email AS updated_by_email
     FROM ops.system_settings s LEFT JOIN app.users u ON s.updated_by = 'user:' || u.user_id
     ORDER BY s.key`,
  );

// Administrative changes of some kinds, newest first.
export const auditLog = (actions: string[], limit = 30) =>
  q<{
    at: string;
    email: string | null;
    action: string;
    entity_type: string | null;
    entity_key: string | null;
    detail: Record<string, unknown> | null;
  }>(
    `SELECT a.at, u.email, a.action, a.entity_type, a.entity_key, a.detail
     FROM app.audit_log a LEFT JOIN app.users u USING (user_id)
     WHERE a.action = ANY($1::text[]) ORDER BY a.at DESC, a.audit_id DESC LIMIT $2`,
    [actions, limit],
  );

export type SourceDetail = {
  source_code: string;
  name: string;
  homepage: string | null;
  access_method: string;
  classification: string;
  enabled: boolean;
  min_request_interval_ms: number;
  terms_note: string | null;
  updated_at: string;
  last_batch_id: number | null;
  last_loaded_at: string | null;
  last_rows: number | null;
  last_failed_at: string | null;
  last_checked_at: string | null;
  frequencies: string[];
  jobs: string[];
  watermarks: Record<string, string> | null;
  watermarks_at: string | null;
  open_rejections: number;
  rejection_reasons: { reason: string; n: number }[];
};
// Last checked = the newest run of one of the source's jobs that succeeded or
// found the source unchanged (HTTP 304 or the same file: status skipped).
export const sourceDetails = () =>
  q<SourceDetail>(`
    SELECT s.source_code, s.name, s.homepage, s.access_method, s.classification, s.enabled, s.min_request_interval_ms,
      s.terms_note, s.updated_at, b.batch_id AS last_batch_id, b.completed_at AS last_loaded_at, b.row_count AS last_rows,
      (SELECT max(completed_at) FROM ops.import_batches x WHERE x.source_code = s.source_code AND x.status = 'failed') AS last_failed_at,
      (SELECT max(r.finished_at) FROM ops.job_runs r WHERE r.source_code = s.source_code AND NOT r.dry_run
         AND (r.status = 'succeeded' OR (r.status = 'skipped' AND r.finished_at IS NOT NULL))) AS last_checked_at,
      coalesce((SELECT array_agg(DISTINCT d.frequency) FROM ops.job_definitions d WHERE d.source_code = s.source_code AND d.enabled),
        '{}') AS frequencies,
      coalesce((SELECT array_agg(d.job_name ORDER BY d.run_order) FROM ops.job_definitions d WHERE d.source_code = s.source_code),
        '{}') AS jobs,
      (SELECT jsonb_object_agg(watermark_key, value) FROM ops.source_watermarks w WHERE w.source_code = s.source_code) AS watermarks,
      (SELECT max(updated_at) FROM ops.source_watermarks w WHERE w.source_code = s.source_code) AS watermarks_at,
      (SELECT count(*)::int FROM ops.rejected_records x WHERE x.source_code = s.source_code AND x.status = 'open') AS open_rejections,
      coalesce((SELECT jsonb_agg(jsonb_build_object('reason', reason, 'n', n) ORDER BY n DESC, reason)
        FROM (SELECT reason, count(*)::int AS n FROM ops.rejected_records x, unnest(x.reasons) AS reason
              WHERE x.source_code = s.source_code AND x.status = 'open' GROUP BY reason ORDER BY n DESC LIMIT 5) t), '[]')
        AS rejection_reasons
    FROM ops.data_sources s
    LEFT JOIN LATERAL (SELECT batch_id, completed_at, row_count FROM ops.import_batches x
      WHERE x.source_code = s.source_code AND x.status = 'loaded' ORDER BY completed_at DESC NULLS LAST LIMIT 1) b ON true
    ORDER BY s.source_code`);

export type AssumptionOverride = {
  component: string;
  life_min: number;
  life_typical: number;
  life_max: number;
  basis: "assumption" | "verified";
  source: string;
  note: string | null;
  updated_at: string;
  updated_by_email: string | null;
};
export const assumptionOverrides = () =>
  q<AssumptionOverride>(`
    SELECT m.component, m.life_min, m.life_typical, m.life_max, m.basis, m.source, m.note, m.updated_at,
      u.email AS updated_by_email
    FROM core.maintenance_assumptions m LEFT JOIN app.users u ON u.user_id = m.updated_by
    ORDER BY m.component`);

// Verðmatslíkön: the stored valuations (latest per unit) and how they
// compared with sales registered afterwards.
export const valuationSummary = async () =>
  (
    await q<{
      units: number;
      available: number;
      moderate: number;
      low: number;
      latest: string | null;
      rows: number;
      rows_week: number;
    }>(`
      WITH latest AS (
        SELECT DISTINCT ON (fastnum) * FROM analytics.property_valuations ORDER BY fastnum, valued_on DESC, valuation_id DESC)
      SELECT count(*)::int AS units, count(*) FILTER (WHERE available)::int AS available,
        count(*) FILTER (WHERE available AND confidence = 'moderate')::int AS moderate,
        count(*) FILTER (WHERE available AND confidence = 'low')::int AS low,
        max(valued_on)::text AS latest,
        (SELECT count(*)::int FROM analytics.property_valuations) AS rows,
        (SELECT count(*)::int FROM analytics.property_valuations WHERE created_at > now() - interval '7 days') AS rows_week
      FROM latest`)
  )[0];

export const valuationModels = () =>
  q<{ model: string; units: number; available: number; latest: string }>(`
    SELECT model, count(DISTINCT fastnum)::int AS units, count(DISTINCT fastnum) FILTER (WHERE available)::int AS available,
      max(valued_on)::text AS latest
    FROM analytics.property_valuations GROUP BY model ORDER BY latest DESC, model`);

// Trained tree models of the valuation ensemble (0020, D36), newest first.
export const trainedModels = () =>
  q<{
    model_id: string;
    name: string;
    trained_on: string;
    sales: number;
    trees: number;
    validation_sales: number;
    validation_mdape: string | null;
    band_low: string;
    band_high: string;
    seconds: number | null;
    run_id: string | null;
  }>(`
    SELECT model_id, name, trained_on::text, sales, trees, validation_sales, validation_mdape, band_low, band_high,
      (info->>'seconds')::float8 AS seconds, run_id
    FROM analytics.valuation_models ORDER BY trained_on DESC, model_id DESC LIMIT 5`);

// The weekly comparison of the three estimates (0021, D38), newest first.
export type BacktestRow = {
  quarter: string;
  method: "ensemble" | "comparables" | "forest";
  tested: number;
  paired: number;
  training: number;
  mdape: number | null;
  within10: number | null;
  band_coverage: number | null;
  band_width: number | null;
  by_type: Record<
    string,
    {
      tested: number;
      medianAbsolutePercentageError: number | null;
      within10Percent: number | null;
      bandCoverage: number | null;
      medianBandWidth: number | null;
    }
  >;
  computed_at: string;
};
export const valuationBacktests = () =>
  q<BacktestRow>(`
    SELECT quarter::text, method, tested, paired, training, mdape::float8 AS mdape, within10::float8 AS within10,
      band_coverage::float8 AS band_coverage, band_width::float8 AS band_width, by_type, computed_at::text
    FROM analytics.valuation_backtests ORDER BY quarter DESC, method`);

export const valuationGaps = () =>
  q<{ reason: string; units: number }>(`
    SELECT reason, count(*)::int AS units FROM (
      SELECT DISTINCT ON (fastnum) reason, available FROM analytics.property_valuations
      ORDER BY fastnum, valued_on DESC, valuation_id DESC) v
    WHERE NOT available GROUP BY reason ORDER BY units DESC, reason`);

export type ValuationOutcome = {
  fastnum: string;
  address: string | null;
  property_type: string | null;
  postcode: string | null;
  sold_on: string;
  actual: number;
  valued_on: string;
  model: string;
  central: number;
  low: number | null;
  high: number | null;
  // The parts of a combined valuation (D38): comparables and trees, with
  // their bands when stored (from 2026-12-23).
  parts: {
    comparables: number;
    comparables_low?: number;
    comparables_high?: number;
    trees: number;
    trees_low?: number;
    trees_high?: number;
  } | null;
};
// Single-property sales suitable for valuation, each paired with the newest
// available valuation of the unit made on or before the contract date (and
// at most a year before): a valuation never saw the sale it is compared with.
export const valuationOutcomes = (limit = 2000) =>
  q<ValuationOutcome>(
    `SELECT tp.fastnum, tp.address_text AS address, tp.property_type, tp.postcode, t.contract_date::text AS sold_on,
       t.price_isk::float8 AS actual, v.valued_on::text AS valued_on, v.model, v.central::float8 AS central,
       v.low::float8 AS low, v.high::float8 AS high,
       CASE WHEN v.inputs ? 'trees' THEN jsonb_strip_nulls(jsonb_build_object(
         'comparables', v.inputs->'comparables', 'comparables_low', v.inputs->'comparables_low',
         'comparables_high', v.inputs->'comparables_high', 'trees', v.inputs->'trees',
         'trees_low', v.inputs->'trees_low', 'trees_high', v.inputs->'trees_high')) END AS parts
     FROM core.transactions t
     JOIN core.transaction_properties tp USING (faerslunumer)
     JOIN LATERAL (
       SELECT * FROM analytics.property_valuations v
       WHERE v.fastnum = tp.fastnum AND v.available AND v.valued_on <= t.contract_date
         AND v.valued_on > t.contract_date - 365
       ORDER BY v.valued_on DESC, v.valuation_id DESC LIMIT 1) v ON true
     WHERE t.removed_batch_id IS NULL AND t.property_count = 1 AND t.suitable_for_valuation AND t.price_isk > 0
     ORDER BY t.contract_date DESC, t.faerslunumer DESC LIMIT $1`,
    [limit],
  );

// Tilkynningar: watches, generated notifications and the e-mail outbox.
export const notificationSummary = async () =>
  (
    await q<{
      watches: number;
      watchers: number;
      week: number;
      month: number;
      unread: number;
      email_enabled: boolean;
      email_off: number;
    }>(`
      SELECT (SELECT count(*)::int FROM app.watchlist_items WHERE active) AS watches,
        (SELECT count(*)::int FROM app.users WHERE status = 'active' AND NOT email_notifications) AS email_off,
        (SELECT count(DISTINCT user_id)::int FROM app.watchlist_items WHERE active) AS watchers,
        (SELECT count(*)::int FROM app.notifications WHERE created_at > now() - interval '7 days') AS week,
        (SELECT count(*)::int FROM app.notifications WHERE created_at > now() - interval '30 days') AS month,
        (SELECT count(*)::int FROM app.notifications WHERE read_at IS NULL) AS unread,
        coalesce((SELECT value = 'true'::jsonb FROM ops.system_settings WHERE key = 'notifications.email_enabled'), false)
          AS email_enabled`)
  )[0];

export const watchBreakdown = () =>
  q<{ target_type: string; frequency: string; watches: number }>(`
    SELECT target_type, frequency, count(*)::int AS watches FROM app.watchlist_items WHERE active
    GROUP BY 1, 2 ORDER BY 1, 2`);

export const notificationKinds = () =>
  q<{ kind: string; week: number; month: number; latest: string }>(`
    SELECT kind, count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS week, count(*)::int AS month,
      max(created_at) AS latest
    FROM app.notifications WHERE created_at > now() - interval '30 days' GROUP BY kind ORDER BY month DESC, kind`);

export const outboxSummary = () =>
  q<{ status: string; n: number; latest: string }>(`
    SELECT status, count(*)::int AS n, max(created_at) AS latest FROM app.notification_outbox GROUP BY status
    ORDER BY array_position(ARRAY['failed', 'sending', 'pending', 'sent', 'suppressed'], status)`);

export type OutboxRow = {
  outbox_id: number;
  to_address: string;
  subject: string;
  kind: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  next_attempt_at: string;
  sent_at: string | null;
};
export const outbox = (status: string | null, limit = 100) =>
  q<OutboxRow>(
    `SELECT outbox_id, to_address, subject, kind, status, attempts, last_error, created_at, next_attempt_at, sent_at
     FROM app.notification_outbox WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC, outbox_id DESC LIMIT $2`,
    [status, limit],
  );

// Database growth (§20, D41): the latest daily measurement against the one
// about 30 days earlier, per table and in total, and the size series.
export const growth = async () => {
  const [month, series] = await Promise.all([
    q<GrowthRow>(GROWTH_SQL, [30]),
    q<SizeRow>(SIZE_SERIES_SQL, [400]),
  ]);
  return { month: growthFromRows(month), series: seriesFromRows(series) };
};
