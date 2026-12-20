# Known issues and limitations

Updated 2026-12-20 (session 2).

## Data

- **Vísir search content.** It returns about 13 200 entries, including
  commercial property, plots, summer houses, 375 properties abroad and what look
  like stale re-posts (one terraced house 8 times with different ids). Days on
  market and "new listing" counts from this source are unreliable until a few
  weeks of history show which ids disappear.
- **Units in advertisements.** Most listings have no unit code, so only 1 442 of
  13 215 were matched to a specific flat; 5 711 are matched to the building
  (address) only and 5 072 wait for review. Advertised unit numbers ("íb. 202")
  often differ from HMS FEPILOG numbering.
- **New buildings.** Flats in new buildings have no Kaupskrá sale yet, so they
  have no FASTNUM in our register; listings there match the address only.
- **Load dates vs source dates.** `ops.import_batches.retrieved_at` is when we
  loaded a file, not when HMS published it; the property page therefore shows
  assessment values without dates.
- **Address quality.** 456 staðföng have points more than 60 m apart
  (`address_location_ambiguous`), 908 units have no address
  (`unit_without_address`), 3 309 invalid floor areas — all listed in
  /kerfisstjorn/gagnagaedi.
- **Renovation claims.** Vísir provides no descriptions, so no real
  renovation events exist yet; the extractor is tested on synthetic text only.
  Its own limitations: docs/RENOVATION_EXTRACTION.md.
- **Index revisions.** The backtest uses today's revised index, not the
  vintages published at the time.

## Product

- Building history ("Saga hússins") covers only Fasteign's own sources plus
  Tímarit.is search links (D11); no archive research by the worker, no
  historical street names, no photographs. Construction year comes from the
  latest contract, so it is missing for properties without one.
- Maintenance: service-life ranges are labelled general assumptions (no
  verified Icelandic table found); costs are never assumed; area-based
  ownership shares approximate the eignaskiptayfirlýsing and Kaupskrá only
  lists units sold since 2006; no document uploads (docs/MAINTENANCE_MODEL.md).
- Admin: rejected-record reprocessing is not offered (one batch per file, D15).
- Listing statistics and search: history began 2026-12-20, so days on
  market, removals and reductions are mostly empty; Vísir gives no
  publication date or construction year; search lacks estimated value,
  renovation, maintenance and custom-area filters; map popups link to Vísir.
- ~5 600 listings stored before the postcode scope (D14) stay `active` in
  core.listings; analytics and search filter them out by postcode.
- Two listing pipelines (file snapshot for /til-solu + Eignavakt, and the
  database) can both poll Vísir; only one should be scheduled on the server.

## Server

- **Hagstofa is unreachable from the Hetzner server** (all `*.hagstofa.is`
  addresses time out on TCP 443 since at least 2026-12-20; they answer from
  Iceland). `hagstofa_indices` is disabled on the server, so its database has
  no index values: time-adjusted valuation and prices in today's money will
  not appear there until this is solved. Options for the owner: ask Hagstofa
  whether the server's address can be allowed, or approve loading the index
  values (open data) from a machine in Iceland. Not worked around.
- The first Kaupskrá load needs ~730 MB of heap (the unit allows 1 GB); a
  much larger file would need more.

## Environment

- A `next dev` server not started by this programme was running on
  127.0.0.1:3317 with distDir `.next-maintenance`. `tsconfig.json` still lists
  that directory (from the earlier Codex session); `next build` restored
  `next-env.d.ts` to `.next`.
