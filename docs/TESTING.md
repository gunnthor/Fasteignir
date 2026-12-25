# Testing

| Suite                | Command                                    | Needs                                                                                                       | Count (2026-12-21)  |
| -------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------- |
| Unit                 | `npm test`                                 | nothing                                                                                                     | 275 pass            |
| Database integration | `npm run test:db`                          | `npm run db:up`; uses database `fasteign_test` (dropped and recreated; refuses names not ending in `_test`) | 51 pass             |
| Browser              | `npx playwright test` with `TEST_BASE_URL` | a running build                                                                                             | 58 pass (see below) |
| Type check           | `npx tsc --noEmit`                         |                                                                                                             | clean               |
| Build                | `npx next build`                           |                                                                                                             | passes              |

All test data is synthetic (Prófunargata, `@example.test`, fastnum 91000xx)
except where a test reads the local database's real register to pick an
existing property (accounts.spec.ts); such tests create and delete only
`e2e-*@example.test` users.

## Database tests (tests/db)

- `kaupskra.test.ts`: initial load and reconciliation, identical file no-op,
  incremental versions (changed/removed/restored), assessment history, mass-removal
  refusal, schema change failure, rejections with reasons, dry run, locking, retry backoff.
- `listings.test.ts`: first sync, matching and review queue, price history,
  failed/incomplete syncs change nothing, unavailable → removed after grace,
  sale confirmation window, relisting.
- `saved-search.test.ts`: saved-search watches (canonical keys, chosen
  events, certain matches only, owner only, stale keys skipped).
- `valuations.test.ts`: valuation targets and scope, reasons without
  estimate, bundle-contract areas, history rows kept only on change.
- `accounts.test.ts`: invitations, password rules, sessions (hashed), disabled
  users, lockout, cross-user isolation, notifications to the right users only,
  idempotency, digests, outbox retry, live email refused unless enabled.

Parallel work: point `TEST_DATABASE_URL` at another database whose name ends
in `_test` (e.g. `…/fasteign_maint_test`) so two runs do not drop each
other's database. New DB test files: `maintenance.test.ts` (plan isolation,
limits, register facts, renovation-year rules, assumption overrides and their
audit), `admin.test.ts` (settings, schedules, sources, reset links, as
`fasteign_web`), `listing-analytics.test.ts` (listing facts, suppression,
scope, search), `stadfangaskra.test.ts` (rejections resolved by a later file). Session 10:
`notification-prefs.test.ts` (D39: website-only watches, per-watch events,
email switch and cursor, unsubscribe tokens, suppression in queue and
delivery, footer and List-Unsubscribe headers), `valuation-inputs.test.ts`
(D40: saving parts separately, validation, owner only, size CHECK),
`ops-stats.test.ts` (D41: measurement, growth window, thinning, job run and
dry run).

## Browser tests

