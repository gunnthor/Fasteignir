# Architecture decisions

Newest last. Each entry: context, decision, consequences. Earlier decisions
(file snapshots, Hetzner hosting, Eignavakt store) are in ARCHITECTURE.md and
docs/DEPLOY.md.

## D1 — PostgreSQL + PostGIS as the historical store (2026-12-20)

Context: MASTER_PROMPT.md asks for an ETL-oriented, layered database with
history, users, watchlists and job history. The site so far used gzip file
snapshots built daily (ARCHITECTURE.md), which cannot hold per-user data,
versioned history or execution logs. ARCHITECTURE.md already named
"indexed Postgres/PostGIS" as the growth path.

Decision: PostgreSQL 17 + PostGIS 3.5 (`postgis/postgis:17-3.5-alpine`) in
Docker Compose (`compose.yaml`, container `fasteign-db`, volume
`fasteign-pgdata`, network `fasteign`, port `127.0.0.1:55432`). Logical schemas
`raw`, `staging`, `core`, `analytics`, `app`, `ops`. Plain SQL migrations in
`db/migrations` applied by `lib/db/migrate.ts` (checksummed, forward-only,
advisory-locked). Node `pg` driver; no ORM.

Consequences: one new container on the server (~150–300 MB RAM, limited to
768 MB / 1 CPU). The existing file pipeline keeps serving the public pages
unchanged; pages move to the database feature by feature, so nothing breaks
while history accumulates. SQLite (`node:sqlite`) was considered: zero
infrastructure, but no PostGIS, weaker concurrency between web and worker,
and the owner's SQL Server/ETL background fits Postgres schemas better.

## D2 — Worker in TypeScript, scheduled by systemd timers (2026-12-20)

Context: background jobs must run independently of the web process, with
locking, retries and history. The repo is TypeScript and already runs Node
scripts on the server under systemd (deploy/).

Decision: one CLI (`scripts/worker.ts`, `npm run worker -- …`) reusing the
site's parsing code. Jobs are registered in code (`lib/etl/jobs.ts`) and in
`ops.job_definitions` (frequency, enabled, timeout editable). systemd timers
call `run-scheduled every_3h|daily|weekly|monthly`, `retry-failed` and
`process-requests`. Python was not introduced: no model so far needs it, and
two runtimes would double maintenance.

Consequences: a job is a TypeScript function receiving a context with
counters, a logger that writes `ops.job_run_events`, watermarks and an abort
signal (timeout or SIGTERM). Session advisory locks prevent concurrent runs
and vanish if a worker dies; stale `running` rows are closed on the next run.

## D3 — Full-snapshot sources are versioned row by row in raw (2026-12-20)

Context: HMS publishes Kaupskrá and Staðfangaskrá as complete files and
revises old rows. Storing every daily file (48 MB) wastes space; storing only
the latest loses history.

Decision: raw tables keep one version per change of a row (key, version,
row_hash, payload, first_batch_id, ended_batch_id, end_reason). Unchanged rows
are never rewritten. Each load is a single transaction; the same file
(SHA-256) is loaded once; HTTP uses ETag/If-Modified-Since. A file with
fewer than 90 % of the current rows is refused unless `--allow-mass-removal`.
A gzip archive of each distinct download is kept in `data/archive/` (newest 14
plus the first of each month) for reprocessing without re-downloading.

Consequences: the three Kaupskrá columns HMS revises yearly for every row
(FASTEIGNAMAT_GILDANDI, FYRIRHUGAD_FASTEIGNAMAT, BRUNABOTAMAT_GILDANDI) are
not part of the row version; they are versioned per FASTNUM in
`raw.hms_register_values` and `core.property_assessments`. Otherwise every
June would create 230 000 new row versions.

## D4 — Entity model: parcel, address, building, unit, agreement (2026-12-20)

Decision: `core.land_parcels` (landnúmer) → `core.addresses` (staðfang,
HEINUM; several per parcel, e.g. Búðagerði 1–7 share one parcel) →
`core.address_points` (entrances / estimated points, HNITNUM) ;
`core.buildings` = (landnúmer, matshluti from FEPILOG digits 1–2) ;
`core.property_units` (FASTNUM: an apartment, house or separately registered
garage) ; `core.transactions` (FAERSLUNUMER, one agreement) ↔
`core.transaction_properties` (agreement × unit). No 1:1 is assumed between
any two of these. Units without a six-digit FEPILOG or a known address stay
unlinked to a building rather than guessed.

## D5 — Matching never merges ambiguous records (2026-12-20)

Decision: `lib/matching/property.ts` returns a method, a confidence and all
candidates. Order: official FASTNUM (1.0) → address + unit code vs FEPILOG
(0.92 / 0.85) → address with a single residential unit (0.85) → address only
(0.8, unit unknown) → address + floor area (0.7, review) → coordinates (≤0.5,
review). Auto-accept threshold 0.8 (`ops.system_settings`). Below it the
candidate goes to `staging.match_candidates` as `pending_review`.

## D6 — Listings history lives in the database; the file snapshot stays (2026-12-20)

Context: the Codex session extended the /til-solu JSON snapshot with price
and status history. MASTER_PROMPT asks for durable history, duplicate
detection, matching and sale confirmation, which need joins against the
register.

Decision: `listings_sync` (every 3 h) writes each provider's accepted result
to `core.listings` (one row per source listing), `raw.listing_observations`
(only when structured fields change), `core.listing_price_history` and
`core.listing_status_history`. Lifecycle: active → unavailable (missed a
complete sync) → removed (≥ 48 h **and** ≥ 3 missed runs, both settings in
`ops.system_settings`) → relisted; `sold_reported` only when a source says so;
`sold_confirmed` only from a registered Kaupskrá sale of the matched unit
dated 30 days before first sighting to 90 days after removal, and only when
exactly one such sale exists. An incomplete, failed or collapsing result
(< 50 % of active) changes nothing. Duplicates across agencies share a
`property_key` (`fn:<fastnum>`, `ad:<heinum>|<unit>`, else per listing). The
existing snapshot pipeline (lib/listing-cycle.ts) is unchanged and still feeds
the public /til-solu page and Eignavakt.

Consequences: both pipelines poll the same provider when both are scheduled;
on the server only one should call Vísir (see NEXT_SESSION.md).

## D7 — Renovation evidence is stored for review, not published (2026-12-20)

The extractor now returns a ≤ 120-character excerpt per claim (contacts
redacted). `core.renovation_events.evidence` keeps it for administrators;
`recordClaims` strips it before claims enter the public listing snapshot,
keeping the snapshot's original promise that advertisement text is not
republished.

## D8 — Index series from Hagstofa, stored monthly with revisions (2026-12-20)

`core.index_series` / `core.index_values` (first of month) /
`core.index_revisions`. Job `hagstofa_indices` (monthly) loads CPI (VIS01000),
building cost (VIS13001, base 1987) and the four house price indices
(VIS01106) through the English PX-Web API, whose variable codes are ASCII.
Identical responses are skipped by SHA-256. Licence CC BY 4.0; attribution
"Hagstofa Íslands".

## D9 — Comparables are time-adjusted with Hagstofa's house price index (2026-12-20)

Context: the estimator weighted older comparables less but did not move their
prices forward, so in a rising market it under-estimated (median signed
error −2,0 % in the 8-quarter backtest).

Decision: `estimate(..., { timeIndex })` multiplies each comparable's
price/m² by index(latest month published by the valuation date) / index(its
contract month); months closer than two before the valuation date count as
unpublished, so backtests have no look-ahead. Apartments use VIS01106
RI_cap_mult, houses RI_cap_single. Backtest (scripts/backtest-time-adjustment.ts,
11 411 test sales, lookback 24): median absolute error 6,03 % → 5,83 %, within
10 % 71,2 % → 72,1 %, median signed error −2,0 % → −0,4 %, band coverage
80,6 % → 81,4 %; better in 7 of 8 quarters (2026-07 slightly worse, 5,95 →
6,01 %). /api/estimate uses it only at the default lookback and only when the
database holds the index; the shown accuracy figures then come from the
adjusted backtest. Without a database (the current server) nothing changes.

## D10 — Accounts are invite-only with database sessions (2026-12-20)

