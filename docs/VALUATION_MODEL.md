# Valuation model

Since D42 (2026-12-24) the estimate reads the unit's fasteignamat and floor
and is 90 % forest, 10 % comparables (section "Fasteignamat and floor"
below; median error 4,43 % against 4,96 % before). Since D43 advertisements
without a registered unit are valued from their own facts.

Since D36 (2026-12-22) the estimate the site shows is an ensemble: the
transparent comparable-sales method in `lib/analytics.ts` (`estimate`) and
trained trees, combined by geometric mean in `lib/valuation/blend.ts`
(section "In use" below). The trees were gradient-boosted
(`lib/valuation/gbm.ts`, D36) and are a random forest
(`lib/valuation/forest.ts`) since D37. The comparables remain
the evidence shown with every estimate, and since D38 both parts are shown
beside the combination and compared with it every week (section "All three
side by side" below). This file records the methods and their evidence in
one place.

## Method

- Comparables: same postcode and type (apartment/house), capital region,
  HMS-suitable single-property sales, 65–150 % of the subject's area, signed
  within the lookback (12/24/36 months; default 24), latest sale per property,
  the subject's own property excluded.
- Weight = size × rooms × build year × recency similarity (exponential decays);
  top 50 by weight.
- Optional time adjustment (D9): each comparable's price/m² × index(latest
  month published by the valuation date) / index(contract month); Hagstofa
  VIS01106 multi-flat (apartments) or single-flat (houses) capital-area index.
- Result: weighted median price/m² × area; the displayed band is the weighted
  10th–90th percentile of comparable price/m² × area. It describes comparable
  spread; it is not a calibrated prediction interval.
- Not available with fewer than 5 comparables or effective sample size < 5.
- Confidence "moderate" only with effective size ≥ 20, ≥ 15 sales in the last
  12 months and a band narrower than 40 % of the centre; otherwise "low".
- Diagnostics shown: share of weight from older or less similar sales, top
  sale shares, leave-one-out range, subject outside comparable ranges,
  sensitivity scenarios (±10 % area, ±1 room, ±10 years, other lookbacks).

## User controls on /verdmat (D22)

- Exclude comparables: tick "Útiloka" on any comparable and recalculate.
  `/api/estimate?exclude=<keys>` (fastnum, or contract id when there is none;
  at most 50, validated) skips every sale of those properties. The original
  result stays on the page; the new one is shown beside it.
- Own assumptions ("Þínar forsendur um ástand"): renovated kitchen or
  bathroom, new windows, new roof, poor interior condition, upcoming major
  maintenance, in millions, positive or negative. Nothing is prefilled; the
  sum is shown as "Með þínum forsendum" next to the unchanged estimate.
- Sensitivity scenarios (pre-existing): ±10 % area, ±1 room, ±10 years,
  other lookbacks, and a free what-if form.

## Valuation history (D20, migration 0013)

`valuations_refresh` (daily) stores estimates for advertised, owned and
watched units in `analytics.property_valuations` when they change (≥ 0,5 %,
availability) or every four weeks. Model `comparables-v1-index` when the
Hagstofa index is in the database, else `comparables-v1`. Units without
postcode, residential type, size, rooms or construction year, or whose size is
known only from a multi-unit contract, get a row with the reason and no
estimate. Shown on /eign (Verðmatssaga), Mínar eignir and /auglysingar.

## Evidence (rolling-origin backtests, 8 quarters 2024-10 to 2026-07)

| Variant                     | Tested | MAE       | Median AE | MdAPE  | Within 5 % | Within 10 % | Within 15 % | Median signed | Band coverage |
| --------------------------- | ------ | --------- | --------- | ------ | ---------- | ----------- | ----------- | ------------- | ------------- |
| Lookback 24, unadjusted     | 11 411 | 7,7 m.kr. | 4,6 m.kr. | 6,03 % | 43,0 %     | 71,2 %      | 85,9 %      | −2,0 %        | 80,6 %        |
| Lookback 24, index-adjusted | 11 411 | 7,6 m.kr. | 4,5 m.kr. | 5,83 % | 44,0 %     | 72,1 %      | 86,2 %      | −0,4 %        | 81,4 %        |

