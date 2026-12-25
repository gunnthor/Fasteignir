# Next session

Read MASTER_PROMPT.md, then docs/PROGRESS.md (authoritative status) and
docs/DECISIONS.md (D1–D44). Sessions 1–3 are committed and pushed (177a074,
af90a2a, 98d6a30). Session 4 (00404b8) was pushed and deployed with the owner's approval on
2026-12-21 07:45 UTC. Session 3 was deployed with approval on 2026-12-21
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
owner accepted the admin invitation. Site updates: `deploy/push.sh
root@2.29.204.202` (sends new files too); worker updates:
`deploy/worker/push-worker.sh root@2.29.204.202`. The site's build runs
without `DATABASE_URL`: database pages must render per request (D13).
The jobs load only postcodes 101–229 and 270–271 (D14, migration 0008):
on the server since 2026-12-20 17:25 UTC (worker pushed, 0008 applied,
Staðfangaskrá reloaded: 49 702 rows in scope, 90 438 ended out_of_scope,
reconciliation passed). Kaupskrá narrows at the first daily run (04:41 UTC
2026-12-21): check it.

## Session 12 (2026-12-25) — Reykjavík homes never sold since 2006, from the city register (D44)

**Deployed** 2026-12-25 11:10–11:14 UTC with the owner's approval (46df71d;
numbers in PROGRESS.md). A follow-up commit after it fixes one source line
on /eign for register homes ("Fasteignamat og brunabótamat" named HMS);
it is not deployed yet. The order that was used: push the commit; `deploy/worker/push-worker.sh
root@2.29.204.202`; the installer applies 0026; `sync-jobs` (15 jobs); `run
lukr_units_import` (46 requests to lukrgatt.reykjavik.is at 1,5 s, ≈ 13 s
to load locally; check the summary: `homes.candidates` ≈ 18 800,
reconciliation passed); `run listings_rematch`; `run valuations_refresh`;
then `deploy/push.sh root@2.29.204.202`. The site works before the
migration (the index falls back to the snapshot; `propertyRecord` tolerates
the missing table), but deploy the worker first. Smoke: `/api/properties?id=2000333`
gives `source: "register"`, `/eign/2000333` shows "Engin skráð sala" with
fasteignamat and an estimate, `/api/estimate` for it has
`assessmentUsed.source = "register"`. **The owner must send the LUKR notice**
(docs/LUKR_NOTIFICATION.md, now listing this layer) to lukr@reykjavik.is.

- Loader: lib/etl/sources/lukr-units.ts (download, versioned raw, register,
  staðfang, assessment year, homes, reconciliation), lukr-units-parse.ts
  (pure; `kaupskraRooms`, `aggregateUnits`). Migration 0026 (applied only
  locally so far): `raw.lukr_units`, `core.register_units`,
  `core.property_units.attributes_source`.
- Valuation: assessment-db.ts reads the register's fasteignamat for
  register homes; jobs.ts `unitRows` falls back to register size, rooms,
  year and point, and values a new-series home without a year as built this
  year (`built_assumed` in inputs; lib/listing-ad.ts reads it for both
  bases).
- Site: lib/register-homes.ts + `getProperties()` (hourly merge with a
  database), `unitFacts` (point and floor from the record), /eign for a
  home without sales (`registerHistory`, status `none`), register
  fasteignamat on the record (`assessmentSource`), lookup and /verdmat
  labels, /um-gognin credit.
- Evidence: 2 074 Reykjavík sales since March 2026 valued with each
  register's facts: median error 3,04 % (register) vs 2,94 % (Kaupskrá);
  script data/evaluation/ml/check-register-facts.mts (ignored folder).
- Tests: npm test 347 (new tests/lukr-units.test.ts), test:db 96 (new
  tests/db/register-units.test.ts), browser: new session12.spec.ts (3);
  phase2's unit test now allows the 8th unit the register adds at
  Langahlíð 19.
- Ideas not done: an open per-unit register for the other municipalities
  (DATA_SOURCES lists none; not searched this session); LUKR's
  `Byggingar_upplysingar` could give building facts (lift, floors); floor
  from the description text; comparables' β per type.

## Session 11 (2026-12-24) — fasteignamat in the estimate, advertisements valued from their facts (D42, D43)