Opaque 32-byte session tokens in an httpOnly, SameSite=Lax cookie (Secure in
production); only SHA-256 hashes are stored (`app.sessions`), 30-day sliding
expiry. Passwords: scrypt (N=2^15), minimum 10 characters. Ten failures per
address in 15 minutes lock it for that time. Invitations are single-use links
valid 7 days, created by an administrator (or `npm run worker -- invite` for
the first one); no public sign-up and no email is sent for invitations.
Admin pages call `requireAdmin()` in the layout and in every server action and
answer 404 to non-admins. Private rows always filter by the session's user id.

## D11 — Building history uses own sources plus archive search links (2026-12-20)

MASTER_PROMPT §14 asks for a timeline researched from Tímarit.is and other
archives by the worker. Tímarit.is disallows `/api` in robots.txt and states
its images are for private use; the Reykjavík archive disallows all robots;
photo archives charge for publication (docs/DATA_SOURCES.md). So no archive
is fetched, cached or republished. "Saga hússins" (lib/building-history.ts,
components/building-history.tsx) shows what Fasteign's own sources record —
construction year, registered contracts (nominal and in today's money via
CPI, clearly labelled), advertisements, renovation claims with their
verification status — filterable by decade and type, and offers exact-phrase
Tímarit.is search links in the nominative and dative street forms. No
information about people is shown. Revisit if Landsbókasafn offers an API or
permission.

## D12 — Server database: Ubuntu's PostgreSQL 16, worker in its own folder (2026-12-20)

The owner approved installing the database and worker on the Hetzner server.
The server had no Docker. Instead of installing Docker on a server shared with
CS2 Analytics (another daemon, firewall rules), the installer uses Ubuntu
24.04's `postgresql-16` and `postgresql-16-postgis-3` (16.16 / 3.4.2).
Migrations and all 19 database tests were first run against PostgreSQL 16.4 +
PostGIS 3.4.3 locally, with a non-superuser owner as on the server. Local
development keeps Docker (PostgreSQL 17).

The worker lives in `/opt/fasteign-worker`, not `/opt/fasteign`: the website's
daily refresh rebuilds whatever source is in `/opt/fasteign`, so putting new
code there would have deployed the uncommitted website changes the next
morning. The website and worker are updated separately (`deploy/push.sh`,
`deploy/worker/push-worker.sh`).

## D13 — Session checks in every page and query, builds without the database (2026-12-20)

The first deployment attempt of the database-connected website failed on the
server: its build runs without `DATABASE_URL`, so Next.js prerendered
/kerfisstjorn as a static page and its query threw. Looking into it showed a
real hole: only the admin layout called `requireAdmin()`. Next.js renders a
page in parallel with its layout and, on client navigation between admin
pages, renders only the page. A request with the `RSC` and router-state
headers and no session returned the full run history, data-quality and
review pages (reproduced against a local production build). It never reached
the live site, because that build failed.

Now every admin page awaits `requireAdmin()` itself, and every admin query
goes through a helper that checks it first (lib/admin/queries.ts), as the
Next.js authentication guide recommends. `currentUser()` reads the session
cookie before checking for a database, and the pages that branch on
`databaseConfigured()` call `connection()`, so the route table is identical
whether or not the build sees `DATABASE_URL` (checked by diffing both
builds). Tests: tests/admin-guard.test.ts (every admin page, private page
and server action checks the session) and a browser test that sends the
navigation request without a session (fails on the old code, passes now).

## D14 — Track only postcodes 101–271 without 230–269 (2026-12-20)

The owner asked to limit tracking to postcodes 101–271, leaving out 230–269
(Suðurnes), to ease the memory pressure seen when the Kaupskrá import ran out
of memory on the server. The scope (lib/etl/scope.ts, default
`101-229,270-271`, `FASTEIGN_POSTCODES` to change it) is applied when the
files are parsed, before any per-row work, so the jobs hold and write only
those rows. Measured locally with the real files: Kaupskrá peak memory
1 033 MB → 755 MB (235 412 → 148 549 rows), Staðfangaskrá 892 MB → 465 MB
(140 140 → 49 702 rows). The CSV is still decoded whole; streaming it would
cut Kaupskrá further.

Unlike the file-snapshot site, which selects by municipality, the range
includes Vogar (190–191) and leaves out 276 (Kjósarhreppur and part of
Mosfellsbær). A Kaupskrá agreement is kept whole if any of its properties is
in scope. Rows that leave the scope are ended as `out_of_scope`, not
`removed`, and nothing is deleted, so widening the scope again restores them
from the next file. Listings outside the scope are not stored; stored ones
are left untouched so they do not produce false "withdrawn" events.
Migration 0008 adds the end reason and records each batch's scope.

## D15 — Administration edits: validated on the server, audited, kept by the worker (2026-12-20)

Kerfisstillingar (/kerfisstjorn/stillingar) edits `ops.system_settings`
through a registry in lib/admin/rules.ts that mirrors how each key is read
(numbers stored as bare JSON numbers because readers cast
`value::text::numeric`; the email switch as JSON boolean). Ranges:
auto-accept threshold 0,5–1 (2 decimals), removal grace 1–720 h, grace runs
1–50, notifications per watch 1–500. Unknown keys keep their JSON type.
Gagnalindir (/kerfisstjorn/gagnalindir) edits each job's enabled flag,
frequency (the existing timer groups or on_demand), timeout (1–1440 min) and
max attempts (1–10), and toggles sources; sources classified restricted or
unavailable cannot be enabled. A source counts as fresh when one of its jobs
succeeded or found it unchanged within twice its shortest schedule. Every
change runs in one transaction, records `updated_by = 'user:<id>'` where the
table has it, and writes `app.audit_log` with old and new values.
`syncJobDefinitions` keeps these edits (it refreshes only descriptions and
sources). Migration 0010 grants the website role exactly these columns.
Reprocessing rejected records is not offered: a file is loaded once per scope
(one batch), and rejections are re-evaluated with every new file.

## D16 — Password resets by administrator link, no email (2026-12-20)

Following D10, an administrator creates a single-use reset link on
/kerfisstjorn/notendur (or the operator runs `npm run worker -- reset-link
<email>`). Only the token's SHA-256 is stored in `app.password_resets`. It is
valid 24 hours, a new link replaces the user's unused ones, disabled users get
none, and the reset page sends no referrer. Using it applies the invitation
password rules, ends all of the user's sessions, lifts a sign-in lockout and
signs the user in. Signed-in users change their password on /adgangur: the
current password is required, wrong guesses count towards the sign-in
lockout, other sessions end, the current one stays, and open reset links are
voided.

## D17 — Maintenance: labelled life assumptions in code, saved plans as raw input (2026-12-20)

No open Icelandic service-life table was found, so the planner's ~40
service-life ranges are general assumptions kept in code
(lib/maintenance-assumptions.ts), wide, and labelled "Almenn forsenda
Fasteignar, ekki staðfest íslensk heimild" wherever they appear. They fill a
plan only when the user clicks "Nota viðmið". Keeping them in code lets
/vidhald work without a database; administrators override single components
in `core.maintenance_assumptions` (/kerfisstjorn/vidhald, audited), marking a
row "verified" only with a named source. Costs are never assumed. Saved plans
(`app.maintenance_plans`) store the user's raw input strings (validated for
shape and size by parsePlanInputs, 256 kB cap in the database, 50 plans per
user, unique names per user) so unfinished worksheets reopen unchanged.
Register prefill is explicit and conservative: area-proportional shares are
labelled as an approximation of the eignaskiptayfirlýsing, and renovation
years come only from completed, non-partial, non-rejected records of the
same flat or of the whole building. Details: docs/MAINTENANCE_MODEL.md.

## D18 — Listing statistics and search come from one database view (2026-12-20)