Apartments 5,74 → 5,63 %, houses 7,88 → 7,59 %. Files:
data/evaluation/comparables.json, data/evaluation/time-adjustment.json.
Scripts: `npm run backtest`, `scripts/backtest-time-adjustment.ts`. The
latter also reports by quarter and by postcode (≥ 30 test sales); metrics
come from `lib/valuation-accuracy.ts`. All of it is shown to administrators
on /kerfisstjorn/verdmat (Verðmatslíkön, §21).

## Follow-up of stored valuations

/kerfisstjorn/verdmat also pairs each later single-property sale that is
suitable for valuation with the newest available stored valuation of the
unit made on or before the contract date (and at most a year earlier), and
reports the same metrics. The stored valuation never saw that sale, so this
is an out-of-sample check of the live model. Stored valuations exist since
December 2026, so it fills as those units sell. Combined valuations store
both parts (with their bands since 2026-12-23), and each part is scored the
same way (D38).

## Not used, and why

- Asking prices: they are not sale prices; listings feed history and
  monitoring only.
- Renovation claims: unverified advertisement text; no adjustment until claims
  can be checked against outcomes.
- Hedonic or machine-learned models: not adopted until a time-based evaluation
  beats this baseline. The ridge hedonic model did not (data/evaluation/
  hedonic.json). Gradient-boosted trees did (below, D35) and were used in
  the ensemble from D36; a random forest did better still and replaced them
  (D37).

## Gradient boosting investigation (§8.3, session 8, D35)

`scripts/evaluate-gbm.ts` (now `scripts/evaluate-ensemble.ts`; never
imported by the site) runs the same
rolling-origin test as the time-adjustment backtest: 8 quarters
(2024-10 … 2026-07), each valued with only sales registered before the
quarter began. Models: the live baseline (comparables, 24 months, Hagstofa
index); boosted regression trees on log kr./m² deflated by the same index
(log area, rooms, construction year, house/flat, coordinates, smoothed
postcode mean; depth 5, learning rate 0.05, subsample 0.8, ≥ 40 per leaf;
tree count chosen on the last 6 months of each training window, ≤ 1 500);
and their geometric mean. 11 304 test sales valued by all three:

| Model                | MdAPE  | Within 5 % | Within 10 % | Within 15 % | MAE        | Band coverage         |
| -------------------- | ------ | ---------- | ----------- | ----------- | ---------- | --------------------- |
| Comparables (in use) | 5,83 % | 44,0 %     | 72,1 %      | 86,2 %      | 7,55 m.kr. | 81,4 %                |
| Boosted trees        | 5,09 % | 49,2 %     | 78,5 %      | 90,8 %      | 6,37 m.kr. | 79,7 % (10–90 % band) |
| Ensemble             | 5,17 % | 48,6 %     | 77,0 %      | 90,0 %      | 6,60 m.kr. | 83,7 %                |

The trees beat the baseline in all 8 quarters, for flats (4,89 % vs
5,63 %) and houses (6,68 % vs 7,59 %) and in 18 of 21 postcodes with ≥ 30
test sales. Limitations: present-day revised data and index; outlier
screening of training sales uses whole-history fences (as for the
baseline); no condition, floor or view features; random forest, CatBoost
and LightGBM not run (no ML libraries on the build machine). Results are on
/kerfisstjorn/verdmat. Adopted as an ensemble in D36 (next section).

## In use: the ensemble (D36)

