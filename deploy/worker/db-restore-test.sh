#!/usr/bin/env bash
# Restores a backup into a scratch database (fasteign_restore_test), compares
# row counts of key tables with the live database and drops the scratch
# database again. Never touches the live database. On the server run as root
# (it uses the postgres superuser); locally it uses the fasteign-db container.
#   deploy/worker/db-restore-test.sh [backups/fasteign-<stamp>.dump]
set -euo pipefail
home="${FASTEIGN_HOME:-$(cd "$(dirname "$0")/../.." && pwd)}"
file="${1:-$(ls -1 "$home"/backups/fasteign-*.dump | sort | tail -1)}"
live="${FASTEIGN_DB_NAME:-fasteign}"
scratch=fasteign_restore_test
if command -v docker >/dev/null && docker container inspect fasteign-db >/dev/null 2>&1; then
  as_admin() { docker exec -i fasteign-db "$1" -U "${FASTEIGN_DB_OWNER:-fasteign}" "${@:2}"; }
else
  as_admin() { sudo -u postgres "$1" -p "${FASTEIGN_DB_PORT:-55432}" "${@:2}"; }
fi
psql_() { as_admin psql -v ON_ERROR_STOP=1 -At "$@"; }
(cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256")
psql_ -d postgres -c "DROP DATABASE IF EXISTS $scratch WITH (FORCE)" -c "CREATE DATABASE $scratch"
# Read through stdin, so the postgres user needs no access to the backup folder.
as_admin pg_restore -d "$scratch" --no-owner --exit-on-error <"$file"
fail=0
for t in ops.schema_migrations core.addresses core.property_units core.transactions core.listings core.index_values ops.job_runs; do
  a="$(psql_ -d "$scratch" -c "SELECT count(*) FROM $t")"
  b="$(psql_ -d "$live" -c "SELECT count(*) FROM $t")"
  echo "$t restored=$a live=$b"
  # The live database may have moved on since the dump; it must not have fewer
  # rows. Tables still empty on a new installation are allowed to be empty.
  [ "$a" -le "$b" ] || fail=1
  [ "$a" -gt 0 ] || [ "$b" = 0 ] || fail=1
done
psql_ -d postgres -c "DROP DATABASE $scratch"
[ "$fail" = 0 ] && echo "restore test passed: $(basename "$file")" || { echo "restore test FAILED: $(basename "$file")" >&2; exit 1; }