Statistics of advertisements (/markadur, "Auglýsingamarkaðurinn") and the
advanced search (/auglysingar) read `analytics.listing_facts` (migration
0011): one row per stored advertisement with derived facts. Duplicates
across agencies count once per `property_key`. Asking prices and registered
sale prices never share a figure; a sale is compared with the original and
last asking price only as a percentage. Our first and last sightings are
kept apart from the source's publication date. A property first seen in a
source's first sync was already on the market: it is not "new", its days on
market are a lower bound ("≥"), and reductions before that sync are unknown;
days run from the property's earliest advertisement. Medians from fewer than
5 observations are suppressed and from fewer than 10 flagged; counts are
always shown. Every query applies the postcode scope (lib/etl/scope.ts),
because rows stored before D14 stay "active" in core.listings. In the search
missing data never counts as "no": each filter has a certain and a possible
condition; unknowns are left out by default but counted, and the user can
include them. Construction year comes from the register (the matched unit,
else the address when all its units agree). The queries run read-only with
JIT off (JIT made them 2–3 times slower); market statistics are cached 10
minutes. /auglysingar requires sign-in because its data comes from the
unlicensed Vísir public search (docs/DATA_SOURCES.md); the aggregate
statistics on /markadur stay public.

## D19 — Listings outside the postcode scope get their own status (2026-12-20, session 3)

About 5 600 advertisements stored before the postcode scope (D14) stayed
`active` in core.listings although nothing followed them any more. Options
were to leave them (queries already filter by postcode), end them in a
migration, or let the sync end them. The sync now does it: a stored
advertisement outside the scope that is still active, reserved or unavailable
moves to the new status `out_of_scope` with an `out_of_scope` event recording
its previous status (migration 0012 only widens the two CHECK constraints).
The scope is configuration (`FASTEIGN_POSTCODES`), so a migration with a
hard-coded range would have been wrong for another installation. Nothing is
deleted, the move is never counted as a removal or a sale, and no
notification is sent. If the scope later widens and the advertisement is
seen again, it is followed again (`seen_again` with `outOfScope: true`).

## D20 — Valuation history from the database (2026-12-20, session 3)

`valuations_refresh` (daily, after Kaupskrá and sale confirmation) runs the
same comparable-sales estimate as /verdmat for units someone has a reason to
look at: matched advertisements still on the market, Mínar eignir and
property watches, inside the postcode scope. Its sales come from the current
Kaupskrá rows in `raw.hms_kaupskra`, cleaned by the same rules as the file
snapshot; those rules moved to `lib/sale-cleaning.ts` and the snapshot script
now calls them (checked against the snapshot: 107 195 of 107 199 shared
contracts get the same usable flag; the 4 others changed suitability at HMS
since the snapshot). Results go to `analytics.property_valuations` (0013) only
when new, moved ≥ 0,5 %, changed availability or four weeks old; a same-day
rerun replaces the day's row. The register's floor area is not used when it
came from a contract covering several units, because Kaupskrá then gives the
whole contract's area (found on real data: 294 m² "flats" valued at 220 m.kr.
against a 58 m.kr. assessment); the latest single-unit contract's area is used
instead, otherwise no estimate with that reason. After this guard no stored
estimate lies outside 0,5–2 × the unit's fasteignamat on the local data.
Asking prices are never inputs. Uses: estimate and assessment filters and
"asking price below estimate" on /auglysingar (worded as a reason to look
closer, never a bargain), the Verðmatssaga section on /eign and current and
first estimate on Mínar eignir.

## D21 — Saved advertisement searches are watches (2026-12-20, session 3)

A saved search is an `app.watchlist_items` row of type `search` whose key is
the canonical query of its filters (status, sorting, paging, view and "include
unknown" left out; parseSavedSearch refuses anything not canonical or with no
filter). notifications_generate runs each saved search's certain conditions
against `analytics.listing_facts` (with the unit's latest estimate and
fasteignamat) for listings with new events since the watermark and the watch's
creation, for the events the user chose (new/relisted, price changes,
removed/sold). Unknown data never notifies. The same dedupe key as other
watches (`le:<event>`) means a user hears about an event once.

## D22 — Comparable exclusion and own assumptions on /verdmat (2026-12-20, session 3)

Users can tick comparables to leave out; the estimate is rerun without every
sale of those properties (so an older sale of the same property cannot take
its place) and shown beside the unchanged original. Scenario adjustments for
kitchen, bathroom, windows, roof, poor condition and upcoming maintenance are
the user's own numbers: no amount is suggested because no statistically
supported premium has been found, and the result is shown apart from the
data-based estimate with a warning not to count maintenance twice.

## D23 — Mínar eignir documents in the database (2026-12-21, session 4)

Uploaded documents (inspection reports, quotes, invoices, photos, CSV/Excel)
are stored as `bytea` in `app.user_documents` (0015), not on disk or in an
object store: they are then covered by the nightly database backup and the
restore test, need no new service, and follow the same per-user row rules as
the rest of `app.*`. Limits keep the small server safe: 10 MB per file
(checked from Content-Length before the body is read, and again after), 50 MB
per user (setting `documents.max_bytes_per_user`), 500 files per user. The
type is decided from the file's first bytes (PDF, JPEG, PNG, WebP; xlsx only
as a zip with `xl/` parts; xls only as OLE; CSV only as NUL-free text), never
from the browser's claim, so SVG/HTML cannot be stored. Downloads require the
owner's session (another user's id answers 404), are always attachments with
`nosniff`, `no-store` and a sandboxing CSP. Upload is a route handler (server
actions are capped at 1 MB) that checks the session and that the Origin is the
site itself. If storage outgrows this, move `content` to files keyed by
sha256 and keep the table as the index.

## D24 — Custom search areas and distance from a place (2026-12-21, session 4)

§15 "custom map-drawn areas" and "distance from a location" are one search
filter, `svaedi`, in the canonical URL: `c:lng,lat,radius` or
`p:lng,lat;…` (5 decimals, at most 40 corners), validated with the same
rules as Eignavakt areas (lib/geo.ts validateGeometry: inside Iceland, radius
100 m–30 km, no self-intersection, at most 60 km across). Because it is part
of the canonical key, a saved search with an area is also §9's "custom areas
drawn on the map" watch, with all the other filters. A typed place is
resolved on the server from Staðfangaskrá (an address, or a street's centre);
names in several postcodes ask for the postcode instead of guessing, and the
page then redirects to the canonical URL. Listings without their own point
use their matched staðfang's point; listings with neither are unknown, not
outside. Polygons are drawn by clicking corners on the /auglysingar map.

## D25 — "Meaningful valuation change" notifications (2026-12-21, session 4)

Property watches notify when the unit's comparable-sales estimate moves by at
least `notifications.valuation_change_pct` (default 5 %). The comparison is
against a per-user baseline: the estimate in the user's last valuation
notification for the unit, else the estimate in force when the watch was
created, else the first estimate after that. So slow drift of many small
steps still notifies once it adds up, and a user is not told twice about the
same move. Only the same model is compared (plain vs index-adjusted, D9), so
switching model never looks like a price change. One notification per unit
and day (`val:<fastnum>:<day>:<model>`). The watermark is the history's
`created_at` (a same-day rerun updates its row). Property watches include the
event by default; 0015 added it to existing property watches, since the
choice did not exist before. Other watch types never get it.

## D26 — Property comparison, favourites and quote comparison (2026-12-21, session 5)

§16 is a signed-in page, /samanburdur/eignir (the area comparison stays at
/samanburdur). Up to five fastanúmer, in the order chosen, from Mínar eignir
checkboxes or typed; the URL (`?f=a,b,c`) is the share link within the
platform: any signed-in user can open it, but the cost inputs are private.
Facts come from the database (register, Kaupskrá, assessments,
`analytics.listing_facts`) and the file snapshot (sales history). Rules:

- Asking prices, days on market and reductions only from an advertisement
  still on the market; a removed one is shown as status, not as a price.
- Estimated value: the stored estimate if available and ≤ 35 days old;
  otherwise the /verdmat method on the snapshot, computed for the page. If
  the user has corrected the register facts in Mínar eignir, the page always
  computes with the corrections ("með þínum leiðréttingum"). The daily job
  keeps storing register-based estimates only, because the history table is
  shared between users.
- Highlights mark the lowest and highest value of a row only when the spread
  is meaningful (5 % prices, 10 % price/m², 15 % size, 10 years, 30 days);
  the legend says lower is not necessarily better.
- Ownership costs are the user's figures: offer (starting from the asking
  price, else the estimate), immediate renovation, and other maintenance in
  five and ten years (starting from the property's saved maintenance plan only
  when that plan is for one unit; a building plan's total is not a flat's
  share). Total = offer + renovation + ten years; five years is inside ten
  and never added. "Tilboðið tekur mið af endurbótum" leaves the renovation
  out of the total, so it is not counted twice. The estimate is never added
  to anything and does not include condition, so nothing is deducted from it.