- Training: worker job `valuation_model_train` (daily, before
  `valuations_refresh`; trains when the newest model is a week old, or on
  "Þjálfa líkan núna" on /kerfisstjorn/verdmat). Sales: the current Kaupskrá
  rows cleaned as for the comparables (usable, capital area, flats and
  houses with size, rooms and construction year), staðfang points from
  Staðfangaskrá, the last 60 months. Target log kr./m² minus log index of the
  contract month. Tree count chosen on the last 6 months (held out), then
  refit on the whole window; the band is the 10th–90th percentile of the
  held-out log residuals. Stored as JSON in `analytics.valuation_models`
  (0020); the newest three are kept. Locally: 27 958 sales, 1 103 trees,
  held-out MdAPE 5,1 %, 14 s, 0,6 MB.
- Valuing: tree value = exp(prediction + log index of the latest month
  published by the valuation date (two months back)) × area; the property's
  own staðfang point, else the postcode's centre. No tree value for a
  postcode without training sales.
- Blend: centre, low and high are each the geometric mean of the comparables'
  and the trees' values; price/m² = centre / area; the leave-one-out range
  is blended the same way. Only when the comparables are available, the
  house price index is in the database (so only at the default 24-month
  lookback on /verdmat) and a model exists. Otherwise the comparables alone,
  exactly as before (also without a database).
- Where: /verdmat (and its scenarios and exclusions), /eign (headline and
  computed fallback), /samanburdur/eignir and `valuations_refresh` (model
  `ensemble-v2` since D37, `ensemble-v1` with the boosted trees before;
  `comparables-v1-index` when not blended). Mínar eignir,
  /auglysingar and notifications use the stored rows. Notifications compare
  rows of the same model only, so the switch itself raises no
  valuation-change alert.
- Evidence: `scripts/evaluate-gbm.ts` now trains and values with this
  production code; rerun 2026-12-22 on the same 11 304 paired sales: ensemble
  MdAPE 5,21 % (comparables 5,83 %), 77,0 % within 10 % (72,1 %), band
  coverage 83,6 % (81,4 %), better in all 8 quarters and 20 of 21 postcodes;
  trees alone 5,07 %. /verdmat shows the ensemble's numbers with the
  comparables' beside them.
- Why the ensemble rather than the trees alone (which had the lowest MdAPE):
  its band held the sale price more often, the comparables keep every
  estimate explainable by real sales, and half the weight stays on the
  method users can inspect and adjust.

## Random forest, LightGBM and CatBoost (§8.3, D37)

- Comparison: `scripts/evaluate-ml.ts export` writes the site's training
  rows per quarter (data/evaluation/ml/, regenerated, not committed);
  `scripts/ml/compare_models.py` (packages in scripts/ml/requirements.txt,
  in `.venv-ml`) trains random forest, LightGBM, CatBoost and CatBoost with
  the postcode as a category on them with settings fixed beforehand;
  `evaluate-ml.ts report` scores them with the same `accuracy()`
  (data/evaluation/ml-models.json, on /kerfisstjorn/verdmat). Paired
  11 304 sales: forest 4,79 %, LightGBM 4,94 %, CatBoost 4,97 %, CatBoost
  with postcode 5,01 %, site boosted trees 5,07 %, comparables 5,83 %. Each
  combined 50/50 with the comparables: 5,02 / 5,11 / 5,14 / 5,14 / 5,21 %.
- `evaluate-ml.ts tune` tried the site's boosted trees with leaves of 5–40
  sales and depth 5–6, chosen on the held-out months only: best 4,98 %
  (depth 6, 10 per leaf), still behind the forest. Small leaves are what
  matters: the forest's deep trees separate single buildings and streets.
- In use (D37): `lib/valuation/forest.ts`, 100 trees, bootstrap samples,
  exact splits on presorted features, half the features per split, ≥ 5
  sales per leaf, float32 features and thresholds (so stored trees compare
  exactly), trees stored as base64 Float32Array (preorder, three numbers a
  node). Band and data as before. Locally 27 958 sales, 857 000 nodes,
  held-out MdAPE 4,81 %, 9 s, 14 MB of JSON (6,5 MB stored).
