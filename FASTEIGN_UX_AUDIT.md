# Fasteign: UX audit (Phase 3, before changes)

Date: 2026-10-18. Baseline commit `0cac80a`.

## Method

- Production build (`npm run build`) served with `next start` on port 3001.
- Playwright Chromium screenshots of 12 pages (`/`, `/markadur`, `/svaedi`,
  `/svaedi/vesturbaer`, `/samanburdur`, `/kaupgeta`, `/verdmat`, `/eign`,
  `/eign/2288769`, `/nyskrad`, `/samsetning`, `/um-gognin`) at 375, 768 and 1440 px,
  full page and first viewport, in light mode; the home page and valuation also in dark
  mode.
- Scripted interactions: mobile filter drawer, district selection by URL, address
  lookup on `/eign` ("Laugavegur 103"), valuation opened from a property
  (`/verdmat?property=2288769`), horizontal-overflow probe per page.
- Map tiles were replaced by the repository's neutral test tile, as in the e2e tests.
  Map polygons, data and UI are real.
- Screenshots live in the session scratchpad (`before/`, `before-fold/`, `flows/`).
  They are not committed.

These are developer-run scenario checks. No real users were tested.

## Strengths (verified)

- Credible, restrained visual identity: green Nordic palette, Manrope and DM Sans, white
  cards on a soft background, and a dark theme.
- Strong statistical honesty: suppressed medians (<5), sparse warnings (<10), sample
  sizes everywhere, nominal-price caveats, incomplete-month notes, and registration-lag
  explanations.
- Well-built individual tools: area comparison, the budget view, the property history
  with unit identity, and valuation evidence with comparables and sensitivity.
- Shareable URLs for most views; saved searches; exports.
- No horizontal overflow at 375 px on any page (probe: `scrollWidth == innerWidth`).
- Nýskráð already separates "tracking just started" from "no matches" and shows
  the tracking start date ("Fylgst með síðan 20. sep. 2026").

## Problems

V = verified in the rendered UI. P = possible concern, not confirmed.

### Navigation and information architecture

1. **V, high.** Nine flat top-level items (Kort, Markaðurinn, Svæði, Samanburður,
   Kaupgeta, Verðmat, Sölusaga, Nýskráð, Um gögnin) with no grouping. Newcomers can't
   tell analytical views from personal tools.
2. **V, high.** `/samsetning` (market composition) has no navigation entry at all. It
   is reachable only through small inline links.
3. **V, high, mobile.** At ≤900 px the nav is a horizontally scrolling strip. At 375 px
   only 4–5 items are visible; the rest are off-screen, with just a faint fade. On
   `/verdmat` the active item is cut off at the edge.
4. **V, medium.** No site footer: pages end with no route to other tools, the data
   source or the methodology.
5. **V, low.** A header CTA ("Hvað er eignin mín verðmæt?") exists but is hidden below
   1480 px, and it duplicates the "Verðmat" nav item.
6. **V, low.** The brand subtitle repeats the domain ("fasteign.gunnthor.is") rather than
   saying what the site is.

### Homepage and first-time experience

7. **V, high, mobile.** The page heading and intro ("Hvað seljast heimilin á?") live
   inside the filter drawer, which is hidden on mobile. A mobile visitor sees a map and a
   statistic with no explanation of what Fasteign is.
8. **V, high.** No entry points for the main user needs (valuation, budget,
   property history). The only valuation link is at the very bottom of the details
   panel.
9. **V, medium.** The left panel opens with a "Svæðaskipting" select _above_ the eyebrow
   and heading, which reads as a layout glitch.
10. **V, medium.** The core promise (registered transaction prices, not asking prices)
    reads only as "Raunverulegt kaupverð. Skýrari mynd af markaðnum." and never
    contrasts with asking prices.
11. **V, medium, mobile.** The filter drawer has no title and no close button. It is
    closed only by tapping "Síur" again, and it overlays the map without signposting.
    The "Síur" button doesn't show whether filters are active.
12. **V, medium.** The postcode list shows bare numbers ("221", "105") with no place name.
    `/svaedi` already shows "221 Hafnarfjörður".
