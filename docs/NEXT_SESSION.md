# Next session

Read MASTER_PROMPT.md, then docs/PROGRESS.md (authoritative status) and
docs/DECISIONS.md (D1–D18). Nothing since commit 0cd53d0 is committed. On
2026-12-20 the database and worker were installed on the Hetzner server
(`/opt/fasteign-worker`, PostgreSQL 16 on localhost:55432; see
docs/HETZNER_DEPLOYMENT.md). Later that day the website was deployed from the
working tree and connected to that database (role `fasteign_web`); the
owner has an admin invitation (valid until 2026-12-27), no account yet. Site updates: `deploy/push.sh
root@2.29.204.202` (sends new files too); worker updates:
`deploy/worker/push-worker.sh root@2.29.204.202`. The site's build runs
without `DATABASE_URL`: database pages must render per request (D13).
The jobs load only postcodes 101–229 and 270–271 (D14, migration 0008):
on the server since 2026-12-20 17:25 UTC (worker pushed, 0008 applied,
Staðfangaskrá reloaded: 49 702 rows in scope, 90 438 ended out_of_scope,
reconciliation passed). Kaupskrá narrows at the first daily run (04:41 UTC
2026-12-21): check it.

## Local environment

- `npm run db:up` starts PostgreSQL/PostGIS (container `fasteign-db`,
  127.0.0.1:55432). `.env.local` holds `DATABASE_URL` (local-only password).
- `npm run db:migrate` applies db/migrations; `npm run worker -- status`.
- Real data in the local `fasteign` database: Staðfangaskrá, Kaupskrá
  (2026-12-19 file), 13 215 Vísir listings (2026-12-20), Hagstofa indices.
  Reloaded with the postcode scope: 148 549 Kaupskrá rows and 49 172
  addresses current; the rest ended as `out_of_scope`.
  `npm run test:db` uses a separate `fasteign_test` database.
- Browser tests: build, `next start` on `localhost:<port>`, then
  `TEST_BASE_URL=... npx playwright test` with `.env.local` loaded
  (docs/TESTING.md; Eignavakt needs the fixture env).
- A dev server not started by this programme ran on 127.0.0.1:3317 (distDir
  .next-maintenance). Leave it alone; use another port.

## Session 2 (2026-12-20 evening) — done, local only

- Migrations 0009 (maintenance), 0010 (admin grants), 0011 (listing facts
  view) applied to the local dev DB, **not to the server**.
- Maintenance: saved plans, register prefill, labelled assumptions + admin
  page /kerfisstjorn/vidhald (D17, docs/MAINTENANCE_MODEL.md).
- Admin: /kerfisstjorn/stillingar, /kerfisstjorn/gagnalindir, job schedule
  edits, password reset links, /adgangur (D15, D16).
- Listing statistics on /markadur and signed-in search /auglysingar (D18).
- Second real Vísir sync locally (17:28 UTC): 104 new, 86 unavailable, no
  price changes, 17 confirmed sales (stale ads).
- Tests: npm test 260, test:db 38, browser 47 + 3, both builds pass.

## Highest-priority unfinished work

1. Owner approval to deploy session 2: `deploy/worker/push-worker.sh
root@2.29.204.202` (applies 0009–0011 via the worker's migrate) and
   `deploy/push.sh root@2.29.204.202` for the site. Check the server's first
   unattended runs too (`journalctl -u 'fasteign-worker@*'`, `ops.job_runs`;
   daily 04:40, backup 03:35 UTC) — the first daily Kaupskrá run with the
   postcode scope is 2026-12-21 04:41 UTC.
2. Keep syncing listings locally (or decide where Vísir runs) so days on
   market, removals and reductions accumulate; re-check /markadur and
   /auglysingar after a week.
3. Listing search gaps (§15): estimated value vs asking, assessment,
   renovation/maintenance filters, custom map areas, saved searches and
   search notifications over DB listings; map popups should link to /eign.
4. Out-of-scope listings stored before D14 stay `active` forever in
   core.listings (analytics filter them out). Decide: end them with an
   `out_of_scope` status in a new migration, or leave them.
5. (Done in session 2: Staðfangaskrá now resolves rejections that no longer
   occur; tests/db/stadfangaskra.test.ts.)
6. Valuation (§8.4): comparable exclusion and assumption adjustments on the
   DB path, valuation history table, scenario adjustments.
7. Maintenance: document upload (inspection reports, quotes), Mínar eignir
   link per owned property to its plan.

## Open questions for the owner

- Accept the admin invitation created on 2026-12-20 before 2026-12-27
  (otherwise create a new one: docs/HETZNER_DEPLOYMENT.md "Website connection").
- Commit the work? Everything since commit 0cd53d0 is uncommitted.
- Deploy session 2 (migrations 0009–0011 + site)? Not done without approval.
- /auglysingar (Vísir data) requires sign-in; /markadur shows aggregate
  listing statistics publicly. Is that the wanted split?
- Hagstofa does not answer the server: ask them to allow its address, or
  approve loading the index values from a machine in Iceland?
- Both the snapshot pipeline (fasteign-listings timer) and `listings_sync`
  can call the Vísir search; only one should run on the server.
- The Vísir search returns ~13 000 entries including old ids that look stale
  (e.g. the same terraced house 8×); review before relying on "days on market".
- Off-site backups need a destination (none configured).
