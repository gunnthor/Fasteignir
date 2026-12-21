# Valuation model

The estimator is the pre-existing transparent comparable-sales method in
`lib/analytics.ts` (`estimate`), described in ARCHITECTURE.md; this file
records the method and its evidence in one place.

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
December 2026, so it fills as those units sell.

## Not used, and why

- Asking prices: they are not sale prices; listings feed history and
  monitoring only.
- Renovation claims: unverified advertisement text; no adjustment until claims
  can be checked against outcomes.
- Hedonic or machine-learned models: not adopted until a time-based evaluation
  beats this baseline.