13. **V, medium.** A search with no matches ("999") shows "0 gildar sölur", "—" and an
    empty list, without explaining or offering a next step.
14. **V, low.** The data-failure state reads only "Gögn ekki tiltæk / Reyndu aftur
    síðar." with no retry action.

### Connected journeys

15. **V, high.** "Verðmeta eignina" on the property history page opens `/verdmat` with
    the form pre-filled but no result. The user must notice and press "Skoða verðbil".
    The property is already verified by fastanúmer, so this step adds friction only.
16. **V, medium.** The property history and valuation results don't link to the
    surrounding market (map filtered to the postcode, or the area profile). Journey B/A
    dead-ends.
17. **V, medium.** The valuation result has no link back to the map or area for
    context.

### Terminology and explanations

18. **V, medium.** "Kaupgeta" suggests a mortgage or borrowing-capacity calculator. The
    feature actually shows historical sales at or below a budget.
19. **V, medium.** "Miðgildi" (median) appears in prominent metrics with no plain-language
    explanation near it.

### Page-specific

20. **V, high.** `/eign` lookup: the label and input sit on one line and the input is
    about 170 px wide, so the placeholder is truncated ("t.d. Bæjarlind eða fas"). An
    empty divider follows the lookup.
21. **V, medium.** `/markadur` repeats the map's intro block ("Hvað seljast heimilin á?
    Raunverulegt kaupverð…") in its filter column, next to its own heading
    "Markaðurinn, í samhengi." This is the duplication the brief asked about.
22. **V, medium.** `/markadur` monthly table lists every month of the period (about 13
    rows at 12 months; hundreds at "Allt") with no collapse.
23. **P, low.** `/samsetning` date inputs use the browser locale format (e.g.
    10/16/2024). This is native input behaviour; left as is.
24. **P, low.** Nýskráð: if the observation file fails to load, the whole page errors
    (no `error.tsx` exists). It can't show a stale pipeline either.
25. **V, low.** No custom 404 or error page in Icelandic (no `app/not-found.tsx` or
    `app/error.tsx`).

### Visual consistency and accessibility

26. **V, medium.** The focus ring colour `#70af99` on the `#f3f5f1` background is about
    2.4:1, below the WCAG 1.4.11 non-text contrast minimum of 3:1.
27. **V, low.** Content widths differ between pages (`/kaupgeta` 1100 px container
    with internal padding; `/verdmat` 1100 px; `/eign` 640 px search card). This is
    acceptable but slightly uneven.
28. **V, low.** The clear (×) button in the native search input on `/eign` renders in
    the browser default blue in light mode.

## Priorities

| #               | Fix                                                                           | Impact | Effort |
| --------------- | ----------------------------------------------------------------------------- | ------ | ------ |
| 1, 2, 3, 4      | Grouped nav with dropdowns, a mobile menu, a site footer                      | High   | Medium |
| 7, 8, 9, 10, 11 | Home intro with entry points, visible on mobile; reordered and titled filters | High   | Medium |
| 15, 16, 17      | Auto-run valuation for a verified property; context links to market and area  | High   | Low    |
| 20              | Fix the `/eign` lookup layout                                                 | High   | Low    |
| 18, 19          | Rename Kaupgeta; explain the median inline                                    | Medium | Low    |
| 21, 22          | Drop the duplicate intro on `/markadur`; collapse the monthly table           | Medium | Low    |
| 12, 13, 14      | Postcode place names; empty and error states with actions                     | Medium | Low    |
| 24, 25          | Icelandic error and 404 pages; Nýskráð degraded and stale states              | Medium | Low    |
| 26, 28          | Focus ring contrast; input accent                                             | Medium | Low    |
| 5, 6, 27        | CTA and subtitle tidy-up; width consistency                                   | Low    | Low    |

## After (verified 2026-10-18 on a production build)

Fixed: 1–22, 24–26 and 28. Partly fixed: 23 (composition shows only the date inputs the
chosen mode uses; native date format unchanged). Open: 27 (container widths still differ
slightly between pages). See `FASTEIGN_UX_PROGRESS.md` for evidence and remaining issues.
