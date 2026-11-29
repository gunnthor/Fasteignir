# Fasteign Phase 3: listings map and Eignavakt — progress

## Current phase

Implementation, tests and documentation complete for everything that can run without
external access (2026-10-18, session `fasteignir-ae`). **Not live, and not ready for
production review**: no licensed listing source exists, and the store and email
provider are not provisioned. Uncommitted on `main`, on top of the uncommitted UX phase
(FASTEIGN_UX_PROGRESS.md). Nothing committed, pushed or deployed.

Full design, security model, costs and activation steps: `docs/EIGNAVAKT.md`.

## Update 2026-10-18 (later): real listings plugged in locally

- Owner chose the unlicensed public search endpoint behind fasteignir.visir.is,
  accepting the risk. New `visirProvider` (lib/listing-providers.ts), documented in
  docs/EIGNAVAKT.md §1a. On with `LISTINGS_VISIR=1` (set in the git-ignored
  `.env.local`); refused in production unless `LISTINGS_VISIR_PRODUCTION=1`.
- Mapping built from a 21-listing sample (postcode 103); unit tests use a synthetic
  copy of that format (tests/fixtures/visir-search.json).
- Browser tests now use `.eignavakt-test/` (`EIGNAVAKT_DEV_DIR`) and skip unless the
  server has only fixtures, so they never wipe local data. `npm run listings:sync`
  reads `.env.local`.
- Tests: 159/159 unit, 37/37 browser (production build).
- **Not done:** the first real sync. The permission system blocked my bulk download
  of the endpoint, so the owner runs `npm run listings:sync` (or approves it).
  Then check the rejected count (more than 20% invalid rejects the sync) and the
  sale_or_rent and category assumptions against the full feed.
- Before any production use: rewrite the "only licensed sources" text on
  /eignavakt, /um-gognin and the no-listings card.

## Completed

- Gate A: source investigation (fasteignir.is partner API is credentialed and
  unlicensed for third parties; mbl.is has no feed and blocks automation). See the table
  in docs/EIGNAVAKT.md §1.
- Gate B: normalized schema, validation, provider interface; dev fixtures; fasteignir.is
  adapter skeleton (documented fields only); generic licensed JSON feed adapter;
  reconciliation state machine with rejection rules, baseline, unavailable→withdrawn,
  never-inferred sales, price history; freshness.
- Gate C: `/til-solu` map-first explorer: clustered GeoJSON source, price pills, stacked
  addresses, preview, detail, viewport-synchronized list, three view modes, filters
  (price, size, type, rooms, bedrooms, municipality, postcode, newly listed, open house),
  mobile bottom sheet and filter drawer, fixture/stale/no-source banners, first-visit
  hint.
- Gate D: circle (drag or tap) and polygon drawing; move/resize/vertex edit, midpoint
  insert, vertex delete, undo, cancel; touch-safe handles; keyboard alternative (circle at
  map centre + radius slider); multiple named, coloured areas with filters, pause, delete
  with undo; drafts in localStorage; geodesic matching, strict validation.
- Gate E: verified email subscriptions (no storage before verification), HMAC management
  and unsubscribe links in URL fragments, rate limits, RFC 8058 one-click unsubscribe,
  instant or daily digest, idempotent matching and delivery, delivery log, `Mín eignavakt`
  management page, cron endpoint, GitHub scheduler workflow.
- Gate F: listing detail shows asking price, model estimate and HMS comparables as three
  labelled categories via the existing `/api/estimate`; links to sales history,
  valuation and market.
- Gate G: Playwright flow from a new fixture listing to a verified subscriber's single
  alert email, plus polygon, keyboard, mobile, touch and failure tests.
- Docs: docs/EIGNAVAKT.md, README, ARCHITECTURE, DATA_SOURCES, /um-gognin section,
  .env.example.

## Files