- Backtest with the production code (`scripts/evaluate-ensemble.ts`,
  data/evaluation/ensemble.json): ensemble 4,96 % (D36 ensemble 5,21 %,
  comparables 5,83 %), within 10 % 78,1 %, band 83,9 %, better than the D36
  ensemble in all 8 quarters; flats 4,74 % (5,02), houses 6,93 % (6,59).

## All three side by side (D38)

The owner kept the 50/50 combination and asked to see the other two and to
switch to the forest if it keeps doing better.

- /verdmat shows the combined estimate, the comparables and the forest in
  one table: value, range, and each one's error and band coverage in the
  backtest (data/evaluation/ensemble.json: 4,96 % / 83,9 %, 5,83 % /
  81,4 %, 4,80 % / 80,1 %). /eign shows both parts under the headline
  estimate and in Verðmatssaga.
- `valuation_backtest` (weekly, lib/valuation/backtest-job.ts) reruns the
  backtest of the three methods on the database's Kaupskrá for the last two
  complete quarters (`--param quarters=N`, up to 12, for more) into
  `analytics.valuation_backtests` (0021). It is the method of
  scripts/evaluate-ensemble.ts with a per-quarter seed; locally its 8
  quarters agree with ensemble.json to within a few hundredths of a point
  (2024-10 to 2026-07: forest better than the combination in 7, the
  combination better than the comparables in all 8; median band width
  forest 0,20, combination 0,225, comparables 0,25 of the estimate). About
  14 s a quarter locally.
- /kerfisstjorn/verdmat "Samanburður aðferða" shows the table per quarter
  (all sales, and flats and houses), the last four quarters' tally and a
  button to run the job.

## Fasteignamat and floor (D42)

- Input: the unit's current fasteignamat (register; or typed on /verdmat;
  or an advertisement's page, D43) with its assessment year, and its floor
  (FEPILOG digits 3–4, or a flat number such as "0402"). Training sales carry
  the fasteignamat in effect at their registration and the floor of their
  FEPILOG. lib/valuation/assessment.ts places a value on the sales' scale:
  x = log(fasteignamat / m²) − L[type][year].
- `forest-v2` (lib/valuation/forest.ts): the D37 forest and an assessed
  forest trained on y − x with x and the floor as extra features (floor
  hidden in 10 % of training rows). A unit whose assessment can be placed is
  valued by the assessed forest; otherwise by the first. Bands per property
  type from each forest's held-out residuals.
- Comparables: kr./m² × exp(0,75 · (x_subject − x_comparable)).
- `ensemble-v3` (blend.ts): weighted geometric mean, comparables 10 %.
- Evidence (scripts/evaluate-ensemble.ts, data/evaluation/ensemble.json, 8
  quarters, 11 304 paired sales): in use 4,43 % MdAPE, 83,3 % within 10 %,
  band 80,8 % (flats 80,8 %, houses 80,6 %; median width 18,2 % of the
  estimate); forest alone 4,40 %; previous 50/50 combination 4,96 %;
  comparables with the adjustment 5,23 % (5,83 % without); houses 5,76 %
  (6,93 % before), flats 4,25 % (4,74 %). Better than the previous
  combination in every quarter. Without a fasteignamat (`ensemble_plain`:
  the plain forest and comparables at the same weight) 4,76 %, 80,6 %
  within 10 %; /verdmat shows those numbers in that case.
- Weekly backtest (`valuation_backtest`) compares the methods in use, so
  its "forest" and "comparables" rows are the assessed ones from D42.
- Limits: the test sales' fasteignamat is the one at registration, as the
  register shows it; a valuation uses the unit's current one, which for a
  unit renovated or extended since its last assessment may lag. New
  buildings' page values are not used (often a building stage's).
