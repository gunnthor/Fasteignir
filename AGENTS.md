<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Project notes

- Status and handover: docs/PROGRESS.md (authoritative), docs/NEXT_SESSION.md,
  decisions in docs/DECISIONS.md. Spec: MASTER_PROMPT.md.
- Two data paths: the file snapshot site (ARCHITECTURE.md) and the optional
  PostgreSQL database + worker (docs/DATABASE_SCHEMA.md, docs/ETL_PIPELINES.md).
  Database features must degrade gracefully when `DATABASE_URL` is unset.
- Migrations in db/migrations are append-only; never edit an applied one.
- The site uses the restricted `fasteign_web` role; private rows always filter
  by the session user id; admin pages and actions call `requireAdmin()`.
- All user-facing text is Icelandic with Icelandic number formatting (lib/format.ts).
- Never fetch from sources classified RESTRICTED in docs/DATA_SOURCES.md; never
  send real email, deploy, or touch the Hetzner server without the owner's approval.
- Tests: `npm test`, `npm run test:db`, browser tests per docs/TESTING.md.
  Run Prettier only on files you changed (CRLF checkout).
