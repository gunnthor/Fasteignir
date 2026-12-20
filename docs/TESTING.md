# Testing

| Suite                | Command                                    | Needs                                                                                                       | Count (2026-12-20)  |
| -------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------- |
| Unit                 | `npm test`                                 | nothing                                                                                                     | 260 pass            |
| Database integration | `npm run test:db`                          | `npm run db:up`; uses database `fasteign_test` (dropped and recreated; refuses names not ending in `_test`) | 39 pass             |
| Browser              | `npx playwright test` with `TEST_BASE_URL` | a running build                                                                                             | 50 pass (see below) |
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
- `accounts.test.ts`: invitations, password rules, sessions (hashed), disabled
  users, lockout, cross-user isolation, notifications to the right users only,
  idempotency, digests, outbox retry, live email refused unless enabled.

Parallel work: point `TEST_DATABASE_URL` at another database whose name ends
in `_test` (e.g. `…/fasteign_maint_test`) so two runs do not drop each
other's database. New DB test files: `maintenance.test.ts` (plan isolation,
limits, register facts, renovation-year rules, assumption overrides and their
audit), `admin.test.ts` (settings, schedules, sources, reset links, as
`fasteign_web`), `listing-analytics.test.ts` (listing facts, suppression,
scope, search), `stadfangaskra.test.ts` (rejections resolved by a later file).

## Browser tests

Start a production build, then run with `TEST_BASE_URL=http://localhost:<port>`.
Use `localhost`, not `127.0.0.1`. Accounts tests need `DATABASE_URL` in the
test process too (`set -a; . ./.env.local; set +a`).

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
- Last full run 2026-12-20 evening: 47 pass against a local production build
  with the dev DB (Eignavakt titles excluded), then maintenance-plans 3/3.

## Evaluations (not pass/fail)

- `npm run backtest` — comparable-sales estimator by lookback.
- `node --env-file=.env.local --import tsx scripts/backtest-time-adjustment.ts`
  — with/without index adjustment (D9); writes data/evaluation/time-adjustment.json.
