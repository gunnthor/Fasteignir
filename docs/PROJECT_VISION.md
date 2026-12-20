# Project vision

Fasteign (fasteign.gunnthor.is) is a private, non-commercial research
platform for Icelandic residential property, used by the owner, family and
close friends. Full specification: MASTER_PROMPT.md.

## Purpose

Help a small group make better decisions about buying, owning and
maintaining homes, by combining official register data, observed listings and
their own private records — with every figure traceable to its source.

## Principles

1. **Data first.** Reliable, repeatable collection matters more than features:
   history that is not collected today cannot be recovered later. Imports are
   idempotent, incremental, versioned and reconciled (docs/ETL_PIPELINES.md).
2. **Honest numbers.** Estimates show their method, inputs, sample size and
   uncertainty. Missing information is shown as unknown, never as zero or
   "no". Assumptions are labelled as assumptions. Asking prices are never
   mixed with registered sale prices. Nothing is presented as a certified
   valuation or a guaranteed opportunity.
3. **Respect sources and people.** Prefer official open data; do not bypass
   restrictions; do not republish advertisement text or photographs; no
   profiles of residents; private records stay private to their user.
4. **Cheap and simple to run.** One Hetzner server already paid for,
   PostgreSQL, a TypeScript worker on systemd timers, no paid APIs by default,
   manageable by one person with a SQL/ETL background.
5. **Icelandic first.** All user-facing text in natural Icelandic with
   Icelandic number and date formatting.

## Features (see docs/PROGRESS.md for status)

Verðmat (comparable-sales valuation with backtests), Vöktun (watchlists and
notifications), Viðhaldsskuld (maintenance planner), Framkvæmdasaga
(renovation extraction), Saga hússins (building timeline), listing and price
history, comparable analysis, search, market analytics, Mínar eignir,
comparison, and an administration dashboard for the data pipelines.

## Non-goals

Commercial use, advertising, public sign-up, redistribution of collected
data, and any scraping of sources classified RESTRICTED in
docs/DATA_SOURCES.md.
