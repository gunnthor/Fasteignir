#!/usr/bin/env bash
# One-time setup of the database and background worker on the server
# (docs/HETZNER_DEPLOYMENT.md). Run as root from /opt/fasteign-worker after
# deploy/worker/push-worker.sh has sent the code. Safe to run again: existing
# roles, passwords and data are kept.
#
# PostgreSQL 16 + PostGIS come from Ubuntu's archive (no Docker on this
# server). The database listens on localhost:55432 only. The website in
# /opt/fasteign is not touched; to connect it later, copy .env.web there.
# Vísir stays off unless LISTINGS_VISIR=1 and LISTINGS_VISIR_PRODUCTION=1 are
# added to .env.worker.
set -euo pipefail
cd "$(dirname "$0")/../.."
HERE="$(pwd)"
PGV=16
PORT=55432
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
id fasteign >/dev/null

# 1. Packages.
if ! dpkg -s "postgresql-$PGV" "postgresql-$PGV-postgis-3" >/dev/null 2>&1; then
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends \
    "postgresql-$PGV" "postgresql-$PGV-postgis-3"
fi

# 2. Settings sized for a 2 vCPU / 4 GB server shared with CS2 Analytics.
#    PostgreSQL is restarted only when they change.
before="$(cat "/etc/postgresql/$PGV/main/postgresql.conf" "/etc/postgresql/$PGV/main/conf.d/"*.conf \
  "/etc/systemd/system/postgresql@$PGV-main.service.d/"*.conf 2>/dev/null | sha256sum)"
pg_conftool "$PGV" main set port "$PORT"
pg_conftool "$PGV" main set listen_addresses localhost
cat >"/etc/postgresql/$PGV/main/conf.d/fasteign.conf" <<CONF
# Fasteign (deploy/worker/install-worker.sh)
shared_buffers = 128MB
work_mem = 16MB
maintenance_work_mem = 128MB
effective_cache_size = 512MB
max_connections = 40
timezone = 'UTC'
log_min_duration_statement = 2000
idle_in_transaction_session_timeout = 600000
CONF
mkdir -p "/etc/systemd/system/postgresql@$PGV-main.service.d"
cat >"/etc/systemd/system/postgresql@$PGV-main.service.d/fasteign.conf" <<UNIT
# Fasteign: keep the database from crowding out CS2 Analytics.
[Service]
MemoryHigh=700M
MemoryMax=1G
CPUQuota=100%
UNIT
after="$(cat "/etc/postgresql/$PGV/main/postgresql.conf" "/etc/postgresql/$PGV/main/conf.d/"*.conf \
  "/etc/systemd/system/postgresql@$PGV-main.service.d/"*.conf 2>/dev/null | sha256sum)"
systemctl daemon-reload
[ "$before" = "$after" ] || systemctl restart "postgresql@$PGV-main"
for _ in $(seq 30); do pg_isready -q -h localhost -p "$PORT" && break; sleep 1; done

# 3. Secrets, generated once (root-only .env.db; the worker's and the
#    website's connection strings readable by fasteign only).
umask 077
if [ ! -s .env.db ]; then
  printf 'FASTEIGN_DB_PASSWORD=%s\nFASTEIGN_WEB_PASSWORD=%s\n' \
    "$(openssl rand -base64 30 | tr -d '/+=')" "$(openssl rand -base64 30 | tr -d '/+=')" >.env.db
fi
set -a; . ./.env.db; set +a
[ -s .env.worker ] || printf 'DATABASE_URL=postgres://fasteign:%s@127.0.0.1:%s/fasteign\n' "$FASTEIGN_DB_PASSWORD" "$PORT" >.env.worker
[ -s .env.web ] || printf 'DATABASE_URL=postgres://fasteign_web:%s@127.0.0.1:%s/fasteign\n' "$FASTEIGN_WEB_PASSWORD" "$PORT" >.env.web
chown fasteign:fasteign .env.worker .env.web
chmod 600 .env.db .env.worker .env.web
umask 022

# 4. Roles, database and extensions (the owner is not a superuser).
sudo -u postgres --preserve-env=FASTEIGN_DB_PASSWORD,FASTEIGN_WEB_PASSWORD \
  psql -p "$PORT" -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv owner_pw FASTEIGN_DB_PASSWORD
\getenv web_pw FASTEIGN_WEB_PASSWORD
SELECT format('CREATE ROLE fasteign LOGIN PASSWORD %L', :'owner_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign') \gexec
SELECT format('CREATE ROLE fasteign_web LOGIN PASSWORD %L', :'web_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') \gexec
SELECT 'CREATE DATABASE fasteign OWNER fasteign'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'fasteign') \gexec
\c fasteign
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
SQL

# 5. Schema.
mkdir -p backups data && chown fasteign:fasteign backups data && chmod 700 backups
sudo -u fasteign bash -c 'set -a; . ./.env.worker; set +a; node --import tsx scripts/worker.ts migrate'

# 6. Schedules.
cp deploy/worker/fasteign-worker@.service deploy/worker/fasteign-worker-*.timer \
  deploy/worker/fasteign-db-backup.service deploy/worker/fasteign-db-backup.timer /etc/systemd/system/
systemctl daemon-reload
for t in every_3h daily weekly monthly maintenance; do systemctl enable --now "fasteign-worker-$t.timer"; done
systemctl enable --now fasteign-db-backup.timer
echo "worker installed in $HERE"
echo "first imports: cd $HERE && sudo -u fasteign bash -c 'set -a; . ./.env.worker; set +a; node --import tsx scripts/worker.ts run hms_stadfangaskra_import'"