Committed (8250f6a), pushed and deployed with the owner's approval
2026-12-24 ~15:55 UTC in the order below. On the server: 5 721 of 6 022
active residential advertisements have an estimate (3 707 from their own
facts); the 8-quarter backtest there gives the combination 4,12–4,83 % per
quarter. Smoke: pages 200, /api/estimate uses the register's fasteignamat
for a known unit (`assessed: true`, weight 0,1), a typed one otherwise, and
rejects a nonsensical one (400). Order used: commit; `deploy/worker/push-worker.sh
root@2.29.204.202`; installer applies 0025; `sync-jobs`; `run
valuation_model_train --param force=true` (trains `forest-v2`, two forests,
≈ 20 s locally, fits the 1 024 MB heap); `run valuations_refresh` (units as
`ensemble-v3`, then advertisements); `run valuation_backtest --param
quarters=8` (the stored comparison then uses the new methods); then
`deploy/push.sh root@2.29.204.202`. Until the model is retrained the site
keeps working: a `forest-v1` row is never read, so estimates fall back to
the comparables alone until `forest-v2` exists — train before pushing the
site.

- D42: lib/valuation/assessment.ts (levels, placement, floor, adjustment),
  assessment-db.ts (register year, current and previous values),
  estimate.ts (`valueUnit`, the one path every page and job uses),
  forest.ts (`forest-v2`, per-type bands), blend.ts (`ensemble-v3`,
  `COMPARABLES_WEIGHT` 0,1). The owner chose 50/50 in D38 with "if forest
  gets better then we'll stick to that one"; 0,1 follows that and the new
  priority. Reverting is the constant.
- D43: migration 0025, lib/valuation/listing-valuations.ts, run inside
  `valuations_refresh` after the units; `SEARCH_FROM`, lib/listing-ad.ts and
  the two /auglysingar pages show it with "út frá auglýsingu".
- Evidence: data/evaluation/ensemble.json (rerun with the production code;
  `ensemble_plain` = without a fasteignamat), admin page tables updated.
- Ideas not done: floor from the description text ("3. hæð"); a register of
  new units from HMS (would match new buildings instead of valuing them from
  the advertisement); comparables' β per type.

## Session 10 (2026-12-23) — notification preferences, own valuation inputs, database growth (D39–D41)

Committed (c92a8ab), pushed and deployed with the owner's approval ("yes
that order") 2026-12-23 ~12:01 UTC in the order below: 0022–0024 applied,
`sync-jobs` registered 14 jobs, `ops_statistics` ran once (56 tables,
1,20 GB), site on .next-b. Smoke: pages 200, Mínar eignir and admin 307 to
sign-in, an unknown unsubscribe token shows "Hlekkurinn er ógildur" (noindex,
no-referrer), the one-click POST answers 404 to it, GET redirects to the
page. `fasteign_web` can read `ops.database_stats`; the one user has a
token; `notifications.email_enabled` is false on the server.

