# Hetzner deployment of the database and worker

The website runs on the shared Hetzner server as before (docs/DEPLOY.md,
`/opt/fasteign`). The database and background worker were installed next to
it on **2026-12-20**, with the owner's approval. Later the same day, also
approved, the current working tree was deployed to the website and connected
to the database through the restricted `fasteign_web` role (see "Website
connection" below).

## What runs where

| Part                             | Location                                                                                        | Notes                                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL 16.16 + PostGIS 3.4.2 | Ubuntu packages, cluster `16/main`, `127.0.0.1:55432` and `[::1]:55432` only                    | settings in `/etc/postgresql/16/main/conf.d/fasteign.conf`; memory cap in `/etc/systemd/system/postgresql@16-main.service.d/fasteign.conf` (MemoryHigh 700M, MemoryMax 1G, 1 CPU) |
| Worker code                      | `/opt/fasteign-worker` (owner `fasteign`)                                                       | sent by `deploy/worker/push-worker.sh`; its own `node_modules`                                                                                                                    |
| Secrets                          | `/opt/fasteign-worker/.env.db` (root, 600), `.env.worker` and `.env.web` (fasteign, 600)        | generated on the server by the installer, never in Git                                                                                                                            |
| Timers                           | `fasteign-worker-{every_3h,daily,weekly,monthly,maintenance}.timer`, `fasteign-db-backup.timer` | `systemctl list-timers 'fasteign-*'`                                                                                                                                              |
| Backups                          | `/opt/fasteign-worker/backups`                                                                  | nightly 03:35; 7 daily, 4 weekly, 6 monthly                                                                                                                                       |

Why not Docker: the server had no Docker, and installing it on a server shared
with CS2 Analytics would add a daemon and firewall rules. Ubuntu's PostgreSQL
is lighter and gets security updates with the rest of the system (D12).
Docker Compose is still used for local development.

## Resource use (measured 2026-12-20)

- Database on disk: 1,9 GB after the first full load (raw versions, staging,
  core and indexes); compressed dump 79 MB.
- Worker: the first full Kaupskrá load peaks at ~730 MB of JavaScript heap; the
  unit sets `--max-old-space-size=1024` and `MemoryMax=1536M`, Nice 10, idle
  I/O. Server memory in use rose from ~1,5 GB to ~2,4 GB during that minute.
  Later loads are smaller (only changes).
- Both websites answered normally (≈0,1 s) during the imports.
- Website process: daily memory peaks of 450–590 MB before the database
  connection; 763 MB peak after 35 browser tests ran against the connected
  site, about 470 MB afterwards. Five idle pool connections as
  `fasteign-web`.

## Updating the worker

From Git Bash on the PC, in the project folder:

```bash
deploy/worker/push-worker.sh root@2.29.204.202
```

It sends package files, `tsconfig.json`, `lib/`, `scripts/`, `db/` and
`deploy/worker/` from the working tree (new files included), runs `npm ci` only
when `package-lock.json` changed, and leaves the website alone. Then, when
migrations or unit files changed:

```bash
ssh root@2.29.204.202 bash /opt/fasteign-worker/deploy/worker/install-worker.sh
```

The installer is idempotent: it keeps passwords and data, applies new
migrations, reinstalls the units, and restarts PostgreSQL only if its settings
changed.

## Website connection (done 2026-12-20)

`/opt/fasteign/.env.web` (fasteign, 600) is a copy of the installer's
`.env.web`: `DATABASE_URL` for the `fasteign_web` role. `fasteign-web.service`
reads it if it exists and also sets `DATABASE_APP_NAME=fasteign-web` and a
15 s statement timeout. `deploy/push.sh` leaves the file alone. The build
itself runs without `DATABASE_URL` (deploy/build-switch.sh), which is why
pages that use the database must render per request (D13).

Done on 2026-12-20:

```bash
ssh root@2.29.204.202 'install -o fasteign -g fasteign -m 600 /opt/fasteign-worker/.env.web /opt/fasteign/.env.web'
deploy/push.sh root@2.29.204.202   # working tree 0cd53d0 + uncommitted changes
```

The first push failed at the build (D13), and the live site stayed on its old
build. The second push built and switched to `.next-a`.

Since 2026-12-21 the server has Hagstofa indices (see below), so valuations
are time-adjusted and "Saga hússins" shows prices in today's money. No
listings are collected, so the property page says so instead of showing an
advertisement history.

On 2026-12-20 an administrator invitation for the owner was created this way
(valid until 2026-12-27; no account exists until it is accepted). To invite
someone (prints a one-time link; no email is sent):

```bash
ssh root@2.29.204.202 "cd /opt/fasteign-worker && sudo -u fasteign bash -c 'set -a; . ./.env.worker; set +a; FASTEIGN_SITE_URL=https://fasteign.gunnthor.is node --import tsx scripts/worker.ts invite <email> --admin'"
```

## Rollback

Website, database connection only (the site goes back to file-only mode:
no accounts, no database sections):

```bash
rm /opt/fasteign/.env.web && systemctl restart fasteign-web
```

Website, previous code: until the next daily refresh (06:20 UTC) overwrites
it, the pre-deployment build is still in `.next-b`:

```bash
systemctl stop fasteign-refresh.timer   # otherwise 06:20 rebuilds the new code
echo FASTEIGN_DIST_DIR=.next-b > /opt/fasteign/.dist.env && systemctl restart fasteign-web
```

After that, redeploy the wanted code with `deploy/push.sh` and start the timer
again.

Database and worker:

```bash
systemctl disable --now 'fasteign-worker-*.timer' fasteign-db-backup.timer
systemctl stop postgresql@16-main   # data stays in /var/lib/postgresql/16/main
```

Removing it entirely (`apt purge postgresql-16 postgresql-16-postgis-3`,
deleting `/var/lib/postgresql` and `/opt/fasteign-worker`) destroys the
collected history; take a backup copy first.

## Hagstofa

On 2026-12-20 Hagstofa (`*.hagstofa.is`) timed out from the server and
`hagstofa_indices` was disabled. On 2026-12-21 14:20 UTC it answered over IPv4
(IPv6 has no route), so the job was enabled
(`UPDATE ops.job_definitions SET enabled = true WHERE job_name =
'hagstofa_indices'`) and run once: 2 222 values in six series (CPI and house
prices to 2026-11, construction cost to 2026-12). `valuations_refresh` then
produced model `comparables-v1-index`. The monthly timer (1st and 15th) keeps
it current.

## Security

- PostgreSQL listens on localhost only; the firewall (ufw: 22, 80, 443) is unchanged.
- The owner role `fasteign` and the website role `fasteign_web` are not
  superusers and cannot create databases; extensions were created by `postgres`.
- Vísir is on since 2026-12-21 14:51 UTC (owner's decision, D27):
  `LISTINGS_VISIR=1` and `LISTINGS_VISIR_PRODUCTION=1` in `.env.worker`
  (backup `.env.worker.bak-*`). Remove both lines to stop it; `listings_sync`
  then reports "skipped". The snapshot timer `fasteign-listings` stays off.
- No email is sent: no users exist, and live email needs `NOTIFY_EMAIL_LIVE=1`,
  a Resend key, `NOTIFY_FROM` and the admin setting.

## Cost

No new paid service. Off-site backup copies are not configured (needs a
destination the owner chooses).
