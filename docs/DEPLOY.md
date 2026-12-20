# Deploying to the Hetzner server

Fasteign runs on the same Hetzner server as CS2 Analytics (`cs.gunnthor.is`; Ubuntu
24.04, 2 vCPU, 4 GB, Helsinki, `2.29.204.202` / `2a01:4f9:c015:e61a::1`). Caddy handles
HTTPS and systemd runs the site and a daily data refresh. The files are in `deploy/`.
Set up on 29 November 2026, replacing Vercel.

## How it fits together

- `/opt/fasteign` holds the code, `node_modules`, two build folders (`.next-a`,
  `.next-b`) and `data/` (official data, observation state, listings). The site reads
  `data/` relative to its working directory, so the data lives there too.
- `fasteign-web.service` runs `next start` on `127.0.0.1:3001` (CS2 uses 3000) as the
  `fasteign` user. `FASTEIGN_ENV=production` refuses fixtures, the development store and
  unlicensed listing sources, as `VERCEL_ENV=production` did on Vercel.
- `fasteign-refresh.timer` (daily, 06:20 UTC) runs `deploy/refresh.sh`: `npm run ingest`,
  then `deploy/build-switch.sh`. If ingestion fails or its guards reject the new data,
  nothing is rebuilt and the site keeps the previous data.
- `deploy/build-switch.sh` builds into the folder that is not live, then restarts the
  site on it, which takes a few seconds. A failed build leaves the live site alone, and a
  build that does not answer is switched back.
- Caddy: CS2's deploy replaces `/etc/caddy/Caddyfile` with its own site. A systemd drop-in
  (`deploy/caddy-sites.conf`) makes Caddy load `/etc/caddy/main.caddy` instead, which
  imports that file and `/etc/caddy/sites/*.caddy`. Fasteign's site is
  `/etc/caddy/sites/fasteign.caddy`. It sets no `X-Frame-Options`, because `/embed` is
  meant to be shown in iframes.
- A 2 GB swap file covers the short memory peaks of ingestion and builds.
- GitHub Actions (`.github/workflows/refresh.yml`) still tests every push and checks fresh
  official data daily. It also keeps a copy of the observation state on the
  `ingest-state` branch. It no longer deploys anything.

## Updating

From Git Bash on your PC, in the project folder:

```bash
deploy/push.sh root@2.29.204.202
```

It sends the working tree as it is now: uncommitted changes and new files included,
git-ignored files and the root `*_PROMPT.md` files not. It runs `npm ci` only when
`package-lock.json` changed, then builds and switches. It refuses while a data refresh
is running. `/opt/fasteign/.env.web` (the website's database connection, see
docs/HETZNER_DEPLOYMENT.md) is left alone.

The first SSH connection from a PC asks you to confirm the host key. The server's
ED25519 fingerprint is `SHA256:/2pKDNhB13L+XVX1DULdDBbWw27KShJ7KfZonLPe91I`.

## First setup (done on 29 November 2026)

1. DNS first. gunnthor.is is in Vercel DNS: add `A fasteign 2.29.204.202` and
   `AAAA fasteign 2a01:4f9:c015:e61a::1`. Without them the name falls through to
   Vercel's `*` wildcard. Caddy tries for a certificate as soon as step 3 installs the
   site; if DNS does not point here yet, each failure counts towards Let's Encrypt's
   limit of 5 failed authorizations per hour. That limit blocked the certificate for
   about 15 minutes on 29 November 2026.
2. `deploy/seed-state.sh root@SERVER` copies the observation state (when each sale was
   first seen) from the `ingest-state` branch, so `/nyskrad` keeps its history. It
   refuses if the server already has state and checks the copied files' checksums.
3. `deploy/push.sh root@SERVER` creates the `fasteign` user, the swap file, the services
   and the Caddy configuration. On the first run it also fetches the official data
   before the first build.

Caddy 2.6.2 from Ubuntu's archive can no longer use its ZeroSSL fallback
(`caddy_legacy_user_removed`), so Let's Encrypt is the only working issuer. Renewals
work; a newer Caddy from Caddy's own apt repository would restore the fallback.

## Listings (`/eignaleit`)

`fasteign-listings.timer` is installed but not enabled, so `/eignaleit` shows its empty
state. Nobody has reviewed fasteignir.visir.is's terms for reusing listing text, prices
and hot-linked photos yet. After that review:

```bash
systemctl enable --now fasteign-listings.timer   # daily at 03:10 UTC
systemctl start fasteign-listings                # or once, now (about an hour the first time)
```

The site reloads the listings file by itself; no rebuild is needed.

## Day to day

- Logs: `journalctl -u fasteign-web -f`, `journalctl -u fasteign-refresh`,
  `journalctl -u fasteign-listings`, `journalctl -u caddy`.
- Refresh now: `systemctl start fasteign-refresh`. With ingestion options, for example
  after checking HMS by hand: `/opt/fasteign/deploy/refresh.sh --allow-mass-removal`.
- What is live: `cat /opt/fasteign/VERSION /opt/fasteign/.dist.env`.
- Timers: `systemctl list-timers 'fasteign-*'`.

## Backups

`data/state` is the only data that cannot be fetched again. CI's daily copy on the
`ingest-state` branch is the off-server copy. CI makes its own observations at about the
same time, so the copy is close to the server's but not identical. To rebuild a server,
run steps 1 and 2 above on an empty one.
