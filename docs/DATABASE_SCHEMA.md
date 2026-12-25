# Database schema

PostgreSQL 17 + PostGIS 3.5 (compose.yaml). Migrations: `db/migrations/NNNN_*.sql`,
applied in order by `npm run db:migrate` (checksummed; an applied migration is
never edited — add a new one). All timestamps are `timestamptz` in UTC; Iceland
is UTC all year, so displayed local time equals UTC.

## Layers

| Schema      | Purpose                                                     | Written by                                 | Read by       |
| ----------- | ----------------------------------------------------------- | ------------------------------------------ | ------------- |
| `raw`       | Source rows as received, one version per change             | worker                                     | worker        |
| `staging`   | Typed/validated rows of the latest batch; match candidates  | worker, admin review                       | worker, admin |
| `core`      | Canonical entities and history                              | worker (admin: match/verification columns) | site, worker  |
| `analytics` | Derived views                                               | —                                          | site          |
| `app`       | Users, sessions, private data, notifications                | site, worker                               | site, worker  |
| `ops`       | Sources, jobs, runs, batches, watermarks, quality, settings | worker (admin: requests, flags)            | admin, worker |

The site connects as `fasteign_web` (granted in 0006): SELECT on core/analytics/ops,
full DML on app, and only the few admin-editable columns elsewhere. The worker
and migrations use the owner role.

## Tables (by migration)

**0001 foundation**

- `ops.data_sources` (source_code, classification, enabled, min_request_interval_ms, attribution, terms_note, config)
- `ops.job_definitions` (frequency every_3h|daily|weekly|monthly|on_demand, run_order, enabled, max_attempts, timeout_seconds)
- `ops.job_runs` (trigger, dry_run, attempt, status, counts extracted/inserted/updated/unchanged/removed/rejected/unmatched/duplicated, watermarks, summary, error) and `ops.job_run_events`
- `ops.job_requests` (admin "run now"; picked by `process-requests`)
- `ops.import_batches` (one file/response set; unique loaded SHA-256 per source)
- `ops.source_watermarks`, `ops.rejected_records`, `ops.data_quality_checks`, `ops.data_quality_issues`, `ops.reconciliation_results`, `ops.system_settings`, `ops.schema_migrations`
- `raw.hms_kaupskra` (row_key FAERSLUNUMER|FASTNUM, version, row_hash, payload, first/ended batch, end_reason), `raw.hms_register_values` (assessment columns per FASTNUM), `raw.hms_stadfangaskra` (key HNITNUM); view `raw.hms_kaupskra_current`
- `staging.hms_transactions` (typed, valid, reasons[], warnings[]), `staging.match_candidates`
- `core.land_parcels` (landnr) → `core.addresses` (heinum, geom, normalized_key, location_status) → `core.address_points` (hnitnum); `core.address_aliases` (official, dative, range, manual)
- `core.buildings` (landnr + matshluti), `core.property_units` (fastnum, heinum, building_id, fepilog, type, area, rooms, built_year; since 0026 also Reykjavík homes from the city register, `attributes_source = 'register'`)
- `core.property_assessments` (fasteignamat, fyrirhugað, brunabótamat; versioned by batch)
- `core.transactions` (faerslunumer; price, property_count, suitable_for_valuation, exclusion_reasons, probable_duplicate_of) and `core.transaction_properties`

**0002** seed sources and settings (auto-accept 0,8; listing grace 48 h / 3 runs).

**0003 listings**

- `raw.listing_observations` (structured fields only, one row per change)
- `core.listings` (source + provider id unique; status active|reserved|unavailable|removed|sold_reported|sold_confirmed|out_of_scope (0012); first/last seen, missing_runs, relisted_count, relist_of, original/current price; matching columns; property_key for duplicates; sold_* from Kaupskrá)
- `core.listing_price_history`, `core.listing_status_history`
- `core.renovation_events` (component, action, scope, stage, extent, years, confidence, evidence ≤ 200 chars, verification_status)
- view `analytics.active_listing_properties`

**0004/0005 index series**: `core.index_series`, `core.index_values` (first of month), `core.index_revisions`.