- Saved comparisons (0016) are private, ≤ 50 per user; their units are valued
  daily like Mínar eignir.

"Favourite properties" (§15) are Mínar eignir with a relation (following,
comparing, buying, owner) rather than a separate table: they already carry
notes, watches and the comparison picker. Contractor quotes are Mínar eignir
records of kind `quote`; the property page compares quotes for the same
component (or title) from the cheapest open one, declined quotes never
counting as cheapest.

## D27 — Vísir listings collected on the server (2026-12-21)

Context: the server collected no advertisements, so /auglysingar, the
listing section of /markadur, listing matching and listing valuations were
empty there. The Vísir public search is unlicensed (D6, docs/EIGNAVAKT.md
§1a); on 2026-10-18 the owner accepted that risk for local use.

Decision: on 2026-12-21 the owner asked for advertisements on the server
from Vísir. `listings_sync` (worker, every 3 h, ~27 paced requests) is the
only pipeline that calls Vísir there; the snapshot timer `fasteign-listings`
stays off. /auglysingar remains sign-in only (D18); images and descriptions
are still not stored.

Consequences: days on market, removals and reductions accumulate on the
server from 2026-12-21. Turning it off means removing the two switches from
`.env.worker`.

## D28 — /eignaleit reads the database when there is one (2026-12-21)

Context: /eignaleit read only the snapshot file from the `fasteign-listings`
scrape, which stays off on the server (D27), so the page was empty there
although `listings_sync` keeps ~7 600 Vísir advertisements in
`core.listings`.

Decision: with `DATABASE_URL` set, /api/listings serves active and reserved
`listings_visir` advertisements in the postcode scope from `core.listings`
(lib/listing-map-feed.ts), one per `property_key`, in the snapshot's row
shape, cached ten minutes. Location is the advertisement's point, else the
staðfang of its exact address match (also while the unit is under review;
rejected matches are ignored). Terraced houses count as "Sérbýli". Map popups
of matched listings open /eign. Like /auglysingar (D18) the page and the API
need sign-in, because the source is unlicensed. Without a database the
snapshot file is used and the page stays public, as before.

Consequences: no images on /eignaleit from the database (never stored).
The area medians still come from the site's snapshot.

## D29 — Renovation history entered on the website, reviewed by administrators (2026-12-21, session 6)

Context: §11 asks for manual correction and verification and §12 for
renovation search filters, but the only automatic source (Vísir) gives no
descriptions, so `core.renovation_events` was empty. §5 suggests
user-provided listing descriptions as the alternative.

Decision (migration 0017):

- Signed-in users add claims on /eign/[fastnum] ("Skrá framkvæmdir"): paste
  a text (advertisement, inspection report, residents' meeting) and pick the
  claims the deterministic extractor finds, or enter one by hand. They are
  stored as `source_kind = 'user'`, unverified, with `submitted_by`, a source
  label and the ≤ 120-character evidence excerpt; the pasted text is never
  stored. The server re-extracts the text on save, so the browser's copy of
  the claims is never trusted. 200 claims per user per 24 hours.
- Unverified user claims are visible (marked) to signed-in users only and
  count nowhere: search filters, maintenance prefill, the building timeline
  and notifications read `analytics.renovation_evidence`, which leaves them
  and rejected claims out. The author can withdraw an unverified claim.
- Administrators review on /kerfisstjorn/framkvaemdir (verify, reject,
  conflicting, back to pending, with a note), add facts from permits or
  other records directly (verified, `source_kind` manual/permit/inspection/
  historical) and correct a claim by adding a new one with `supersedes`; the
  old one stays, rejected, with "Leiðrétt með færslu #n". Nothing is updated
  in place except the review columns.
- Conflicts (a "never done" statement dated after the year another claim
  gives, or completed claims 3–7 years apart) are listed on the review page
  and by the `renovation_conflict` data-quality check.
- Search (§12): one filter per group of components and window (any time, 5,
  10, 15, 20, 25 years), "helstu framkvæmdir að baki" (roof, windows and
  supply or sewer pipes within 25 years), "óþekkt framkvæmdasaga" and
  "aðeins staðfestar". A listing is a certain match only with a trusted
  completed claim in the window; it is excluded only by a statement that the
  work was never done with nothing completed after it; otherwise unknown.
  Painting and partial work never count; low-confidence extractions count
  only when verified. Building-level work applies to every unit of the
  building and to advertisements matched to its staðfang.
- "Newly discovered renovation" (§9) notifies property and staðfang watches
  (default on for them; existing ones updated by 0017) when an advertisement
  claim is found or another claim is verified; watermark `renovation_at`.
- The website role gets column-level INSERT on `core.renovation_events` and
  UPDATE only on the review columns; it cannot change or delete a claim.

Consequences: the renovation filters work today only for properties someone
has documented; advertisement text from a licensed source would fill them
automatically. Trust rests on administrator review, not on the submitter.

## D30 — Estimated maintenance need and floor in the advertisement search; JIT off (2026-12-21, session 6)

Context: §15 asks for maintenance-liability filters ("low estimated
maintenance costs", "significant upcoming maintenance") and floor. D17 rules
out assumed costs: the planner only uses prices the user enters.

Decision:

- "Áætluð viðhaldsþörf" on /auglysingar (`vidhald=litil|mikil`,
  lib/maintenance-filters.ts) counts major building parts — roof, windows,
  supply pipes, sewer, drainage, exterior, wiring, heating — whose age has
  reached the planner's typical service life (defaults or the overrides on
  /kerfisstjorn/vidhald). Age runs from the construction year or the latest
  trusted completed replacement in `analytics.renovation_evidence` (the same
  trust rule as the renovation filters). "Lítil": none within 10 years;
  "Mikil": three or more within 5 years. It is an estimate, like the
  estimated value filters: certain when the construction year is known,
  unknown otherwise. Undocumented work only makes the true need smaller; the
  form says so. No krónur are shown.
- The result list names the parts at or within five years of their life.
- Floor ("Hæð", `haed_fra`/`haed_til`) is the register floor from FEPILOG
  (00 = basement); advertisements without a matched unit are unknown.
- "Recently sold nearby" (`sala_husi`): another unit of the same staðfang
  has a sale in Kaupskrá within 365 days (the unit's own sale does not
  count). Same street was tried first and matched 70 % of advertisements
  locally, so it said nothing. Unknown without a matched staðfang.
- "Requires further investigation" (`athuga`): the advertised area differs
  from the register by 10 % or more, or the asking price is 25 % or more
  above or below the estimate; the result list says which. Only known values
  can disagree, so there is no "unknown" share.
- Elevator, garage, balcony, garden and parking stay out: no source gives
  them (Vísir has no descriptions or attributes).
- The connection pool turns PostgreSQL JIT off (`-c jit=off`;
  `DATABASE_JIT=on` restores it). The search's correlated subqueries have
  inflated cost estimates, so JIT compiled ~300 functions per query: a
  renovation filter took 6,3 s locally, 0,4 s without JIT. Nothing measured
  got slower.

## D31 — Advertisements in full: photos, description and page facts (2026-12-21, session 7)

Context: the owner asked for the housing advertisements to be shown on the
site so the family can use it: "it's just a private site for myself and
family members. No license needed as I won't be sharing it publicly."
Accounts are by invitation only (/innskraning), and every page with
advertisement data already needs sign-in (D18, D28). Until now only the
structured search fields were stored (D6, D27): no photos, no description,
no link to a page of our own.

Decision (migration 0018, owner's risk decision recorded in
`ops.data_sources.terms_note` for `listings_visir`):

- The search's cover photo URL is stored on `core.listings.image_url`
  (outside the payload hash, so it is not a change of facts).
- New job `listing_details` (every 3 h, runOrder 12, after listings_sync)
  reads each advertisement page `fasteignir.visir.is/property/<id>/`: new
  advertisements first (newest first), then pages whose price changed since
  they were read, then pages older than 30 days. One request at a time, 1,5 s
  apart, at most 1 200 pages or 40 minutes per run (`--param pages=…
minutes=…`), so the first backlog (~7 600) is read within about a day. A
  removed advertisement (redirect to /404.html) is recorded as gone; failures
  are retried after 3, 6, 12, 24, 48 h; HTTP 403/429 or 10 failures in a row
  end the run.
- Stored per advertisement in `core.listing_details`: the description as
  plain text, photo URLs (largest and a ~310 px version, in order), the
  advertiser's features (Bílskúr, Lyfta, Bílastæði, Sérinngangur,
  Þvottahús …), fastanúmer, construction year, bathrooms, fasteignamat,
  brunabótamat, áhvílandi, "Skráð" date and agency.
