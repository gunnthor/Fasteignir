# Known issues and limitations

Updated 2026-12-22 (session 8).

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
  In Reykjavík the city register fills this since D44 once the flat is in
  LUKR; elsewhere, and before that, advertisements are valued from their own
  facts (D43).
- **Homes from the Reykjavík register (D44).** Only Reykjavík publishes its
  part of the property register openly; never-sold homes in the other
  municipalities are still missing. The layer gives no unit's sale history,
  so /eign shows none for them. Rooms are mapped from LUKR's count (86 % of
  flats and 63 % of houses agree with Kaupskrá); a fastanúmer with more than
  two home spaces (178, student and rental blocks) is not treated as a home;
  36 units have no staðfang and 858 got the nearest one on the same street.
  The register's fasteignamat is used only when its year can be told (by
  comparison with Kaupskrá); after a new assessment year LUKR may lag HMS,
  and such homes are then valued without it until the layer catches up. The
  property index adds register homes only with a database (hourly).
- **Load dates vs source dates.** `ops.import_batches.retrieved_at` is when we
  loaded a file, not when HMS published it; the property page therefore shows
  assessment values without dates.
- **Address quality.** 456 staðföng have points more than 60 m apart
  (`address_location_ambiguous`), 908 units have no address
  (`unit_without_address`), 3 309 invalid floor areas — all listed in
  /kerfisstjorn/gagnagaedi.
- **Renovation claims.** Since D31 (session 7) advertisement descriptions
  are read from each Vísir page and mined for claims (unverified, from the
  advertiser); before that only claims users pasted or entered (D29)
  existed. Coverage grows as the `listing_details` backlog is read. The extractor is tested on synthetic text only.
  Its own limitations: docs/RENOVATION_EXTRACTION.md. Conflict detection is
  a heuristic (negation after the work year; completed years 3–7 apart).
- **Ensemble estimate (D36).** Needs the database (index and a trained
  model); without one, or for a postcode the model has no sales in, or at a
  12/36-month lookback, the estimate is the comparables alone, so /verdmat
  on a file-only deployment differs from the server's. Verðmatssaga starts a
  new chart series at the switch (one model per chart; the table labels
  each row). A newly trained model moves estimates a little each week; the
  history keeps a row only for moves ≥ 0,5 %. Neither model sees condition,
  floor or view.
- **Random forest (D37).** The model is ~14 MB of JSON (6,5 MB stored), read
  by the site once an hour; three are kept. In the backtest houses did worse
  in the new ensemble (6,93 % against 6,59 % with the boosted trees) while
  flats did better. Deep trees learn building-level prices from coordinates,
  so a building with few, unusual past sales pulls its neighbours' values.
  The comparison of other learners (scripts/ml) needs Python and is not run
  by the worker.
- **Features from descriptions (D34).** Balcony, garden, elevator, garage
  and own parking are read from advertisement text by word rules. Project
  descriptions of new buildings ("bílskúr fylgir tveimur íbúðum", "stæði í
  bílageymslu fylgir flestum íbúðum") can mark a flat that has none; a
  balcony door alone is not counted. Labels are marked "úr lýsingu".
- **Property page estimate (D33).** The overview shows the stored daily
  estimate when at most 35 days old, otherwise one computed on the page's
  file snapshot. /verdmat always recomputes from the newest snapshot, so the
  two can differ slightly; a stale local snapshot (data/processed) makes the
  computed one lag.
- **Bundle contracts in the register.** When a unit's latest Kaupskrá row is
  a contract covering several units, EINFLM is the whole contract's area (e.g.
  294 m² for each flat of a new building sold to one buyer), and
  `core.property_units.area_m2` inherits it. The valuation job avoids it (D20);
  since session 4 the /verdmat lookup leaves the area blank and says why
  (`bundle` flag in the property index; appears after the next snapshot
  build).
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
  publication date or construction year. Renovation filters (D29) find only
  documented properties; the maintenance-need filter (D30) is an age
  estimate against general service-life assumptions, not a cost, and floor
  is known only for advertisements matched to a unit. Map
  areas and distance from a place (D24) were added in session 4; about 1 050
  listings have neither their own point nor a matched staðfang and count as
  unknown for an area. Estimates exist only for
  advertisements matched to a unit (about 400 locally), so "below estimate"
  leaves most listings as unknown.
- Valuation history began 2026-12-20, so the charts (/eign, Mínar eignir)
  show one or two points for now. Valuation-change notifications (D25) are
  tested on synthetic data only.
- Own assumptions and comparable exclusions are saved per property on
  Mínar eignir (D40), not on /verdmat itself (it has no session-bound
  property; it opens with them from Mínar eignir). They and the personal
  corrections shape "Þitt mat", computed per request; Verðmatssaga,
  notifications and the daily job keep the shared estimate. A saved
  exclusion whose sale is no longer among the comparables stays listed
  (by its key) until removed.
- Mínar eignir: documents live in the database (D23; 50 MB per user); there
  is no virus scanning, only strict type checks and attachment-only download.
  Personal corrections apply on the user's own page ("Þitt mat") and in
  /verdmat opened from it, not on the public /eign page or in the daily
  valuation job.
- Unsubscribe tokens (D39) are stored as is and never rotate; a forwarded
  email lets its reader turn that user's email off (never on, and nothing
  else). The one-click endpoint answers 404 for unknown tokens.
- Database growth (D41) uses PostgreSQL's row estimates; a table never
  analysed shows "—" for rows.
  Nearby sales/listings need the staðfang to have one agreed point.
- The /auglysingar map was 0 px high before session 4 (MapLibre's
  `.maplibregl-map` rule overrode `.map-canvas`); fixed in
  listing-market.module.css.
- Two listing pipelines (file snapshot for /til-solu + Eignavakt, and the
  database) can both poll Vísir; only one should be scheduled on the server.

## Server

- (Solved 2026-12-21.) Hagstofa timed out from the Hetzner server on
  2026-12-20; on 2026-12-21 14:20 UTC it answered over IPv4 (IPv6 still has
  no route). `hagstofa_indices` was enabled and loaded 2 222 values. If it
  times out again, the monthly run fails and the stored values stay; the
  fallback is to load the series from a machine in Iceland.
- The first Kaupskrá load needs ~730 MB of heap (the unit allows 1 GB); a
  much larger file would need more.

## Environment

- A `next dev` server not started by this programme was running on
  127.0.0.1:3317 with distDir `.next-maintenance`. `tsconfig.json` still lists
  that directory (from the earlier Codex session); `next build` restored
  `next-env.d.ts` to `.next`.
