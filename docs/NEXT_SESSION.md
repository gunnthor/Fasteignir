# Next session

Read MASTER_PROMPT.md, then docs/PROGRESS.md (authoritative status) and
docs/DECISIONS.md (D1–D22). Sessions 1–3 are committed and pushed (177a074,
af90a2a, 98d6a30). Session 3 was deployed with approval on 2026-12-21
00:20 UTC: worker pushed, installer applied 0012–0014, `sync-jobs`
registered 10 jobs, `valuations_refresh` run once (1 unit: the server has no
listings, so only Mínar eignir/watched units are valued), site deployed
(.next-a); smoke checks passed (/verdmat, /api/estimate incl. a rejected
`exclude`, /eign Verðmatssaga, sign-in redirects). MASTER_PROMPT.md / CONTINUE_PROMPT.md
stay local-only (public repo). On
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

## Session 3 (2026-12-20 night) — committed (98d6a30) and deployed

- Saved advertisement searches as watches (D21): /auglysingar "Vista leit",
  notifications_generate matches them; listed on Mínar eignir.
- Migration 0012 + sync: listings outside the scope become `out_of_scope`
  (D19). Local sync 22:14 UTC moved 5 623.
- Migration 0013 + job `valuations_refresh` (daily, runOrder 45): valuation
  history in `analytics.property_valuations` from raw Kaupskrá (D20);
  lib/sale-cleaning.ts now shared with scripts/fetch-kaupskra.ts.
- /auglysingar: estimated value, fasteignamat and "below estimate" filters,
  sort, estimate column; map popups open /eign when matched.
- /verdmat: exclude comparables and recalculate; own scenario assumptions (D22).
- /eign: Verðmatssaga. Mínar eignir: estimate column, purchase price/date,
  ownership % (migration 0014), notes, link to the property's plan.
- Tests: npm test 266, test:db 44, browser 52 with `--workers=1` (parallel
  runs time out at sign-in), new tests/browser/session3.spec.ts.
- Deploy order used: `deploy/worker/push-worker.sh`, then
  `ssh … bash /opt/fasteign-worker/deploy/worker/install-worker.sh`
  (migrations), then `worker.ts sync-jobs` as user fasteign (the installer
  does not register new jobs), then `deploy/push.sh`. On the server
  `valuations_refresh` has no index (Hagstofa blocked): model
  `comparables-v1`.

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

## Session 2 (2026-12-20 evening) — done and deployed

- Committed 177a074 and pushed; deployed with approval 2026-12-20 20:23 UTC:
  migrations 0009–0011 applied on the server, site switched to `.next-b`,
  24 read-only browser tests pass against https://fasteign.gunnthor.is. The
  server collects no listings, so its /markadur has no listing section and
  /auglysingar is empty.
- Maintenance: saved plans, register prefill, labelled assumptions + admin
  page /kerfisstjorn/vidhald (D17, docs/MAINTENANCE_MODEL.md).
- Admin: /kerfisstjorn/stillingar, /kerfisstjorn/gagnalindir, job schedule
  edits, password reset links, /adgangur (D15, D16).
- Listing statistics on /markadur and signed-in search /auglysingar (D18).
- Second real Vísir sync locally (17:28 UTC): 104 new, 86 unavailable, no
  price changes, 17 confirmed sales (stale ads).
- Tests: npm test 260, test:db 39, browser 47 + 3, both builds pass.

## Highest-priority unfinished work

0. (Done 2026-12-21: session 3 deployed.) Check that the daily timer ran
   `valuations_refresh` (04:46 UTC) together with Kaupskrá.
1. Check the server's first unattended runs (`journalctl -u 'fasteign-worker@*'`, `ops.job_runs`;
   daily 04:40, backup 03:35 UTC) — the first daily Kaupskrá run with the
   postcode scope is 2026-12-21 04:41 UTC.
2. Keep syncing listings locally (or decide where Vísir runs) so days on
   market, removals and reductions accumulate; re-check /markadur and
   /auglysingar after a week.
3. Listing search gaps (§15) left: renovation and maintenance filters,
   custom map-drawn areas, distance from a location, favourites/sharing.
   Done in session 3: estimate/assessment filters, saved searches and
   notifications, map popups to /eign.
4. (Done in session 3: out-of-scope listings, D19.)
5. (Done in session 2: Staðfangaskrá now resolves rejections that no longer
   occur; tests/db/stadfangaskra.test.ts.)
6. Valuation (§8.4/§9): history chart (table now), "meaningful valuation
   change" notifications from analytics.property_valuations, asking vs
   estimate on /eign, saving own assumptions/exclusions. Done in session 3:
   exclusion, own scenarios, history table and job.
7. Mínar eignir / maintenance: document uploads (PDF, images, CSV, Excel;
   needs a storage decision — database bytea with size caps is simplest and
   is backed up), personal corrections of register facts, nearby recent sales
   and active listings (§18). Done: plan link per property, purchase details.
8. /verdmat property lookup still prefills bundle-contract areas from the
   file snapshot (KNOWN_ISSUES); consider the same guard as D20.

## Open questions for the owner

- Accept the admin invitation created on 2026-12-20 before 2026-12-27
  (otherwise create a new one: docs/HETZNER_DEPLOYMENT.md "Website connection").
- Hagstofa does not answer the server: ask them to allow its address, or
  approve loading the index values from a machine in Iceland?
- Both the snapshot pipeline (fasteign-listings timer) and `listings_sync`
  can call the Vísir search; only one should run on the server.
- The Vísir search returns ~13 000 entries including old ids that look stale
  (e.g. the same terraced house 8×); review before relying on "days on market".
- Off-site backups need a destination (none configured).