- Photos are hotlinked with `referrerPolicy="no-referrer"`; never
  downloaded, copied or proxied.
- The stated fastanúmer goes to `core.listings.source_fastnum` and re-runs
  matching (an exact `official_id` match when the unit is in the register);
  construction year and agency fill the listing's own columns. The register
  stays the source of construction year in analytics (listing_facts).
- The description runs through the renovation extractor (D29's
  `source_kind = 'listing'` claims): the §12 filters and "newly discovered
  renovation" notifications now work for advertised properties without
  anyone typing them in.
- The "Skráð" date is shown but not used as the start of time on market:
  it moves when an advertisement is renewed (an advertisement first seen in
  2013 showed "Skráð 4. júl. 2024", a stale one "18. des. 2026").
- Website: /auglysingar/[id] shows one advertisement (gallery with full
  screen, facts, features, description, price and status history, known
  works, other advertisements of the same property, link to the source and
  to /eign). /auglysingar has thumbnails, a "Myndir" card view
  (`synd=myndir`) and an "Eiginleikar" filter (`eiginleiki=…`; unknown until
  the page is read, so it follows the strict/possible rule). /eignaleit
  cards and map popups and the /eign advertisement history link to the
  page; saved-search notifications link to the advertisement.
- The description is shown as the advertiser wrote it, including the
  agent's contact details; it is never shown signed out.

Consequences: if the source changes its page layout, the parser returns
nothing and the run fails visibly (`óþekkt snið á síðu`); photos disappear
when the source removes them. Turning it off: disable the `listing_details`
job (or remove the Vísir switches, which also stops listings_sync); the
stored text and URLs stay until deleted. Not done: the source's own
"Verðsaga" tab (older price history), and photos are not shown to anyone
signed out.

## D32 — /til-solu reads the database when there is no Eignavakt store (2026-12-22)

Context: the owner reported that /til-solu (the Eignavakt map) showed no
advertisements on the server: "ég þarf ekki leyfi þar sem þetta er einka
verkefni" (a private project, not published or monetised). The page reads a
snapshot from the Eignavakt store (Upstash), which is not provisioned on the
server, so its feed answered `state: "none"` although `listings_sync` keeps
~7 600 Vísir advertisements in `core.listings` (D27).

Decision: with `DATABASE_URL` set and no Eignavakt store configured (as on
the server), /api/til-solu serves active and reserved `listings_visir`
advertisements in the postcode scope from the database
(lib/til-solu-db.ts), one per `property_key` as on /eignaleit (D28), in the
snapshot's `Listing` shape so the explorer, filters and cards are unchanged:
keys `visir:<id>`, staðfang point when the advertisement has none, price
history (12 newest), renovation claims from the advertisement page (D31),
construction year from the page when the search has none, cover photo, and
`adPage` so "Skoða auglýsingu" opens /auglysingar/[id]. The page, the feed
and /api/til-solu/saga need sign-in (D18, D28). Freshness comes from the
newest observation (stale after 6 h). Advertisements first seen within an
hour of the source's first sync are marked `baseline`: not "Ný" and no day
count, since they were on the market already. With a store (local
development, fixtures, a future Upstash) the store's snapshot is used as
before. Text on /eignavakt, /um-gognin and the empty-state card no longer
claims that only licensed sources are shown.

Consequences: Eignavakt email alerts still need a store and a mailer; until
then drawn areas stay in the browser. The response is ~6 MB of JSON
(~0,5 MB compressed) for ~6 700 properties, cached ten minutes.

## D33 — The property page as one overview; advertisement data only signed in (2026-12-22, session 8)

Context: §19 asks for a unified property page ("Yfirlit", Verðmat, Kaupsaga,
Verðsaga, Sambærilegar eignir, Viðhaldsskuld, Framkvæmdasaga, Saga hússins,
Nágrenni, Vöktun) whose overview shows the estimate, asking price, last
sale, assessment, maintenance, renovations, price development, imagery, a
map, sources, freshness and confidence. /eign/[fastnum] was a sales history
with database sections added below it. It also showed Vísir asking prices
and advertisement events to visitors who were not signed in, although every
other page with that data needs sign-in (D18, D28, D31, D32).

Decision:

- /eign/[fastnum] starts with "Yfirlit" (components/property-overview.tsx,
  lib/property-overview.ts): estimate with range, price per m², number of
  comparables, confidence and date; asking price and its gap; last
  registered sale and the change from the one before; the Hagstofa house
  price index since the last sale (labelled as the market, not the
  property); fasteignamat (planned value) and brunabótamat; type, size,
  rooms, construction year, HMS floor number, and bedrooms, bathrooms and
  features from the advertisement; estimated maintenance need; up to three
  documented works; a map with the staðfang, sales within 500 m in the last
  12 months and (signed in) advertisements nearby; a "Heimildir og
  áreiðanleiki" list with each source and when it was last checked.
- The estimate shown follows D26: the latest stored daily estimate if at
  most 35 days old (the job adds a row only on a 0,5 % move or every four
  weeks, so an older row is still current), otherwise the /verdmat method
  computed for the page on the file snapshot. The page, its Verðmatssaga,
  Mínar eignir and the comparison page then show the same number; /verdmat
  recomputes from the newest snapshot and may differ slightly. Estimates
  are shown to the nearest 100 000 kr.
- New sections: "Sambærilegar eignir" (the eight comparables that weigh most
  in the page's estimate, linking to their pages and to /verdmat for the
  full list and exclusions), "Viðhaldsþörf" (each major part's typical life
  counted from the construction year or the latest trusted full
  replacement, the D30 rule; no costs), "Nágrenni" (lib/app/nearby.ts) and
  "Vöktun" (follow and compare, moved from the top). Navigation order:
  Yfirlit, Eining, Kaupsaga, Verðsaga, Verðmat, Sambærilegar eignir,
  Viðhald, Framkvæmdir, Fasteignamat, Saga hússins, Nágrenni, Vöktun.
- Advertisement data on the page is for signed-in users only: the photo
  (hotlinked as in D31), asking price, days on market, reductions, features,
  bedrooms and bathrooms, the advertisement history, the asking-price gap
  under Verðmatssaga, advertisement events in "Saga hússins" and nearby
  advertisements. Signed out, the sections say what signing in shows.
  Renovation claims extracted from advertisements stay visible (facts
  without the text, as before).

Consequences: without a database the overview keeps the snapshot facts and
the estimate and leaves out the map, maintenance, nearby and advertisement
parts. The page makes three more small queries (~10–60 ms) and the
neighbourhood query (~100–260 ms locally).

## D34 — Balcony, garden, elevator, garage and parking read from the description (2026-12-22, session 8)

Context: §15 asks for filters on elevator, garage, balcony, garden and
parking. The advertisement page's own feature list (D31) is short and
inconsistent: locally Svalir was ticked on 14 of 798 read pages and Garður
on 6, while most descriptions of flats mention a balcony. A filter on the
page's list alone hid most matching advertisements.

