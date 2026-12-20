-- 0010 Administration: settings editor (Kerfisstillingar), data sources and
-- job schedules (Gagnalindir). Privileges of the website role only.
--
-- ops.system_settings.updated_by exists since 0001 (text, 'user:<user_id>'
-- like ops.job_requests.requested_by); the website may now record it.
-- Password resets use app.password_resets from 0006 (the website already has
-- full rights on app.*). The worker keeps these edits: syncJobDefinitions
-- refreshes only descriptions and sources of existing jobs.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT UPDATE (value, updated_at, updated_by) ON ops.system_settings TO fasteign_web;
    GRANT UPDATE (enabled, frequency, timeout_seconds, max_attempts, updated_at) ON ops.job_definitions TO fasteign_web;
    GRANT UPDATE (enabled, updated_at) ON ops.data_sources TO fasteign_web;
  END IF;
END $$;
