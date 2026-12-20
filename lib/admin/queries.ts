// Read models for the administration pages (/kerfisstjorn). Each query checks
// requireAdmin() itself; nothing here filters by user.
import { requireAdmin } from "../auth/session";
import { getPool } from "../db/pool";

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
export const runs = (job: string | null, limit = 100) =>
  q<RunRow>(
    `SELECT run_id, job_name, trigger, dry_run, attempt, status, started_at, finished_at, duration_ms, extracted, inserted,
       updated, unchanged, removed, rejected, unmatched, error_message, host
     FROM ops.job_runs WHERE ($1::text IS NULL OR job_name = $1) ORDER BY started_at DESC LIMIT $2`,
    [job, limit],
  );

export const runEvents = (runId: number) =>
  q<{ at: string; level: string; message: string; detail: unknown }>(
    "SELECT at, level, message, detail FROM ops.job_run_events WHERE run_id = $1 ORDER BY at, event_id LIMIT 500",
    [runId],
  );

export const counts = async () =>
  (
    await q<Record<string, number>>(`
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
      (SELECT count(*)::int FROM app.notification_outbox WHERE status IN ('pending', 'failed')) AS outbox_pending`)
  )[0];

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