**0006 app**: `app.users`, `app.invitations`, `app.sessions`, `app.password_resets`,
`app.login_attempts`, `app.audit_log`, `app.user_properties`, `app.maintenance_plans`,
`app.watchlist_items`, `app.notifications`, `app.notification_outbox`, `app.notification_cursors`; web-role grants.

**0007** internal source `internal_notifications` (watermarks) and notification settings.

**0008 postcode scope**: end reason `out_of_scope` and `ops.import_batches.postcode_scope` (D14).

**0009 maintenance**: `core.maintenance_assumptions` (admin overrides of the
service-life defaults in lib/maintenance-assumptions.ts; basis
assumption|verified, source, updated_by); `app.maintenance_plans` gains
`heinum`, name length and fastnum checks, a 256 kB cap on `inputs` and a
unique (user, lower(name)) index (D17).

**0010 admin**: column grants for the website role on `ops.system_settings`
(value, updated_by), `ops.job_definitions` (enabled, frequency, timeout,
attempts) and `ops.data_sources` (enabled) (D15).

**0011 listing analytics**: view `analytics.listing_facts` (one row per
advertisement: observation vs publication dates, days on market per
property_key with a "known" flag, observed reductions, price/m², register
construction year and its source, sale fields) and indexes on first sighting
and street (D18).

**0012 listings out of scope**: status and event `out_of_scope` on
`core.listings` / `core.listing_status_history`, set by the listings sync
(D19).

**0013 valuation history**: `analytics.property_valuations` (fastnum,
valued_on, model, available, central/low/high/ppm, comparables, effective,
confidence, inputs, reason, run_id; unique per unit, day and model; changes
only) (D20).

**0015 Mínar eignir records and documents** (D23, D25):
`app.user_property_records` (renovation, expense, inspection, quote, project;
title, component, date, amount, status, contractor, notes),
`app.user_documents` (bytea content with type, size ≤ 10 MB, sha256, optional
record link; cascades with the property), `app.user_properties.corrections`
(jsonb, ≤ 2 kB: area, rooms, built year, type, note — never written to core),
settings `notifications.valuation_change_pct` and
`documents.max_bytes_per_user`, and `valuation_changed` in the default events
of property watches.

**0016 saved property comparisons** (D26): `app.property_comparisons`
(user, name unique per user, 1–5 `fastnums` checked as seven digits, `inputs`
jsonb ≤ 8 kB with the user's offer, immediate renovation and five/ten-year
maintenance per property). `valuations_refresh` also values their units.

**0017 renovation review** (D29): `core.renovation_events` gains
`submitted_by` (app user), `source_label` (≤ 120), `supersedes` (the claim a
correction replaces) and `review_note` (≤ 300); view
`analytics.renovation_evidence` (claims usable as evidence: not rejected,
user claims only when verified, resolved to fastnum, heinum, building and
advertised property, with `work_year` and `stated_year`); event
`renovation_found` for property and staðfang watches. `fasteign_web` may
INSERT claims (not `listing_id`/`discovered_at`) and UPDATE only the review
columns.

**0018 advertisement pages** (D31): `core.listings.image_url` (the search's
cover photo, https only); `core.listing_details` (one row per advertisement
whose page was read by `listing_details`: `fetch_status` ok|failed,
`failures`, `http_status`, `price_at_fetch` (a later price change re-reads),
`content_hash`, `description` (plain text ≤ 30 000), `images` and
`thumbnails` (hotlinked URLs, same order), `features` (gin index),
`source_fastnum`, `built_year`, `bathrooms`, `fasteignamat`, `brunabotamat`,
`encumbrances`, `listed_on`, `agency`). `fasteign_web` reads it. The
`listings_visir` terms note records the owner's decision.

