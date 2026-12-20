# Implementation plan

The phases of MASTER_PROMPT.md §26 mapped to this repository. Status per
feature lives in docs/PROGRESS.md (authoritative); this file is the order of
work and the reasoning behind it. Updated 2026-12-20.

## Architecture in one paragraph

Two data paths run side by side (D1, D6). The original file-snapshot site
(ARCHITECTURE.md) keeps serving public pages from gzip snapshots built daily.
The new PostgreSQL + PostGIS database (schemas raw, staging, core, analytics,
app, ops) is filled by a TypeScript worker on systemd timers
(`scripts/worker.ts`, D2) and read by the website through the restricted
`fasteign_web` role. Pages move to the database feature by feature and must
work without `DATABASE_URL` (D13).

## Order of work

| Phase | Theme                         | State 2026-12-20                                                                                                                                                            |
| ----- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | Audit                         | Done                                                                                                                                                                        |
| 1     | Data foundation               | Done: migrations, job framework, HMS Kaupskrá + Staðfangaskrá, matching, quality checks, reconciliation; running on the server since 2026-12-20                             |
| 2     | Historical collection         | Listings history, sale confirmation, renovation extraction, Hagstofa indices, server timers. Open: licensed listing source, Hagstofa from server                            |
| 3     | Valuation                     | Comparable sales with index time adjustment and backtests. Open: interactive comparable exclusion on the DB path, valuation history table                                   |
| 4     | Monitoring                    | Watchlists, notification generation, outbox, digests. Open: real SMTP (needs approval), saved-search watches over DB listings                                               |
| 5     | Renovation intelligence       | Extractor + storage + verification fields. Open: a source with descriptions, admin verification UI                                                                          |
| 6     | Maintenance                   | Planner, saved plans, register prefill, labelled assumptions (docs/MAINTENANCE_MODEL.md). Admin assumption page done. Open: document uploads                                |
| 7     | Building history              | Own-source timeline + archive search links (D11). Archive harvesting is restricted                                                                                          |
| 8     | Analytics, search, comparison | File-based analytics and comparison; DB listing statistics (/markadur) and signed-in listing search (/auglysingar) done. Open: valuation/renovation filters, saved searches |
| 9     | Administration                | Overview, sources, runs, quality, review queue, users, settings, maintenance assumptions, password reset links                                                              |
| 10    | Final verification            | Unit, DB, browser tests and builds run each session; security review of every new route                                                                                     |

## Rules that shape the plan

- One unavailable source never blocks other work; every blocked integration
  has a manual import or a documented alternative.
- Collection first: anything that accumulates history (listings, register
  versions, indices) is deployed before features that only read it.
- Migrations are append-only; parallel work reserves migration numbers in
  advance.
- No deploy, server change, real email or paid service without the owner's
  approval (AGENTS.md).

## Next steps

See docs/NEXT_SESSION.md for the exact continuation list.