- D39 (0022, lib/app/notification-prefs.ts): frequency `web` ("Aðeins á
  vefnum"); per-watch frequency and events on Mínar eignir (#voktun); an
  account email switch; every notification email ends with a settings link and
  `/tilkynningar/afskra/<token>[?vakt=id]` and carries List-Unsubscribe
  (one-click POST `/api/tilkynningar/afskra?t=`). The unsubscribe page acts
  only on a button press. Opted-out users get nothing queued, and queued
  mail is suppressed at delivery. Admin Tilkynningar counts opted-out users.
- D40 (0023, lib/valuation-inputs.ts, lib/app/personal-valuation.ts):
  "Þínar forsendur í verðmati" on /minar-eignir/[id] saves condition
  assumptions and comparable exclusions; "Þitt mat" (corrections +
  exclusions, computed per request) beside the shared estimate and in the
  list; the /verdmat link carries `exclude` and `forsendur`, which
  components/estimator.tsx now reads. Shared history unchanged.
- D41 (0024, lib/etl/ops-stats.ts): daily job `ops_statistics` →
  `ops.database_stats`; /kerfisstjorn "Vöxtur gagnagrunns".
- React 19 resets a form after a form action, even with controlled fields.
  Forms that must keep their state after a refused save
  (WatchSettingsForm, AssumptionsForm, ExclusionsForm) submit through
  `onSubmit` + `startTransition(() => action(formData))` instead.
- **Deploy order used:** worker (`push-worker.sh`;
  `install-worker.sh` applies 0022–0024), `sync-jobs` (registers
  `ops_statistics`; 14 jobs), `run ops_statistics` once (so the admin
  section has a first day), then `deploy/push.sh root@2.29.204.202`.
  0022 fills an unsubscribe token for every existing user. Email stays off
  on the server (no `NOTIFY_EMAIL_LIVE`), so no mail goes out.
- Tests: npm test 329, test:db 92, browser 83 pass + 6 skipped.

## Session 9, third part (2026-12-23) — all three estimates side by side (D38)

The owner: "yeah lets do 50/50, but also show the other ones. eventually if
forest gets better then we'll stick to that one". Pushed and deployed with
approval ("Yes") 2026-12-23 ~01:31 UTC in the order below: 0021 applied,
13 jobs registered, the 8-quarter run took 2 min 41 s on the server (forest
alone better than the combination in 7 of 8 quarters, the combination
better than the comparables in all 8; median band width forest ≈ 0,20,
combination ≈ 0,225), site on .next-b. Smoke: pages 200, admin 307, the
API returns `backtest.methods`, /eign shows the parts and the new
Verðmatssaga columns.

- Shown: /verdmat table of the three methods (components/estimator.tsx
  `Methods`, the API's `backtest.methods` from ensemble.json); /eign
  `overview-methods` under the estimate and "Úr sölum" / "Úr verðlíkani" in
  Verðmatssaga (PropertyRecord valuations `parts`, from `inputs`);
  `valuations_refresh` stores `comparables_low/high`, `trees_low/high`.
- Compared: lib/valuation/backtest.ts (pure), backtest-job.ts (job
  `valuation_backtest`, weekly, Sunday 05:20; `--param quarters=N`, max 12),
  migration 0021. Admin /kerfisstjorn/verdmat "Samanburður aðferða": per
  quarter, per type, tally of the last 4, run button; "Hlutar samsetta
  matsins" in Eftirfylgni.
- **Deploy order used:** worker (`push-worker.sh`,
  `install-worker.sh` applies 0021), `sync-jobs` (registers
  `valuation_backtest`), `run valuation_backtest --param quarters=8` (about
  2 min locally, maybe 4 on the server; until it runs the admin section says
  so), then `deploy/push.sh root@2.29.204.202`. No retraining or
  revaluation needed: the parts' bands are stored as rows change.
- Switching to the forest alone is the owner's call (D38): the admin tally
  shows how often it wins; the change is in `blendEstimate` plus a new model
  label.

## Session 9, second part (2026-12-22 night) — random forest in the ensemble (D37)

The owner said "yes push deploy and implement the nr 3 (machine learning)":
adc6337 was pushed and deployed (below), then §8.3's other learners were
compared and the winner adopted (6edcf08). The owner then said "yes push
and deploy and forest training and estimate recalc. then webiste": pushed
and deployed 2026-12-23 ~00:47 UTC in the order below. Server results:
`forest-v1` model_id 2 trained in 16 s (27 927 sales, 2 378 validation,
MdAPE 4,902 %, 6,4 MB stored); `valuations_refresh` 12 s, 2 619 units,
1 924 blended (`ensemble-v2`), 693 unchanged; site on .next-a. Smoke: / ,
/verdmat, /markadur, /eign/2000711, /um-gognin 200, /kerfisstjorn/verdmat
307; /api/estimate (2000711, 101, 80 m², 3 rooms, 1930) blended with
`ensemble-v2`: comparables 70,72 m, forest 72,45 m, central 71,58 m.

- Comparison: `node --env-file-if-exists=.env.local --import tsx
scripts/evaluate-ml.ts export` (rows to data/evaluation/ml/, git-ignored),
  `.venv-ml/Scripts/python -I scripts/ml/compare_models.py` (~40 min,
  CatBoost with the postcode category is the slow one), then `… report` →
  data/evaluation/ml-models.json; `… tune` → data/evaluation/gbm-tuning.json
  (the site's boosted trees with smaller leaves, chosen on held-out months:
  4,98 % at best). Python env: `python -m venv .venv-ml` and
  scripts/ml/requirements.txt.
- Adopted (D37): lib/valuation/forest.ts (100 trees, ≥ 5 per leaf, half the
  features per split, float32, base64 storage). Model name `forest-v1`;
  valuations `ensemble-v2` (the label separates them from D36's
  `ensemble-v1`, so no notifications fire on the switch). blend.ts
  `treesValue` reads either kind. scripts/evaluate-gbm.ts →
  scripts/evaluate-ensemble.ts, gbm.json → ensemble.json (the /verdmat
  evidence). Admin /kerfisstjorn/verdmat: both tables, model kind column.
- **Deploy order used:** worker (`push-worker.sh`, `install-worker.sh`;
  no migration), `run valuation_model_train --param force=true` (until it
  runs, `latestModel` finds no `forest-v1` and estimates are the comparables
  alone), `run valuations_refresh`, then `deploy/push.sh`. Model ~14 MB
  JSON, 6,5 MB stored; three kept (plus the old `gbm-v1` rows, unused).
- Open for the owner: the 50/50 weight. The forest alone (4,80 %) beats the
  ensemble (4,96 %) on the median error; the ensemble's band holds the price
  more often (83,9 % vs 80,1 %). Houses do worse in the new ensemble (6,93 %
  vs 6,59 %).

## Session 9 (2026-12-22 evening) — the ensemble estimate (D36), price development chart

The owner answered the session 8 report: adopt the ensemble ("yes"), add the
price development chart ("yes please"), push and deploy session 8 (done
17:05 UTC, below). Committed as adc6337, pushed and **deployed 2026-12-22
~22:10 UTC with the owner's approval**: installer applied 0020, `sync-jobs`
registered 12 jobs, `valuation_model_train --param force=true` (27 965
sales, 1 495 trees, held-out MdAPE 5,11 %, 27 s), `valuations_refresh`
(2 617 units, 1 924 blended), site on .next-b; smoke checks: /, /verdmat,
/markadur, /eign/2000711 (chart and table present, sources mention the
model), /api/estimate blends (comparables 70,7 m.kr., trees 74,6 m.kr.,
estimate 72,7 m.kr.), signed-out admin redirects.

- D36, migration 0020: `analytics.valuation_models`; worker job
  `valuation_model_train` (daily, runOrder 44, trains when the newest model
  is ≥ 7 days old or with `force`; ~15 s locally) in lib/valuation/model-job.ts;
  model code lib/valuation/gbm.ts; blend lib/valuation/blend.ts used by
  /api/estimate (incl. scenarios and exclusions), /eign, /samanburdur/eignir
  and `valuations_refresh` (`ensemble-v1`, inputs carry model_id,
  comparables, trees). /verdmat shows "Sambærilegar sölur" and "Verðlíkan"
  and the ensemble's backtest beside the comparables'. Admin
  /kerfisstjorn/verdmat: "Þjálfuð líkön" table and "Þjálfa líkan núna".
  scripts/evaluate-gbm.ts now runs the production code (gbm.json rerun).
- /eign overview "Verðþróun" (§19): components/price-development-chart.tsx.
- Wording "samanburðarmat" → "reiknað úr þinglýstum sölum" on /auglysingar,
  Mínar eignir, the comparison page and the valuation email.
- **Deploy order when approved:** worker first (`push-worker.sh`, then
  `install-worker.sh` applies 0020 and registers `valuation_model_train`),
  then run `valuation_model_train` once and `valuations_refresh` (else the
  first model arrives at the next daily run, 04:40), then the site
  (`deploy/push.sh`). Without a model the site shows the comparables alone.
- Tests: npm test 315, test:db 78, browser 79 passed + 6 skipped (Eignavakt)
  serial against a build without `DATABASE_URL` started with `.env.local`.

## Session 8 (2026-12-22) — property overview, Innlestrar, description features

Committed (0089d09 … f245891), pushed and **deployed 2026-12-22 ~17:05 UTC
with the owner's approval**: worker (installer applied 0019; a one-off
`refreshDescribed` re-read 7 585 stored descriptions in 1,6 s: Svalir 4 246,
Bílastæði 3 293, Lyfta 2 081, Garður 1 770, Bílskúr 1 113), then the site
(.next-a). Smoke checks: /, /markadur, /eign, /api/explore (CPI to
2026-11), signed-out admin and /auglysingar redirect. Server health then: no
failed job runs in 48 h; `listing_details` backlog 174 of 7 963 active ads;
`fasteign-worker@monthly.service` still shows the old Hagstofa failure.

- /eign is one overview (§19, D33): "Yfirlit" (estimate per D26, asking
  price and gap, last sale and the Hagstofa index since, fasteignamat,
  brunabótamat, characteristics, maintenance need, works, map, sources and
  freshness), then Sambærilegar eignir, Viðhaldsþörf, Nágrenni, Vöktun.
  lib/property-overview.ts, components/property-overview.tsx,
  components/property-map.tsx. Advertisement data on /eign (photo, asking
  price, ad history, ad events in Saga hússins, nearby ads) is now shown only
  to signed-in users.
- /kerfisstjorn/innlestrar (import batches with checks and rejections) and
  Keyrslusaga filters/sorting/run drill-down (§21).
- Migration 0019 (D34): balcony, garden, elevator, garage and own parking
  read from advertisement descriptions (lib/listing-features.ts); filter
  "Svalir" added; the ad page marks them "úr lýsingu". Applied locally; the
  local 798 read descriptions were re-read (Svalir 478).
- Deploy order when approved: worker first (`deploy/worker/push-worker.sh`,
  then the installer applies 0019; the next `listing_details` run re-reads
  every stored description without fetching, `described` in its summary),
  then the site (`deploy/push.sh`). The site's feature filter needs 0019.
- Tests: npm test 307, test:db 74, browser 75 passed + 6 skipped (Eignavakt
  fixture server) serial against a build without `DATABASE_URL`. til-solu-db
  now accepts a "stale" feed (local listings older than 3 h).
- Fixed on the way: the ad page ran five queries at once on one read-only
  client (pg deprecation warning; refused by pg@9).
- /markadur: "Verðþróun eftir ársfjórðungum og árum" (median/mean kr./m²,
  change, CPI-adjusted with a database), periods 3 and 10 years, map layer
  "Byggingarár seldra íbúða" (§17).
- §8.3 (D35): scripts/evaluate-gbm.ts — gradient-boosted trees beat the live
  comparables model in every backtest quarter (MdAPE 5,09 vs 5,83 %). Not
  switched on. **Next, if the owner agrees:** train the ensemble in the
  worker and use it in `valuations_refresh` and /verdmat (plan in D35).

## 2026-12-22 — /til-solu from the database (D32)

The owner reported /til-solu empty on the server (no Eignavakt store there).
lib/til-solu-db.ts now feeds /api/til-solu and /api/til-solu/saga from
`core.listings` when `DATABASE_URL` is set and no store is configured; the
page needs sign-in then. Locally (.env.local has EIGNAVAKT_DEV=1, a file
store) the store path is still used; start a server with `EIGNAVAKT_DEV=0
LISTINGS_VISIR=0` to see the database path, which
tests/browser/til-solu-db.spec.ts needs (it skips otherwise). Email alerts
for drawn areas still need Upstash + Resend.

Also fixed: `parseSearch` pushed `eiginleiki` values into the shared
`DEFAULT_FILTERS.features` array (session 7), so after one feature search
every later search in the same server process filtered on that feature
until a restart (deployed 2026-12-21 22:45 → fixed 2026-12-22). Regression
test in tests/listing-search.test.ts. session6.spec now also skips
properties with advertisement claims (D31). Tests: npm test 296, test:db 71,
browser 71 passed + 6 skipped (Eignavakt) against a server with
`EIGNAVAKT_DEV=0`.

## Session 7 (2026-12-21 night) — advertisements in full (D31), committed 2026-12-22

The owner asked: "we need housing ads displayed on site so I can use it.
It's just a private site for myself and family members. No license needed."

- Migration 0018: `core.listings.image_url` (search cover photo),
  `core.listing_details` (description, photo URLs, features, fastanúmer,
  built year, bathrooms, fasteignamat, brunabótamat, áhvílandi, Skráð date,
  agency); terms note on `listings_visir` updated.
- Job `listing_details` (every_3h, runOrder 12; lib/etl/listings/details.ts,
  parser lib/listing-details.ts): reads fasteignir.visir.is/property/<id>/
  1,5 s apart, ≤ 1 200 pages / 40 min per run (`--param pages=… --param
minutes=…`), new first, then price changes, then > 30 days old. Removed
  ads (redirect to /404.html) are "gone"; 403/429 or 10 failures in a row
  stop the run. Sets `source_fastnum` (exact matching), adds renovation
  claims from the description.
- Site: /auglysingar/[id] (gallery, facts, features, description, history),
  /auglysingar thumbnails + "Myndir" cards (`synd=myndir`) + "Eiginleikar"
  filter (`eiginleiki=bilskur|bilastaedi|lyfta|serinngangur|thvottahus|gardur|utsyni`),
  /eignaleit cards and popups → the ad page, /eign history links,
  saved-search notifications → the ad page. /um-gognin text updated.
- Local: 0018 applied; `listings_sync` rerun (all 7 589 active have cover
  photos); `listing_details` run on ~800 pages.
- Tests: npm test 295, test:db 70 (new tests/listing-details.test.ts,
  tests/db/listing-details.test.ts), browser 69 passed + 6 skipped
  (Eignavakt) serial against a build without `DATABASE_URL`, incl. the new
  tests/browser/session7.spec.ts; listings.spec now expects /eignaleit cards
  to open /auglysingar/<id>.
- **Deployed** 2026-12-21 ~22:45 UTC with the owner's approval: worker code
  - `install-worker.sh` (0018 applied, `listing_details` registered, every_3h),
    then `deploy/push.sh` (site from .next-b). An extra backfill run was
    started as the transient unit `fasteign-details-backfill`
    (`run listing_details --param minutes=55`); the every_3h runs continue the
    ~7 600-page backlog (≈ 1 000–1 200 pages each). Cover photos fill in at the
    next `listings_sync` (00:20 UTC). Signed-out smoke checks: /auglysingar/<id>
    and synd=myndir redirect to sign-in. Not checked signed-in on the server.
    The extra run finished 23:28 UTC (45 min, stopped at the 1 200-page
    default): 1 195 read, 5 removed from Vísir, 909 matched, 857 renovation
    claims. ~6 400 left for the every_3h runs (pass `--param pages=…` too when
    running by hand, or the 1 200 cap ends it before `minutes`).
- `fasteign-worker@monthly.service` shows "failed" since 2026-12-20 08:23
  (the Hagstofa outage before the IPv4 fix); unrelated, clears on the next
  monthly run or `systemctl reset-failed`.

## Session 6 (2026-12-21 evening) — committed (357056d), deployed 21:10 UTC

Also uncommitted: the D27/D28 work below (/eignaleit from the database).

- Migration 0017 (D29): `core.renovation_events` gains `submitted_by`,
  `source_label`, `supersedes`, `review_note`; view
  `analytics.renovation_evidence`; `renovation_found` watch event;
  column-level grants for `fasteign_web`. Applied locally only.
- /eign: "Skrá framkvæmdir" (paste a text → extracted claims to pick, or
  hand entry), unverified until reviewed; authors can withdraw.
- /kerfisstjorn/framkvaemdir: review queue, conflicts, corrections
  (superseding claims), facts from permits. Data-quality check
  `renovation_conflict`.
- /auglysingar "Framkvæmdasaga" filters (§12), known work in results, saved
  searches carry them. Notifications `renovation_found` (watermark
  `renovation_at`).
- /kerfisstjorn/verdmat (Verðmatslíkön): §8.3 metrics, backtests by type,
  quarter, postcode and lookback, follow-up against later sales;
  /kerfisstjorn/tilkynningar: outbox retry/suppress, watches, kinds.
  Overview: database size, freshness, failed runs, queued requests.
- /auglysingar: "Áætluð viðhaldsþörf" (lítil/mikil), "Hæð", "Önnur eign í
  sama húsi seld" and "Þarfnast nánari skoðunar" filters, parts due by age
  and reasons to look closer in the list (D30). The pool sets `jit=off`: searches with
  renovation filters were 6 s because of JIT compilation.
- /eign: in-page section navigation (§19).
- `scripts/backtest-time-adjustment.ts` reports all §8.3 metrics
  (lib/valuation-accuracy.ts); data/evaluation/time-adjustment.json
  regenerated (same numbers, more fields).
- Tests: npm test 290, test:db 66, browser 65 passed + 6 skipped
  (Eignavakt) serial against a build without `DATABASE_URL`; new
  tests/browser/session6.spec.ts (6), tests/db/renovations.test.ts (7),
  tests/db/maintenance-filter.test.ts (4),
  tests/renovation-filters.test.ts (6), tests/valuation-accuracy.test.ts (2).
- To ship (needs the owner's approval): commit (never MASTER_PROMPT.md /
  CONTINUE_PROMPT.md), push, `deploy/worker/push-worker.sh
root@2.29.204.202`, `ssh … bash
/opt/fasteign-worker/deploy/worker/install-worker.sh` (applies 0017), then
  `deploy/push.sh root@2.29.204.202`. No new jobs; the new data-quality
  check registers itself on the next `data_quality_checks` run. Smoke:
  /kerfisstjorn/framkvaemdir, /kerfisstjorn/verdmat and
  /kerfisstjorn/tilkynningar 404 signed out; /eign/<fastnum> shows the
  sign-in link under Framkvæmdasaga; /auglysingar?framkv=thak%3A10 signed in.
- Deployed with the owner's approval 2026-12-21 ~21:10 UTC: push-worker.sh,
  install-worker.sh (applied 0017 in 23 ms), push.sh (site on .next-a).
  Smoke: /kerfisstjorn/framkvaemdir, /verdmat, /tilkynningar and
  /auglysingar?framkv=thak%3A10 redirect to sign-in when signed out, like
  /kerfisstjorn (not 404 as written above); /eign/2072382 has the section
  navigation (Eining, Kaupsaga, Auglýsingar, Framkvæmdir, Verðmatssaga,
  Fasteignamat, Saga hússins) and the sign-in link under Framkvæmdasaga.
  The server's `analytics.renovation_evidence` is empty (no claims yet).
  Signed-in pages were not checked on the live site (no test account there;
  browser tests ran locally).
- Unattended runs on the server, last 30 hours: all succeeded (every_3h
  listings_sync and notifications; daily Kaupskrá, valuations, data
  quality). `fasteign-worker@monthly.service` still shows "failed" from the
  2026-12-20 Hagstofa timeout (solved since); the next monthly run on
  2027-01-01 resets it.
- First scheduled run on the new code (every_3h, 21:20 UTC, runs 57–59):
  listings_sync (56 s), notifications_generate and notifications_send all
  succeeded.

## Vísir listings on the server (2026-12-21 ~14:51 UTC, D27)

- Owner asked for advertisements on the server from Vísir. Added
  `LISTINGS_VISIR=1` and `LISTINGS_VISIR_PRODUCTION=1` to
  `/opt/fasteign-worker/.env.worker`; ran `listings_sync` once (run 49, 60 s):
  7 604 in-scope listings loaded (5 621 out of scope, 3 939 matched to units,
  3 288 for review, 377 unmatched, 1 rejected). `valuations_refresh` rerun
  (run 50): 493 units. Live /markadur shows 6 715 properties (7 604 ads);
  /auglysingar is sign-in only. The every_3h timer keeps it going.
- Only the worker calls Vísir: the snapshot timer `fasteign-listings`
  (/eignaleit, /til-solu) stays off.
- /eignaleit now reads `core.listings` when `DATABASE_URL` is set (D28,
  lib/listing-map-feed.ts) and then needs sign-in; without a database it
  uses the snapshot file as before. Tests: npm test 282, test:db 55 (new feed
  test), browser 59 + 6 skipped (Eignavakt) serial against a build made
  without `DATABASE_URL`. Local feed: 6 699 properties, 6 273 located.

## Session 5 (2026-12-21 afternoon) — committed (94dfc97), deployed 14:50 UTC

- Migration 0016 `app.property_comparisons` (D26).
- /samanburdur/eignir: up to five properties side by side (§16), ownership
  cost comparison, saved comparisons; links from /eign ("Bera saman við
  aðrar eignir", signed in) and Mínar eignir ("Bera saman eignir").
- /minar-eignir/[id]: "Samanburður tilboða" for quotes on the same component.
- `valuations_refresh` targets now include saved comparisons' units
  (`unitRows` split out of `targets`); `planForecast` moved to
  lib/app/maintenance.ts.
- Tests: npm test 282, test:db 54, browser 64 serial; new
  tests/property-compare.test.ts, tests/db/property-compare.test.ts,
  tests/browser/session5.spec.ts.
- Deploy (needs the owner's approval): `deploy/worker/push-worker.sh
root@2.29.204.202`, `ssh … bash
/opt/fasteign-worker/deploy/worker/install-worker.sh` (applies 0016), then
  `deploy/push.sh root@2.29.204.202`. No new jobs. Smoke: /samanburdur/eignir
  redirects to sign-in; signed in, `?f=<two fastnum>` renders the table.
- Deployed with the owner's approval 2026-12-21 ~14:50 UTC: push-worker.sh,
  install-worker.sh (applied 0016; `fasteign_web` has INSERT on the table),
  push.sh (site on .next-b). Smoke: /samanburdur/eignir and /minar-eignir/1
  redirect to sign-in; /samanburdur, /eign/2034544 (prices in today's money),
  /verdmat 200. The signed-in comparison page was not checked on the live
  site (no test account there; browser tests ran locally).

## 2026-12-21 afternoon

- The owner accepted the admin invitation (account exists, one Mínar eignir
  property).
- Hagstofa answers the server again over IPv4: `hagstofa_indices` enabled and
  run there (2 222 values), `valuations_refresh` rerun → `comparables-v1-index`;
  live /eign shows prices in today's money. The monthly timer keeps it fresh.

## Session 4 (2026-12-21) — deployed 07:45 UTC

- Migration 0015 (D23, D25): `app.user_property_records`,
  `app.user_documents` (bytea), `app.user_properties.corrections`, settings
  `notifications.valuation_change_pct` (5) and `documents.max_bytes_per_user`
  (50 MB), `valuation_changed` added to property watches.
- /minar-eignir/[id]: overview with asking-price gap and own totals,
  valuation chart, linked plan forecast, records, documents (upload route
  /api/minar-eignir/skjol, download /api/minar-eignir/skjol/[id]),
  corrections (passed to /verdmat as overrides), nearby sales and listings.
  Linked from each row on /minar-eignir ("Skrár, skjöl og nágrenni →").
- notifications_generate: valuation changes (watermark
  `valuation_created_at`, starts from the current history on first run).
- /eign: valuation chart and asking price vs estimate.
- /auglysingar: `svaedi` (circle/polygon) filter, "Fjarlægð frá stað" form
  field (Staðfangaskrá lookup, redirect to canonical URL), polygon drawing on
  the map, staðfang point fallback; saved searches carry the area (D24).
  The map had been 0 px high (MapLibre CSS); fixed.
- /verdmat leaves bundle-contract areas blank (`bundle` in the property
  index; needs the next snapshot build).
- Tests: npm test 275, test:db 51, browser 55 serial (+ Eignavakt 6/6 with
  its fixture env); new tests/browser/session4.spec.ts, tests/records.test.ts,
  tests/db/records.test.ts, tests/db/valuation-notify.test.ts.
- Deploy (needs the owner's approval): `deploy/worker/push-worker.sh
root@2.29.204.202`, then `ssh … bash
/opt/fasteign-worker/deploy/worker/install-worker.sh` (applies 0015), then
  `deploy/push.sh root@2.29.204.202`; smoke: /minar-eignir/<id> 404 for a
  foreign id, /auglysingar?stadur=…&fjarlaegd=500 redirects, /eign chart.
  No new job definitions, so no `sync-jobs` needed.
- Deployed: push-worker.sh, install-worker.sh (applied 0015), push.sh (site
  on .next-a). Smoke: /minar-eignir/1 and /auglysingar redirect to sign-in,
  document download 401 signed out, upload without Origin 403, /verdmat and
  /eign 200.
- First unattended daily run 04:48 UTC 2026-12-21 succeeded: Kaupskrá
  unchanged (148 549 in-scope rows), valuations_refresh 1 row (the server
  has no listings or watched properties yet, so its scope is tiny),
  data_quality_checks ok; site refresh 06:24 ok.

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
  `valuations_refresh` had no index until 2026-12-21 (Hagstofa blocked): model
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
3. Listing search (§15): elevator/garage/balcony/garden/parking from the
   advertisement page and its description (D34, session 8). Done in session 6: renovation (D29), maintenance need,
   floor, "sold in the same building" and "needs a closer look" (D30). Favourites/sharing: D26
   (session 5). Done in
   session 4: map areas and distance (D24).
   Done in session 3: estimate/assessment filters, saved searches and
   notifications, map popups to /eign.
4. (Done in session 3: out-of-scope listings, D19.)
5. (Done in session 2: Staðfangaskrá now resolves rejections that no longer
   occur; tests/db/stadfangaskra.test.ts.)
6. Valuation (§8.4/§9): done in session 10 (D40): own assumptions and
   exclusions saved on Mínar eignir and applied, with corrections, in
   "Þitt mat". Left (optional): a per-user valuation history. Done in session
   4: chart, valuation-change notifications, asking vs estimate. Done in session 3:
   exclusion, own scenarios, history table and job.
7. Mínar eignir: done in session 4 (records, documents D23, corrections,
   nearby); quote comparison done in session 5 (the payment calculator is
   the /vidhald planner). Left: own renovations into core.renovation_events
   as `source_kind = 'user'` (private, so probably not). Done: plan link per property, purchase details.
8. (Done in session 4: /verdmat bundle-contract guard.)
9. §9 monitoring of neighbourhoods/municipalities as watch types: a saved
   search with `sveitarfelag` or an area already covers it; a dedicated
   watch type is optional.
10. Session 10 closed §9 "website notifications only", §25 email
    preferences and unsubscribe (D39) and §20 operational statistics and
    database growth (D41). Remaining spec gaps after session 9: none known in §8.3; the ensemble
    weight (above) and a house-specific choice are open questions, not
    gaps. §17 dimensions (neighbourhood, street via search, size and
    construction-period filters, periods, CPI) are covered. Server checks
    (first unattended runs, listing_details backlog) need SSH, i.e. the
    owner's approval.

## Open questions for the owner

- Both the snapshot pipeline (fasteign-listings timer) and `listings_sync`
  can call the Vísir search; on the server only `listings_sync` runs (D27).
  /eignaleit reads the database instead (D28).
- The Vísir search returns ~13 000 entries including old ids that look stale
  (e.g. the same terraced house 8×); review before relying on "days on market".
- Off-site backups need a destination (none configured).