**0019 features from the description**: `core.listing_details.described_features`
(Svalir, Garður, Lyfta, Bílskúr, Bílastæði named in the description, read by
lib/listing-features.ts; labels only, gin index) and `described_version`
(the rules' `DESCRIBED_VERSION`; 0 = not read). The search's feature filter
uses `features || described_features`.

**0020 valuation models** (D36, D37): `analytics.valuation_models` (name
`forest-v1` since D37, `gbm-v1` before; trained_on, sales, trees,
validation_sales, validation_mdape, band_low/high (log residual 10th/90th
percentiles), params, info, `model` jsonb with the trees (base64 Float32Array
per tree for the forest, flat arrays for the boosted trees), postcode means
and centres; run_id). Written by
`valuation_model_train` (the newest three kept), read by
`valuations_refresh` and the site (`fasteign_web` SELECT). Stored valuations
from the blend have model `ensemble-v2` (`ensemble-v1` before D37) with
`inputs.model_id`,
`inputs.comparables` and `inputs.trees` (and since D38 their bands,
`comparables_low/high`, `trees_low/high`).

**0021 valuation backtests** (D38): `analytics.valuation_backtests`, one row
per quarter (first day) and method (`ensemble`, `comparables`, `forest`):
tested and paired sales, the forest's training sales, mdape, within10,
band_coverage, band_width, the full `metrics` and `by_type` (apartment,
house) as jsonb, run_id, computed_at. Written by `valuation_backtest`
(recomputing a quarter replaces its rows), read by /kerfisstjorn/verdmat
(`fasteign_web` SELECT).

**0022 notification preferences** (D39): `app.watchlist_items.frequency`
also allows `web` (website only, never emailed). `app.users` gains
`email_notifications` (default true), `email_notifications_changed_at`,
`email_notifications_changed_by` (`account` | `link`) and
`unsubscribe_token` (64 hex characters, unique, filled for existing users),
used by /tilkynningar/afskra/[token] and the List-Unsubscribe header.

**0023 own valuation inputs** (D40): `app.user_properties.valuation_inputs`
jsonb (`{"exclude": [...], "assumptions": {"kitchen": 2500000, ...}}`,
default `{}`, an object of at most 4 096 bytes). Private to the user; not
used by `valuations_refresh`.

**0024 operational statistics** (D41): `ops.database_stats` (measured_on,
schema_name, table_name, row_estimate, total_bytes, run_id; primary key the
first three). One row per table of raw, staging, core, analytics, app and
ops per day, and the database total as schema `''`, table `''`. Written by
`ops_statistics`; daily rows kept 120 days, then the first of each month.
Read by /kerfisstjorn (`fasteign_web` SELECT).

**0025 advertisement valuations** (D43): `analytics.listing_valuations`
(listing_id primary key, cascading with `core.listings`; valued_on, model,
available, central/low/high/ppm, comparables, effective, confidence, inputs
jsonb, reason, run_id). One current row per followed advertisement in the
scope that is not matched to a registered unit, valued by
`valuations_refresh` from the advertisement's own facts (size, rooms,
construction year, the page's fasteignamat and flat number); rows of
advertisements matched or no longer followed are deleted. No history: the
unit's Verðmatssaga stays in `analytics.property_valuations`. Read by
listing search, /auglysingar and the advertisement page (`fasteign_web`
SELECT).

**0026 Reykjavík register** (D44): source `lukr_units`. `raw.lukr_units`
(versioned like the other raw tables: row_key `fastnum|FNUM|MHLNR|HAED|EIN`,
`#n` for identical identifiers, the space's attributes and point as payload,
OBJECTID left out). `core.register_units` (fastnum primary key; landnr,
matshluti, floor_code, unit_code, fepilog, street, house_number, use_text,
uses, type_code, residential, home_spaces, property_type, area_m2,
register_rooms (LUKR's count) and rooms (Kaupskrá's), built_year,
fasteignamat/lodamat/brunabotamat in krónur, assessment_year (the year
the values belong to, told by comparison with Kaupskrá; −1 or null when
unknown), heinum with heinum_method exact/building/street/parcel/nearest,
geom, row_count, batch ids; removed_batch_id when it leaves the layer).
`core.property_units.attributes_source` `kaupskra` (default) or
`register`: a home from the register that Kaupskrá does not have. Read by
the site (`fasteign_web` SELECT).

**0014 Mínar eignir details**: `app.user_properties.ownership_pct` (0–100]
next to purchase price, date and notes.

Saved searches (D21) need no table: `app.watchlist_items` with
`target_type = 'search'` and the canonical filter query as `target_key`.

## Identifiers

FASTNUM (7 digits) = one registered property unit. HEINUM = one staðfang
(address). LANDNR = land parcel. FEPILOG (6 digits) = matshluti (2) + floor (2)

- position (2). FAERSLUNUMER = one agreement. None of these is assumed 1:1 with
  another (docs/DECISIONS.md D4).