Decision: lib/listing-features.ts reads the description with deterministic
word rules, no model: each sentence's words are matched against the
features' word forms (svalir/suðursvalir/svölum, garður/garði/inngarður,
lyfta/lyftuhús, bílskúr, bílskýli/sérbílastæði or "stæði í bílageymslu" /
"merkt bílastæði"). Negations next to the word ("engar svalir", "Lyfta:
nei", "lyfta er ekki"), possibilities ("möguleiki á svölum",
bílskúrsréttur), names and places (Svala, Ásgarði, Garðabæ), access
balconies (svalagangur), detached ("sérstæður") and plural or street parking
("44 bílskúrum fyrir 86 íbúðir", "næg bílastæði") do not count. Only the
labels are stored (migration 0019, `described_features`, with
`described_version`); the listing_details job re-reads stored descriptions
when the rules' version rises, without fetching pages. The search filter
("Eiginleikar", new "Svalir") matches a feature from either list; the
advertisement page marks the description's ones "úr lýsingu"; /um-gognin
explains the rule.

Consequences: locally the description adds Svalir to 478 of 798
advertisements, Garður to ~200, Bílskúr to ~130 and own parking to ~360.
Project descriptions of new buildings ("bílskúr fylgir tveimur íbúðum")
can still mark a flat that has none; the label says where it came from.

## D35 — Gradient boosting beats the comparable-sales baseline; adoption proposed (2026-12-22, session 8)

Context: §8.3 asks to investigate hedonic regression, random forests,
gradient boosting and ensembles, and to adopt one only on a measurable
improvement. The ridge hedonic model was rejected earlier (MdAPE ~12 % vs
~6 %).

Finding: plain histogram gradient-boosted trees (scripts/evaluate-gbm.ts,
docs/VALUATION_MODEL.md) on the same 8-quarter rolling-origin test, with no
future data and tree count chosen on a time-based validation split, value
sales with MdAPE 5,09 % against 5,83 % for the live comparables model,
78,5 % within 10 % against 72,1 %, MAE 6,37 against 7,55 m.kr., better in
every quarter, both property types and 18 of 21 postcodes. Their 10–90 %
residual band covers 79,7 % of sales. An ensemble (geometric mean) is close
(5,17 %) with the best band coverage (83,7 %).

Decision: not switched on in this session. The estimate on /eign, /verdmat,
Mínar eignir and in notifications stays the transparent comparables model.
Proposed next step, for the owner to confirm: train the ensemble in the
worker (monthly, after Kaupskrá; model as JSON in the database), use it as
the headline estimate in `valuations_refresh` (model `ensemble-v1`) and
/verdmat, keep the comparables as the visible evidence, and explain on
/um-gognin which inputs the trees use. A model-change notification baseline
(D25) must not fire on the switch itself.

## D36 — The estimate is the ensemble of comparables and boosted trees (2026-12-22, session 9)

Context: D35 found boosted trees better than the comparables model and
proposed the ensemble; the owner approved it ("1) yes") on 2026-12-22.

Decision: the headline estimate everywhere is the geometric mean of the
comparable-sales estimate and the newest trained tree model, for centre and
band (lib/valuation/blend.ts), when the comparables are available, the
Hagstofa index is loaded and the model knows the postcode; otherwise the
comparables alone. The worker trains the model weekly (job
`valuation_model_train`, daily check, admin can force) and stores it as JSON
in `analytics.valuation_models` (0020); the site reads the newest row
(cached an hour). Stored valuations get model `ensemble-v1`. The comparables
stay on screen as the evidence; /verdmat shows both parts, the ensemble's
backtest beside the comparables', and /um-gognin explains the trees' inputs.
The backtest script now runs the production code (5,21 % vs 5,83 % MdAPE).

Consequences: the estimate needs the database (index and model), as the
time adjustment already did; a file-only deployment shows the comparables.
Verðmatssaga starts a new series at the switch (one model per chart; the
table labels each row's method). No valuation-change notifications fire on
the switch (same-model comparison, D25). Training costs about 15 s of CPU a
week on the server; the model is about 0,6 MB in the database.

## D37 — Random forest replaces the boosted trees in the ensemble (2026-12-22, session 9)

Context: §8.3 names random forest, CatBoost and LightGBM. The owner asked
for them ("implement the nr 3 (machine learning)") on 2026-12-22.

Method: scripts/evaluate-ml.ts exports, for the 8 backtest quarters, the
exact training rows of the site's trees (lib/valuation/gbm.ts
trainingFrame: 60-month window, deflated log kr./m², seven features, the
last 6 months held out); scripts/ml/compare_models.py (Python 3.13,
scikit-learn 1.10, LightGBM 4.7, CatBoost 1.2.10; .venv-ml, not used by the
site) trains each learner with settings fixed beforehand, boosting rounds
chosen on the held-out months, band from their residuals, then refit; the
report pairs them with the comparables and the site's trees
(data/evaluation/ml-models.json, 11 304 paired sales):

| Learner (alone)             | MdAPE  | Within 10 % | Band   |
| --------------------------- | ------ | ----------- | ------ |
| Comparables                 | 5,83 % | 72,1 %      | 81,4 % |
| Site boosted trees (D36)    | 5,07 % | 78,5 %      | 79,9 % |
| LightGBM                    | 4,94 % | 79,1 %      | 79,9 % |
| CatBoost                    | 4,97 % | 79,2 %      | 79,6 % |
| CatBoost, postcode as class | 5,01 % | 79,0 %      | 79,6 % |
| Random forest (sklearn)     | 4,79 % | 80,2 %      | 80,2 % |

The forest won every quarter, and its held-out error was the lowest in 7 of
8 windows (so the choice does not rest on the test quarters). Its deep trees
(≥ 5 sales per leaf) can pick out a building or street from the
coordinates; tuning the site's boosted trees on the held-out months (leaf
size 5–40, depth 5–6; `evaluate-ml.ts tune`, data/evaluation/
gbm-tuning.json) reached only 4,98 %, because depth-limited trees cannot.

Decision: lib/valuation/forest.ts, a random forest in plain TypeScript
(100 trees on bootstrap samples, exact splits, half the features tried per
split, ≥ 5 sales per leaf; float32 features and thresholds, trees stored as
base64), replaces the boosted trees in the ensemble. Same training data,
band rule, weekly job, table and blend; model name `forest-v1`, stored
valuations `ensemble-v2`. Backtest with the production code
(scripts/evaluate-ensemble.ts, formerly evaluate-gbm.ts; data/evaluation/
ensemble.json): forest alone 4,80 %; ensemble 4,96 % against 5,21 % for the
D36 ensemble, within 10 % 78,1 % (77,0 %), band 83,9 % (83,6 %), better in
all 8 quarters and 15 of 21 postcodes; MAE 6,46 m.kr. (6,61).

Consequences: the model is about 14 MB of JSON (6,5 MB stored) instead of
0,6 MB; training about 10 s locally. Houses do worse in the new ensemble
(6,93 % against 6,59 %) while flats do better (4,74 % against 5,02 %).
Verðmatssaga starts a new series at the switch; no notifications fire on it
(different model label, D25). The 50/50 weighting of D36 is kept: the
forest alone (4,80 %) beats the ensemble on the median error, the ensemble
holds the price in its band more often and keeps real sales as the
evidence; changing the weight is the owner's call.

## D38 — The combination stays; all three estimates shown and compared weekly (2026-12-23, session 9)

Context: after D37 the forest alone had the lowest median error (4,80 %
against 4,96 % for the 50/50 combination), while the combination's band
held the sale price more often (83,9 % against 80,1 %). Asked which to use,
the owner answered: "yeah lets do 50/50, but also show the other ones.
eventually if forest gets better then we'll stick to that one".

Decision:

- The 50/50 combination (`ensemble-v2`) stays the estimate the site uses.
- Both parts are shown beside it. /verdmat: a table of the three estimates
  (combined, comparable sales, verðlíkan (slembiskógur)) with each one's
  value, range and backtest error and band coverage (the API's
  `backtest.methods`, from data/evaluation/ensemble.json). /eign: the parts
  under the headline estimate and two columns ("Úr sölum", "Úr verðlíkani")
  in Verðmatssaga. `valuations_refresh` now also stores the parts' bands
  (`inputs.comparables_low/high`, `trees_low/high`).