Start a production build, then run with `TEST_BASE_URL=http://localhost:<port>`.
Use `localhost`, not `127.0.0.1`. Accounts tests need `DATABASE_URL` in the
test process too (`set -a; . ./.env.local; set +a`). On `127.0.0.1` (the
config's default) the production session cookie is `Secure`, so
`page.request` downloads answer 401 (session4's document test);
`FASTEIGN_INSECURE_COOKIES=1` on the server also avoids it.

- app, features, ux, maintenance, phase2, listings: 35 pass with `.env.local`.
- eignavakt: start the server with `LISTINGS_VISIR=0 EIGNAVAKT_DEV=1
LISTINGS_FIXTURES=1 EIGNAVAKT_DEV_DIR=.eignavakt-test` (otherwise they fail or
  skip, and a cron test could call the real Vísir site): 6 pass.
- accounts: 2 pass (invite → Mínar eignir → follow → admin → invite → sign out → non-admin 404).
- building-history: 1 pass (timeline filters, Tímarit.is links); works with or without a database.
- maintenance-plans: 3 (sign-in prompt; register prefill → save → reopen →
  update → other user denied → delete; admin assumption override).
- admin: 3; listing-search: 3 (signed-out redirect, search, market section).
- Specs create only `e2e-…-<stamp>@example.test` users and delete only their
  own, so specs can run in parallel.
- session3: 4 (saved search from /auglysingar listed on Mínar eignir,
  estimates in results, purchase details with validation, Verðmatssaga on
  /eign, comparable exclusion and own assumptions on /verdmat). Needs a
  `valuations_refresh` run in the database.
- session4: 3 (Mínar eignir property page: record, PDF upload and
  download headers, HTML refused, correction, another user gets 404 for the
  page and the document, signed-out download 401; /eign valuation chart and
  asking-price gap; /auglysingar place + distance, ambiguous street, drawing
  a polygon on the map and clearing it).
- session8: 5 (/eign overview signed out: no photo, asking price, ad
  history or nearby ads, map ready, comparables and maintenance tables, every
  section link has a target; signed in: photo without referrer, asking price,
  ad history, sources, following; phone width without overflow; admin
  Innlestrar batch → run, Keyrslusaga status filter and duration sort;
  /markadur quarterly/annual development with the CPI column).
  Needs a database with matched advertisements whose page was read.
- session9: 3 (/api/estimate blends with the newest model, returns each
  method's backtest and drops the blend at another lookback; /verdmat shows
  the three methods' table (D38) and the comparables' backtest; /eign price
  development chart and table, both parts under the estimate and in
  Verðmatssaga, sources mention the model). session6's Verðmatslíkön test
  also checks the weekly comparison section (D38). Needs a database with a trained
  model (`forest-v1`) and `ensemble-v2` valuations; skips otherwise.
- session10: 4 (D39: watch frequency/events and the email switch on Mínar
  eignir, a refused save keeps the form; the unsubscribe page without
  signing in changes nothing until a button is pressed; the RFC 8058
  one-click endpoint. D40: assumptions and exclusions saved on the property
  page, "Þitt mat", /verdmat opened with `exclude` and `forsendur`, "þitt
  mat" in the list). accounts.spec also checks "Vöxtur gagnagrunns" (D41).
- til-solu-db: 2; start the server with `EIGNAVAKT_DEV=0 LISTINGS_VISIR=0`
  (otherwise it skips). The feed may report "stale" when the local
  listings_sync is older than 3 h; the test accepts that.
- Session 12 (D44, 2026-12-25): npm test 347, test:db 96, browser 89
  passed + 2 skipped (til-solu-db) serial against a build without
  `DATABASE_URL` run with `.env.local` and the Eignavakt switches; phase2's
  unit test failed once (the register adds an 8th unit at Langahlíð 19, so
  the list folds), was updated and passed. New: tests/lukr-units.test.ts
  (10: parsing, raw keys, homes, rooms mapping, aggregation, index merge,
  empty history, record facts, new-series year),
  tests/db/register-units.test.ts (3: one unit per fastanúmer, staðfang
  methods, only unsold homes added, blocks and shops left out, unchanged
  layer skipped, the 90 % guard, removal unless referenced),
  tests/browser/session12.spec.ts (3: lookup and estimate with the
  register's fasteignamat, /verdmat prefill, /eign without sales). Needs a
  database with `lukr_units_import` and `valuations_refresh` run.
- Session 11 (D42–D43, 2026-12-24): npm test 337, test:db 93, browser
  83 pass + 6 skipped, same setup. New unit file tests/assessment.test.ts
  (assessment years and levels, floors, the register's year, the
  comparables' adjustment, the assessed forest against the plain one,
  per-type bands, advertisement subjects); tests/db/valuations.test.ts
  values advertisements (0025) and reads them through `SEARCH_FROM`;
  listing-details.test.ts reads one on the advertisement page.
- Session 10 (D39–D41, 2026-12-23): npm test 329, test:db 92, browser
  83 pass + 6 skipped, same setup. New unit file tests/valuation-inputs.test.ts (3).
- Session 9, third part (D38, 2026-12-23): npm test 326, test:db 80,
  browser 79 pass + 6 skipped, same setup. New: tests/backtest.test.ts (4),
  tests/db/valuation-backtest.test.ts (2). Run DB test files one at a time
  (`--test-concurrency=1`, as `npm run test:db` does): two files at once
  recreate the same `fasteign_test` database and hang.
- Session 9, second part (D37): 79 pass + 6 skipped with
  `TEST_BASE_URL=http://localhost:3001` (with the default 127.0.0.1 the
  signed-in `page.request` calls in listings and session4 get 401: the
  production session cookie is Secure).
- Session 9 (2026-12-22): 79 pass + 6 skipped, same setup as session 8.
- Session 8 (2026-12-22): 75 pass + 6 skipped (Eignavakt fixture server)
  with `--workers=1` against a build without `DATABASE_URL`
  (`FASTEIGN_DIST_DIR=.next-nodb`) started with `.env.local`,
  `EIGNAVAKT_DEV=0 LISTINGS_VISIR=0`.
- Run with `--workers=1` (or few workers): in parallel, sign-ups (password
  hashing) slow the server and up to 6 tests time out at sign-in; serially
  all pass.
- Session 4 (2026-12-21): 55 pass with `--workers=1` against a local
  production build; the one Eignavakt test that needs the fixture server
  fails without it (expected), and eignavakt.spec passes 6/6 against a
  server started with `LISTINGS_VISIR=0 EIGNAVAKT_DEV=1 LISTINGS_FIXTURES=1
EIGNAVAKT_DEV_DIR=.eignavakt-test`.
- Session 3 (2026-12-20 night): 52 pass with `--workers=1` against a local
  production build (built without `DATABASE_URL`, run with `.env.local`),
  Eignavakt excluded.
- Earlier full run 2026-12-20 evening: 47 pass against a local production build
  with the dev DB (Eignavakt titles excluded), then maintenance-plans 3/3.

## Evaluations (not pass/fail)

- `npm run backtest` — comparable-sales estimator by lookback.
- `node --env-file=.env.local --import tsx scripts/backtest-time-adjustment.ts`
  — with/without index adjustment (D9); writes data/evaluation/time-adjustment.json.