New: lib/geo.ts, lib/listing-{types,validate,reconcile,fixtures,providers,store,api,filter,cycle}.ts,
lib/watch.ts, lib/watch-drafts.ts, lib/eignavakt{,-config,-store,-email,-server}.ts, lib/mailer.ts,
components/til-solu-{explorer,map}.tsx, components/listing-card.tsx, components/watch-panel.tsx,
components/eignavakt-client.tsx, app/til-solu/page.tsx, app/eignavakt/{page,stadfesta/page,stjorna/page,afskra/page}.tsx,
app/api/til-solu/route.ts, app/api/eignavakt/{subscribe,verify,manage,link,unsubscribe,cron}/route.ts,
scripts/listings-sync.ts, .github/workflows/listings.yml, docs/EIGNAVAKT.md,
tests/{geo,listing-pipeline,eignavakt,adapters}.test.ts, tests/fixtures/listings.ts, tests/browser/eignavakt.spec.ts.
Edited: lib/nav.ts, components/footer.tsx, app/sitemap.ts, app/um-gognin/page.tsx,
app/globals.css (appended block), .github/workflows/refresh.yml (e2e server env),
.gitignore, .env.example, package.json (`listings:sync`), README.md, ARCHITECTURE.md,
DATA_SOURCES.md. No new npm dependencies.

## Test results (final build)

- `npm run typecheck`: pass. `npm test`: 157/157 (40 new).
- `npm run build`: pass.
- `npx playwright test` against `next start` with `EIGNAVAKT_DEV=1 LISTINGS_FIXTURES=1`:
  37/37 (31 existing + 6 new).
- Screenshot matrix: 6 pages × 375/390/768/1280/1440 × light/dark = 60 shots, no overflow,
  no console errors, one h1, no unnamed buttons or unlabelled fields. No-source production
  state checked on a server without the switches.
- Measured: 3,000 listings → stored snapshot 193 kB (base64 gzip), API payload 115 kB gzip;
  reconciliation ~7 ms; matching 1,000 subscribers × 10 areas × 50 new listings ~140 ms.
  `/til-solu` loads ~2.1 MB uncompressed JS (home: ~2.5 MB).

## Quality score (evidence-based)

| Category                              | Weight |   Score | Why                                                                                                                                                      |
| ------------------------------------- | -----: | ------: | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active listing accuracy and freshness |    20% |     5.0 | Reconciliation, freshness and warnings are built and tested, but **no real listing data**: externally blocked.                                           |
| Map usability and visual design       |    20% |     8.7 | Tested desktop/mobile/dark/keyboard/touch; only with fixtures and a neutral test tile.                                                                   |
| Geographic drawing and matching       |    15% |     9.2 | Circle and polygon, editing, touch, validation, boundary tests. Polygons need a pointer.                                                                 |
| Notification reliability              |    20% |     7.8 | Idempotent pipeline tested end to end (memory and Upstash-protocol stores, Resend contract); never run against real Upstash/Resend or a verified domain. |
| Code quality and maintainability      |    10% |     8.5 | Typed, isomorphic geometry, one sync path, no new dependencies, documented.                                                                              |
| Testing and security                  |    10% |     9.3 | All required special cases; fragment tokens, HMAC links, no enumeration, rate limits.                                                                    |
| Performance and cost efficiency       |     5% |     9.0 | Measured payloads; free tiers suffice initially.                                                                                                         |
| **Weighted**                          |        | **7.9** | Below 8.5 because of external blockers (first and fourth rows).                                                                                          |

Iteration log: first pass 7.65 → added Upstash/Resend/provider contract tests and the full
flow on the Upstash protocol, a touch-drag test, a one-row filter bar at laptop widths,
a first-visit hint, ARIA tab keyboard support, periodic refresh, a slimmer payload → 7.9.
The remaining gap needs a listing licence and provisioned services; estimated ~8.9 once
those are connected and verified.

## External blockers

1. Written licence and credentials from a listing provider (Sýn/fasteignir.is, Árvakur/mbl.is
   or agencies) covering display, caching, alerts, images, attribution, status semantics.
2. Owner approval to create Upstash Redis and Resend accounts (free tiers), and DNS
   records (SPF/DKIM/DMARC) to verify the sending domain.
3. Owner approval to deploy.

## Next actions

1. Owner: decide on provider outreach; review docs/EIGNAVAKT.md §1 and §6.
2. Optionally hide the "Til sölu" nav item until a source is connected (it currently
   leads to an honest "no listings connected" map).
3. When access exists: follow docs/EIGNAVAKT.md §6 (verify adapter mapping against real
   responses first), then rerun the score.
4. Commit when the owner asks (the UX phase is also uncommitted in the same tree).
