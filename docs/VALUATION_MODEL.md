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

## Evidence (rolling-origin backtests, 8 quarters 2024-10 to 2026-07)

| Variant                     | Tested | MdAPE  | Within 10 % | Median signed | Band coverage |
| --------------------------- | ------ | ------ | ----------- | ------------- | ------------- |
| Lookback 24, unadjusted     | 11 411 | 6,03 % | 71,2 %      | −2,0 %        | 80,6 %        |
| Lookback 24, index-adjusted | 11 411 | 5,83 % | 72,1 %      | −0,4 %        | 81,4 %        |

Apartments 5,74 → 5,63 %, houses 7,88 → 7,59 %. Files:
data/evaluation/comparables.json, data/evaluation/time-adjustment.json.
Scripts: `npm run backtest`, `scripts/backtest-time-adjustment.ts`.

## Not used, and why

- Asking prices: they are not sale prices; listings feed history and
  monitoring only.
- Renovation claims: unverified advertisement text; no adjustment until claims
  can be checked against outcomes.
- Hedonic or machine-learned models: not adopted until a time-based evaluation
  beats this baseline.
