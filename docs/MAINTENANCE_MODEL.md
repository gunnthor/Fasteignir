# Maintenance model (Viðhaldsskuld)

Status 2026-12-20. Page: `/vidhald` (also `/vidhald?fastnum=<fastanúmer>` and
`/vidhald?plan=<id>`). Code: `lib/maintenance.ts` (calculation),
`lib/maintenance-plans.ts` (saved-plan validation, area shares, index helper),
`lib/maintenance-assumptions.ts` (service-life assumptions),
`lib/app/maintenance.ts` (database), `app/vidhald/*`,
`components/maintenance-*.tsx`. Migration `0009_maintenance.sql`.

## What it is

A 20-year (240-month) maintenance and payment planner for a single flat, a
house or a whole apartment building. The user enters the work (component,
scope, price or quote, timing, repeat interval, payment months, allocation
rule) and the building (number of units, ownership shares, maintenance fund,
monthly contributions, contingency, annual cost growth). Up to three
alternative scenarios (Leið A–C) are compared side by side.

It is a worksheet, not an assessment: **nothing is inferred about the
building's condition from its age or location**, and no construction cost
is assumed. A component's status colour comes only from what the user entered.

## Calculation (lib/maintenance.ts)

- Money is whole ISK; percentages are stored in 1/10 000 of a percent;
  quantities with three decimals. All arithmetic on amounts is in integers
  (BigInt for products), and each event is rounded once, to the nearest króna.
- Event cost = unit price × quantity × (index now / index at price date, if
  both given) × (1 + VAT added) × (1 + contingency) × (1 + annual growth)^full
  years until the work starts. Low / expected / high unit prices give three
  scenarios; a missing bound uses the expected price.
- Timing: an explicit start month, or (opt-in) the end of the typical service
  life counted from installation or last replacement. A repair does not reset
  service life. A repeat interval repeats the work; without one it happens once.
- Allocation per project: equal, ownership shares, common-area shares, custom
  shares, selected units, or one unit (private work). Shares must total exactly
  100 %. Amounts are split with Hamilton's method (largest remainders, ties by
  unit order) so every split reconciles to the króna.
- Payments are spread over the project's payment months, again reconciling
  rows and columns exactly. The shared fund receives the monthly contribution
  at the start of each month and pays the fundable part of what falls due,
  apportioned across units; private (single-unit) work is never paid from the
  fund. Outputs: per-unit totals, fund draw, additional payments, required
  monthly saving (the highest running average), and a month-by-month table.
- Totals for 5, 10 and 20 years are rolling periods from this month; the
  reconciliation `sum(units) = 20-year total = payments + fund draw` is
  asserted on every forecast.
- Status: red = user confirmed a need; orange = user asks for inspection, or
  work / end of life within a year; yellow = planned or within five years;
  green = known life and nothing within five years, or condition good;
  grey = not enough information. Each component shows its reason.
- Shared work (scaffolding, site preparation, project management, disposal)
  has its own components so it is entered once per scenario; the planner
  refuses the same component + scope + action twice in one scenario.

## Service-life assumptions (lib/maintenance-assumptions.ts)

No open Icelandic table of component service lives was found (HMS and the
former Rannsóknastofa byggingariðnaðarins publish guidance, but no
machine-readable life table with stated ranges was located during this
programme; see docs/DATA_SOURCES.md). The planner therefore ships **general,
wide ranges labelled "Almenn forsenda Fasteignar, ekki staðfest íslensk
heimild"** for ~40 components. They:

- are shown next to the component with their basis and any note, and fill the
  minimum / typical / maximum fields only when the user clicks "Nota viðmið";
- never change a plan by themselves;
- can be replaced per component by an administrator in
  `core.maintenance_assumptions` (with `basis = 'verified'` and the source
  named when a real source is used). The database row wins over the default.

Costs are never assumed. The user enters prices, ranges or quotes ("Heimild
eða verktaki", "Vissa um kostnað: Tilboð liggur fyrir").

## Register prefill (database, optional)

With `DATABASE_URL` and a fastanúmer, `/vidhald` offers, each behind an
explicit button:

- **Units in the building** (same landnúmer + matshluti in
  `core.property_units`) with registered floor area, and ownership shares in
  proportion to area (four decimals, summing to exactly 100 %). Clearly
  labelled as an approximation: legal shares are in the eignaskiptayfirlýsing,
  which is not open data, and Kaupskrá only knows units sold since 2006.
- **Construction year** for the installation year, with the warning to use it
  only if the component is original.
- **Last replacement year** from `core.renovation_events`: only completed,
  non-partial records that are not rejected; building-scope records for the
  building, unit-scope records only for this unit (a kitchen in one flat never
  dates another flat); verified records win over newer unverified ones; only
  exact correspondences (glass ≠ window frames, painting ≠ roof covering).
- **Building cost index** (Hagstofa VIS13001) for the price month and the
  latest month, to bring an old quote to today's price level.

## Saved plans

Signed-in users can save, reopen, rename ("Vista breytingar"), copy ("Vista
sem nýja") and delete plans (`app.maintenance_plans`). The stored JSON keeps
the raw input strings so an unfinished worksheet reopens as it was left.
`parsePlanInputs` validates shape and size (≤ 3 scenarios, ≤ 50 projects,
≤ 100 units, bounded strings, known enum values; unknown fields dropped); the
database also limits the JSON to 256 kB and names to 80 characters, names are
unique per user and a user may keep at most 50 plans. Every query filters by
the session user's id; another user's plan id gives "not found".

## Tests

- `tests/maintenance.test.ts` (9): money parsing, service life, unknowns,
  index/VAT/reserve/growth with one rounding, rolling periods, every
  allocation rule, fund draws, seven-flat scenario, króna reconciliation grid.
- `tests/maintenance-scenarios.test.ts` (2): MASTER_PROMPT §13.5 seven-flat
  1966 building with three exterior approaches (synthetic amounts), shared
  scaffolding once, private kitchen outside the fund.
- `tests/maintenance-plans.test.ts` (6): plan round trip and validation, area
  shares, assumption labelling and overrides, index pair.
- `tests/db/maintenance.test.ts` (4): plan isolation between users, limits,
  register facts and renovation-year rules, assumption overrides, index.
- `tests/browser/maintenance.spec.ts`: planner in the browser (desktop and
  mobile) and saving a plan as a signed-in user.

## Limitations

- No verified Icelandic service-life or cost data; assumptions are labelled.
- Weather exposure, orientation and material are free text for the user's
  judgement; they do not change the numbers.
- Ownership shares from area are an approximation; garages and storage in the
  same matshluti are listed and must be removed by hand if they do not share
  the cost.
- No admin editing page for the assumptions yet (table and override logic
  exist; edit with SQL until a page is added).
- No document upload for inspection reports or quotes.
