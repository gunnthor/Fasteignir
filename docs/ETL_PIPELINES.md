# ETL pipelines and background jobs

All jobs are TypeScript functions registered in `lib/etl/jobs.ts`, run by
`scripts/worker.ts` (see docs/OPERATIONS.md for commands). The runner
(`lib/etl/runner.ts`) gives every run: a row in `ops.job_runs`, an advisory lock
(a second copy reports `locked`), a timeout, cancellation on SIGTERM, event
logging, watermarks committed in the same transaction as the data, dry runs
(everything rolled back) and retries with backoff (5 min × 2^(attempt−1), up
to `max_attempts`).

| Job                        | Schedule               | Source                       | What it does                                                                                                                                                                                                     |
| -------------------------- | ---------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listings_sync`            | every 3 h              | configured listing providers | snapshot → `core.listings`, observations, price/status history, renovation claims, matching                                                                                                                      |
| `listing_details`          | every 3 h              | fasteignir.visir.is pages    | photos, description, features, fastanúmer, fasteignamat of new/changed advertisements → `core.listing_details`; rematch; renovation claims (D31)                                                                 |
| `notifications_generate`   | every 3 h              | internal                     | listing events (also for saved searches, D21) + newly registered sales → `app.notifications`; instant emails and daily/weekly digests → outbox, except website-only watches and users who turned email off (D39) |
| `notifications_send`       | every 3 h              | internal                     | delivers the outbox (development: file `.notifications-dev/outbox.json`; live only with `NOTIFY_EMAIL_LIVE=1`, Resend key and the admin setting)                                                                 |
| `hms_stadfangaskra_import` | weekly                 | HMS Staðfangaskrá CSV        | parcels, addresses, points, aliases, buildings                                                                                                                                                                   |
| `lukr_units_import`        | weekly                 | Reykjavík LUKR unit layer    | spaces → `raw.lukr_units`, one unit per fastanúmer → `core.register_units` (staðfang, assessment year), homes Kaupskrá lacks → `core.property_units` as `register` (D44)                                         |
| `hms_kaupskra_import`      | daily                  | HMS Kaupskrá CSV             | raw versions → staging → transactions, units, assessments, buildings                                                                                                                                             |
| `listings_confirm_sales`   | daily                  | core                         | `sold_confirmed` from a single registered sale in the window                                                                                                                                                     |
| `valuation_model_train`    | daily (trains weekly)  | raw Kaupskrá + core          | random forest on five years of sales → `analytics.valuation_models` when the newest is ≥ 7 days old (`force` param retrains; keeps 3; D36, D37)                                                                  |
| `valuations_refresh`       | daily                  | raw Kaupskrá + core          | estimates (comparables blended with the newest model, D36) for advertised, owned and watched units → `analytics.property_valuations` (changes only; D20)                                                         |
| `valuation_backtest`       | weekly                 | raw Kaupskrá + core          | backtest of the combined estimate, the comparables and the forest on the last 2 complete quarters → `analytics.valuation_backtests` (`quarters` param; D38)                                                      |
| `data_quality_checks`      | daily                  | core                         | 12 checks → `ops.data_quality_issues` (auto-resolve, accepted kept)                                                                                                                                              |
| `listings_rematch`         | weekly                 | core                         | re-match all listings not reviewed by hand                                                                                                                                                                       |
| `hagstofa_indices`         | monthly (1st and 16th) | Hagstofa PX-Web              | CPI, building cost, 4 house price indices; revisions logged                                                                                                                                                      |
| `ops_statistics`           | daily                  | internal                     | size and row estimate of every table and of the database → `ops.database_stats`; old daily rows thinned to monthly (D41)                                                                                         |

## Postcode scope (D14)

The HMS registers and listing sources cover the whole country, but only
postcodes in the scope are loaded: by default 101–271 without 230–269
(`101-229,270-271`; lib/etl/scope.ts), set with `FASTEIGN_POSTCODES`
(`all` turns it off). Kaupskrá keeps an agreement whole when any of its
properties is in scope. Stored rows that fall outside a narrower scope end in
raw with `end_reason = 'out_of_scope'` (not `removed`) and get
`removed_batch_id` in core; nothing is deleted. Listings outside it are not
stored, and stored ones outside it are left untouched rather than marked
gone. Each batch records its `postcode_scope`; a scope change reloads the same
file (and ignores ETag once) instead of skipping it.

## Full-file sources (HMS)

1. Download with ETag/If-Modified-Since (304 → skipped) or `--file <path>`.
2. Same SHA-256 and postcode scope as an already loaded batch → skipped.
3. Header check (missing required columns fail the run; new columns are logged).
4. Mass-removal guard: fewer than 90 % of current rows (not counting rows leaving the scope) → refused unless `--allow-mass-removal`.
5. One transaction: versioned raw rows (changed/removed/restored), staging with
   reasons and warnings, rejections, core upserts, building links.
6. Reconciliation (file vs raw current, raw vs staging, staging valid vs core); any failure rolls back.
7. Watermarks (content hash, ETag, Last-Modified, max registration date, headers) and batch `loaded`.
8. A gzip copy of each distinct file goes to `data/archive/<source>/` (14 newest + first per month).

Reykjavík register (`lukr_units_import`, D44): an ArcGIS layer, not a file,
so steps 1–3 are a count request and pages of 2 000 rows by OBJECTID that must
add up to the count; the response is archived as `json.gz` and `--file
<path>` loads a saved one. The rest follows the same steps: same SHA-256
→ skipped, the 90 % guard (`--allow-mass-removal`), one transaction,
rejections (`invalid_fastanumer`), reconciliation `units_vs_core` (fastanúmer
in the layer = present register units) and `homes_vs_units` (homes to add ≤
register units in `core.property_units`). Advertisements stating a newly
added fastanúmer are matched again in the same transaction.

Kaupskrá specifics: amounts are thousands of ISK (×1000); KAUPVERD repeats on
every unit row of a bundle; the three assessment columns are versioned per
FASTNUM, not per row (D3); suitability reasons are stored, nothing is deleted.

## Listings

A provider result is used only when complete and plausible: a failed fetch, an
incomplete result, fewer than 50 % of currently active listings or more than
20 % rejected rows changes nothing. Lifecycle and duplicate rules: D6.
Only structured fields go into the payload hash and history. Since D31
(2026-12-21) `listing_details` also reads each Vísir advertisement page
(1,5 s apart, ≤ 1 200 pages or 40 min per run; new first, then price changes,
then pages older than 30 days) and stores the description, photo URLs
(hotlinked, never copied), features and stated facts in
`core.listing_details`; the cover photo URL from the search is on
`core.listings.image_url`. Since 0019 each run first re-reads stored
descriptions whose `described_version` is older than `DESCRIBED_VERSION`
(lib/listing-features.ts) for balcony, garden, elevator, garage and own
parking, without fetching pages (`described` in the run summary).

## Adding a source

1. Classify it in docs/DATA_SOURCES.md; insert into `ops.data_sources` in a migration.
2. Write a loader returning counts; use `politeFetch` (identifying User-Agent, spacing, backoff).
3. Make it idempotent (hash/ETag/watermark) and transactional; add reconciliation.
4. Register a `Job` in `lib/etl/jobs.ts`; add DB tests in `tests/db/`.