- The comparison continues: the weekly job `valuation_backtest`
  (lib/valuation/backtest.ts, backtest-job.ts, migration 0021) reruns the
  rolling-origin backtest of the three methods on the database's Kaupskrá
  for the last two complete quarters (recomputed while late registrations
  arrive; `--param quarters=8` fills in earlier ones) and stores one row per
  quarter and method in `analytics.valuation_backtests`. /kerfisstjorn/verdmat
  shows it per quarter (median error, band coverage, band width; by type
  under "Eftir tegund"), counts the last four quarters in which the forest
  alone beat the combination, and has a button to run it. The follow-up of
  stored valuations now also scores each stored part against later sales.
- `accuracy()` reports the median band width ((high − low) / central), so a
  band that holds the price more often only because it is wider shows as
  such. Locally over 8 quarters: forest band about 20 % of the estimate,
  combination about 22,5 %, comparables about 25 %.

Switching: no automatic rule. The forest alone already wins most quarters
on the median error (7 of 8 locally); its band is narrower and holds the
price about 80 % of the time, as a 10th–90th percentile band should. When
the owner decides to switch, `blendEstimate` returns the forest's value and
band (comparables kept as the evidence) under a new model label, so
Verðmatssaga starts a new series and no notifications fire (D25).

## D39 — Notification preferences and unsubscribe links (2026-12-23, session 10)

Context: MASTER_PROMPT §9 lists "website notifications only" among the
frequencies and §25 asks for email preferences and unsubscribe handling.
Until now every watch sent email (instant, daily or weekly), the events of a
watch could not be changed after it was made, and an email carried no way
out except signing in.

Decision (migration 0022, lib/app/notification-prefs.ts):

- A fourth frequency `web` ("Aðeins á vefnum"): notifications are generated
  and shown on Mínar eignir as before, but never queued for email. The
  instant option is now offered in the forms too ("Strax í tölvupósti").
- Each watch's frequency and events can be changed on Mínar eignir
  (`updateWatch`, filtered by the session user). The events offered depend
  on the watch type (`eventsFor`); at least one must stay chosen.
- Account switch `app.users.email_notifications` (with `_changed_at` and
  `_changed_by` = `account` | `link`). Off: no instant mail and no digests
  are queued, and `deliverOutbox` suppresses anything already queued
  (`Notandi afþakkaði tölvupóst`). Turning it back on moves the digest
  cursor to now, so the first digest does not sweep up the silent period.
- Every notification email ends with a settings link and an unsubscribe link
  `/tilkynningar/afskra/<token>` (with `?vakt=<id>` for an instant mail of a
  watch), and carries `List-Unsubscribe` / `List-Unsubscribe-Post` (RFC 8058)
  pointing at `POST /api/tilkynningar/afskra?t=<token>` for one-click mail
  clients. The page works without signing in but changes nothing on GET
  (link scanners open links): the user presses "Hætta tölvupósti um þessa
  vöktun" (that watch → `web`) or "Hætta öllum tölvupósti frá Fasteign".
- The token is `app.users.unsubscribe_token`, 64 hex characters from two
  random UUIDs, unique, stored as is. It can only turn email off, never on,
  and reveals only a masked address, so hashing it (as sessions are) would
  add little; rotating it is not offered. Disabled users' tokens do nothing.

## D40 — A user's own valuation inputs are saved and private (2026-12-23, session 10)

Context: §8.4 asks that users can save their own assumptions and exclude
comparables; /verdmat (D22) did both only for the page view. Personal
corrections of register facts (0015) changed only the /verdmat link, not the
estimate shown on Mínar eignir.

Decision (migration 0023, lib/valuation-inputs.ts,
lib/app/personal-valuation.ts):

- `app.user_properties.valuation_inputs` jsonb: `exclude` (comparable keys
  as /verdmat uses them, at most 50) and `assumptions` (whole krónur per
  condition item, ±1 000 m.kr.), validated on save and capped at 4 KB by a
  CHECK. Saved from the Mínar eignir property page ("Þínar forsendur í
  verðmati"), one part at a time.
- The page computes the user's own estimate per request (the same
  `estimateForUnit` as /eign, with corrections applied to the unit and the
  exclusions left out) and shows it as "Þitt mat" beside the shared
  estimate, which stays the headline; the nominal change uses the own
  estimate when there is one. The assumptions are shown as a separate
  scenario line on top, as on /verdmat. The list shows "þitt mat" under the
  estimate.
- The link to /verdmat carries the corrections, exclusions
  (`exclude=`) and assumptions (`forsendur=kitchen:2.5,…`), so the full page
  opens with them applied.
- Nothing of this enters `analytics.property_valuations`, Verðmatssaga or
  notifications: those stay the shared estimate (one per unit, D20, D25).
  A per-user valuation history would need its own table; not done.

## D41 — Operational statistics and database growth (2026-12-23, session 10)

Context: §20 lists daily "generate operational statistics" and monthly
"review database growth". The admin overview showed only the current
database size.

Decision (migration 0024, lib/etl/ops-stats.ts): a daily job
`ops_statistics` (run order 95, after the quality checks) stores each
table's total size (with indexes and TOAST) and PostgreSQL's row estimate in
the six project schemas, plus the database total, in `ops.database_stats`,
one row per table and day (rerunning the same day replaces it). Daily rows
are kept 120 days, older ones only for the first of the month, so a year
costs about 60 × 120 + 60 × 12 rows. /kerfisstjorn "Vöxtur gagnagrunns"
compares the latest day with the newest day at least 30 days earlier, per
table (15 largest) and in total, and gives the first measurement. Row
counts are estimates (`reltuples`), not `count(*)`, to keep the job cheap
on the large raw tables.

## D42 — Fasteignamat and floor as valuation inputs; the forest carries 90 % (2026-12-24, session 11)

Context: the owner asked to rate the recent work and improve what could be
improved, "Accurate House valuations is my top priority", and to keep going
until valuation accuracy rated 9 out of 10. Kaupskrá carries every sale's
FASTEIGNAMAT (the official HMS assessment in effect at registration; checked:
contracts of late December registered in January carry the new year's
value), and the register keeps each unit's current one
(`core.property_assessments`). HMS's own model sees what Kaupskrá does not:
the position in the building, quality, garage and storage. Within a month,
log(price / fasteignamat) varies by about 5,5 % (median absolute deviation)
in the capital area, less than the comparables' error.

Method (scratch experiments, then scripts/evaluate-ensemble.ts with the
production code; the same 8 rolling-origin quarters and 11 304 paired sales
as D37):

| Estimate                              | MdAPE  | Within 10 % | Band   |
| ------------------------------------- | ------ | ----------- | ------ |
| Comparables (D9)                      | 5,83 % | 72,1 %      | 81,4 % |
| Comparables moved by fasteignamat     | 5,23 % | 77,5 %      | 78,6 % |
| Forest without fasteignamat (D37)     | 4,80 % | 80,4 %      | 79,9 % |
| Forest with fasteignamat and floor    | 4,40 % | 83,2 %      | 79,8 % |
| 50/50, without fasteignamat (D37–D41) | 4,96 % | 78,1 %      | 83,8 % |
| In use: 90 % forest, 10 % comparables | 4,43 % | 83,3 %      | 80,8 % |

Better than the 50/50 combination in all 8 quarters; houses 6,93 % → 5,76 %,
flats 4,74 % → 4,25 %. Tried and dropped: own previous sale and building
residual features (no net gain), other forest settings (leaf 3 or 8,
200 trees, a third of the features, a time feature: none better than the
D37 settings). Comparables' share: 0 % 4,40 %, 10 % 4,43 %, 25 % 4,50 %,
35 % 4,59 %, 50 % 4,69 %.

Decision (lib/valuation/assessment.ts, forest.ts, blend.ts, estimate.ts):

- Assessment years are on different price levels, so a value is used
  through its level: x = log(fasteignamat / m²) − L[type][year], L the median
  of log(fasteignamat / m²) − y over the training sales of that year (y the
  index-deflated log kr./m²; at least 150 sales, else the nearest year moved
  by the index between the years' reference months, February of the year
  before). The register's current value takes the year that recent sales
  sharing it carry (`registerAssessmentYear`); a value typed on /verdmat the
  same; just after 31 December, before the new year has a level, the value
  the register replaced in the last 60 days is used.
