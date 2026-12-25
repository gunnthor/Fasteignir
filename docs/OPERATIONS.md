# Operations

## Local

```bash
npm run db:up                 # PostgreSQL/PostGIS in Docker, 127.0.0.1:55432
npm run db:migrate            # apply migrations, register jobs and quality checks
npm run worker -- status      # migrations, jobs, last runs, watermarks
npm run worker -- run hms_stadfangaskra_import --file data/raw/stadfangaskra.csv
npm run worker -- run hms_kaupskra_import            # downloads (conditional GET)
npm run worker -- run lukr_units_import              # Reykjavík register (D44); --file <saved .json[.gz]>
npm run worker -- run listings_sync --dry-run        # counts only, rolled back
npm run worker -- run-scheduled daily
npm run worker -- retry-failed
npm run worker -- process-requests                   # jobs requested in /kerfisstjorn
FASTEIGN_SITE_URL=http://localhost:3000 npm run worker -- invite you@example.test --admin
FASTEIGN_SITE_URL=http://localhost:3000 npm run worker -- reset-link you@example.test  # single-use, 24 h
```

`.env.local` (git-ignored) holds `DATABASE_URL`; `FASTEIGN_POSTCODES` sets
the postcodes the jobs load (default `101-229,270-271`, `all` for the whole
country; docs/ETL_PIPELINES.md). Options for `run`:
`--dry-run`, `--file <path>`, `--force` (ignore ETag), `--allow-mass-removal`,
`--param key=value`. Exit code ≠ 0 when a run failed.

`invite` and `reset-link` only print a link (no email is sent, D10). A reset
link works once within 24 hours, replaces that user's earlier unused links and
signs out all of the user's sessions when used; administrators can create the
same link on /kerfisstjorn/notendur.

## Server (installed 2026-12-20)

Worker code, secrets and backups live in `/opt/fasteign-worker`; the database
is Ubuntu's PostgreSQL 16 on `127.0.0.1:55432` (docs/HETZNER_DEPLOYMENT.md).
Run worker commands as `fasteign` with its environment:

```bash
cd /opt/fasteign-worker
w() { sudo -u fasteign bash -c "set -a; . ./.env.worker; set +a; node --import tsx scripts/worker.ts $*"; }
w status
w run hms_kaupskra_import --dry-run
systemctl start fasteign-worker@daily      # a whole schedule group, as the timer does
```

- Timers (`systemctl list-timers 'fasteign-*'`): every_3h at :17 every third
  hour, daily 04:40, weekly Sunday 05:20, monthly 1st and 16th 06:10,
  maintenance every 15 min (retries, admin requests), backup 03:35
  (Atlantic/Reykjavik = UTC; each with a few minutes' random delay).
- Logs: `journalctl -u 'fasteign-worker@*' -n 200`; run history in
  `ops.job_runs` (or /kerfisstjorn/keyrslur once the site uses the database).
- Stop safely: `systemctl stop 'fasteign-worker@*'` (SIGTERM; the running job
  rolls back and is recorded as interrupted).
- Disable one job: `UPDATE ops.job_definitions SET enabled = false WHERE job_name = '...'`
  (as `sudo -u postgres psql -p 55432 -d fasteign`), or /kerfisstjorn later.
  Disabled on the server: `hagstofa_indices` (Hagstofa unreachable from it).
- SQL console: `sudo -u postgres psql -p 55432 -d fasteign`.

## Backups

- Nightly `pg_dump` (custom format) to `/opt/fasteign-worker/backups`, verified
  with `pg_restore --list`, with a `.sha256`; keeps 7 daily, 4 Sunday, 6
  first-of-month. Locally the same script uses the Docker container.
- Restore test (run as root on the server): `bash
/opt/fasteign-worker/deploy/worker/db-restore-test.sh` restores the latest
  dump into `fasteign_restore_test`, compares row counts of key tables with the
  live database and drops the scratch database. Passed on the server and
  locally on 2026-12-20.
- Off-server copies are not configured (needs a destination the owner chooses).
- Restore for real: stop the worker timers, then as postgres
  `pg_restore -p 55432 --clean --if-exists -d fasteign < backups/<file>.dump`,
  then start the timers again.

## Incidents

| Symptom              | Check                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| A job keeps failing  | /kerfisstjorn Yfirlit shows the error; `ops.job_run_events` for details                                 |
| HMS file "too small" | Mass-removal guard; inspect the file; rerun with `--allow-mass-removal` only if HMS really removed rows |
| Schema change        | Run fails with the missing columns listed; update the loader                                            |
| Listings collapse    | Sync refused (< 50 % of active); provider likely broken; nothing was removed                            |
| Stale data           | `stale_source` quality check; source watermarks on Yfirlit                                              |