- `forest-v2`: the D37 forest plus a second forest for units whose
  assessment can be placed. Target y − x, features the seven of D37, x and
  the floor (FEPILOG digits 3–4; an advertisement's flat number "0402"; 10 %
  of training rows have it hidden so a missing floor is learned). Both
  trained together weekly, about 30 MB of JSON.
- Comparables: each comparable's kr./m² × exp(0,75 · (x_subject −
  x_comparable)) when both are placed (factor shown per comparable).
- Bands per property type (houses' errors are wider): before, one band held
  82,9 % of flats' prices and 70,3 % of houses'; now 80,8 % and 80,6 %, with
  flats' bands narrower (median width 18,1 % of the estimate).
- `ensemble-v3`: weighted geometric mean, comparables 10 %
  (`COMPARABLES_WEIGHT`), for centre, band and leave-one-out. This departs
  from the owner's 50/50 choice of D38, under that decision's own condition
  ("eventually if forest gets better then we'll stick to that one") and the
  new priority on accuracy: the forest has been better in every quarter. A
  10 % share keeps the comparables shown as the evidence and lets a user's
  exclusions move the estimate, at a cost of 0,03 points. Reverting is one
  constant.
- Without a known fasteignamat (an address /verdmat cannot find in the
  register and no value typed), the plain forest and unadjusted comparables
  are used with the same weight, and /verdmat shows that path's backtest
  numbers (`ensemble_plain`: 4,76 % MdAPE, 80,6 % within 10 %, band 81,5 %;
  still better than the 50/50 combination).
- /verdmat gains an optional "Fasteignamat" field (read from the register
  and disabled when a property is chosen) and says which value was used.
  Stored valuations record `assessment`, `assessment_year`, `floor`,
  `assessed` and `weight`. Verðmatssaga starts a new series (`ensemble-v3`);
  no notifications fire on the switch (D25).

## D43 — Advertisements valued from their own facts (2026-12-24, session 11)

Context: the register is built from Kaupskrá, so units not sold since 2006
and every new building are missing from it. Locally only about 10 % of
active advertisements had a matched unit and so an estimate; pages state
the fastanúmer for nearly all, but only 303 of 798 were in the register.

Decision (migration 0025, lib/valuation/listing-valuations.ts):

- `valuations_refresh` values, after the units, every followed
  advertisement in the scope that has no matched unit, or whose unit's latest
  estimate is not available (size only from a bundle contract, rooms or
  year missing), with the same estimate (`valueUnit`): postcode, type
  (terraced → Sérbýli), size and rooms from search; construction year from
  search or the page; the page's fasteignamat (else the register's for a
  matched unit) with the register's assessment year; the floor from the flat
  number; the matched staðfang's point, else the advertisement's own if
  exact. One current row per advertisement in
  `analytics.listing_valuations`; rows of advertisements no longer followed
  are deleted.
- New buildings: an unsold new flat's fasteignamat is often a building
  stage's (asking price 1,34 × it for 2025 flats, 1,59 × for 2026, against
  1,13 × for registered ones), so it is not used for buildings of the last
  five years. A read page without a construction year whose fastanúmer is
  of the newest series (from the 10th percentile of numbers of registered
  units built in the last three years; 458 of 465 such pages with a year
  gave 2022 or later) is valued as built this year, and the page says so.
  The staðfang's register year is not used: a new building on an old site
  (Heklureitur, Laugavegur 168) took 1943 and was valued at 0,7 of its
  asking price.
- Search (`SEARCH_FROM`), /auglysingar and the advertisement page show it
  where the unit has none, marked "út frá auglýsingu" / "metið út frá
  auglýsingunni"; filters on the estimate and the ask-vs-estimate column
  include it. No history and no notifications from these rows.
- Locally, of residential advertisements whose page has been read, 94 %
  (716 of 765) now have an estimate, against 33 % before. The median asking
  price was 1,025 × the unit-based estimate, 1,02 × the advertisement-based
  one with a fasteignamat, 1,07 × without one (mostly new buildings, which
  ask a premium) and 1,05 × for those valued as built this year.

## D44 — Reykjavík homes never sold since 2006, from the city's register (2026-12-25, session 12)

Context: the unit register is built from Kaupskrá, so a home not sold since
2006 is unknown to the site: no /eign page, no lookup on /verdmat, no
estimate for its advertisement except from the page's own facts (D43).
Locally Reykjavík had 40 329 residential units from Kaupskrá against about
58 700 in the city's register. HMS's own unit register is paid (DATA_SOURCES
§1.2). Reykjavík publishes its part of the national property register as
open data in LUKR (DATA_SOURCES §1.3), free with a notice to the city.

Decision (migration 0026, lib/etl/sources/lukr-units.ts,
lukr-units-parse.ts, lib/register-homes.ts):

- Weekly job `lukr_units_import` (runOrder 15, after Staðfangaskrá) reads
  the ArcGIS layer OpinGognTolfraedi/Mannvirkjaupplysingar_herbergi
  (91 416 spaces, 65 267 fastanúmer; returnCountOnly, then pages of 2 000
  by OBJECTID that must add up to the count), archives it, keeps every
  space versioned in `raw.lukr_units` and one unit per fastanúmer in
  `core.register_units`. Same safeguards as the other loads: sha256 dedupe,
  a refusal when the layer has under 90 % of the current rows, rejected rows
  with reasons, two reconciliation checks, dry run.
- Checked against Kaupskrá for the 42 655 units both have: area is the sum
  of a fasteign's spaces (89 %), fasteignamat is house + land value (99,7 %,
  the 2026 values), FEPILOG is matshluti + floor + unit (99,2 %), the year
  agrees (99,6 %), GERD 1–2/3 gives the type (98,6 %). LUKR counts more
  rooms: Kaupskrá's count is one less up to four rooms in a flat (five in a
  house) and two less above (86 % of flats and 63 % of houses agree; 84 %
  and 34 % for one less throughout).
- Staðfang: exact landnr + street + number (57 101), else the Kaupskrá
  staðfang of other units in the same building (6 865), the only staðfang on
  the street (350) or parcel (57), else the nearest staðfang of the same
  street within about 130 m (858); 36 none.
- A residential unit with one or two home spaces that Kaupskrá does not
  have is added to `core.property_units` with `attributes_source =
'register'` (18 799 locally: 14 650 flats, 4 149 houses). A fastanúmer with
  more home spaces is a block let as one fasteign (178, e.g. a student
  building of 323 spaces) and is not a home. Kaupskrá facts always win:
  Kaupskrá's load marks a unit `kaupskra` again when it sells. A register
  home that leaves the layer is removed unless an advertisement, a user's
  property, watch, comparison or plan, a valuation or a renovation refers to
  it.
- Valuation: the register's fasteignamat is used when its year is the
  current assessment year (or the previous one), told by comparing the
  register with Kaupskrá's current values (99,7 % equal locally); never for
  buildings of the last five years (D43). A register home without a year
  whose fastanúmer is of the newest series is valued as built this year
  (D43's rule; 93 % of such homes with a year were built 2022 or later) and
  the inputs say so. The new-series threshold reads Kaupskrá units only.
- Site: with a database the property index (`getProperties`) adds the
  register homes, re-read hourly; without one, or if the read fails, the
  snapshot's units alone. The lookup marks them ("ekki seld frá 2006");
  /verdmat says the facts are the city register's; /eign shows them with "Engin
  skráð sala", the register's fasteignamat and brunabótamat with their
  source, the estimate and every other section. Point and floor come from
  the record when no sale carries them.
- Check on 2 074 Reykjavík sales from March 2026 whose unit both registers
  have (data/evaluation/ml, not committed): estimates from the register's
  facts have a median error of 3,04 % against 2,94 % from Kaupskrá's (the
  forest may have seen these sales, so only the difference counts). LUKR's own point
  was worse than the staðfang's (3,21 %), so the staðfang's point is used.
- Locally, active advertisements matched to a unit with an estimate rose
  from 318 to 794 in Reykjavík; of the 481 matched to register homes, the
  unit-based estimate and the advertisement-based one (D43) differ by a
  median 3,2 % where both exist.
- The licence asks for a notice to lukr@reykjavik.is; the draft
  (docs/LUKR_NOTIFICATION.md) now lists this layer. The owner sends it.
