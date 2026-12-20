#!/usr/bin/env bash
# Nightly logical backup of the fasteign database (custom format), verified by
# listing its contents. Keeps 7 daily, 4 weekly (Sunday) and 6 monthly (1st)
# dumps in $FASTEIGN_HOME/backups. On the server it runs as fasteign with
# DATABASE_URL from .env.worker; locally it uses the fasteign-db container.
# Copying backups off the server is a separate, owner-approved step.
set -euo pipefail
dir="${FASTEIGN_HOME:-$(cd "$(dirname "$0")/../.." && pwd)}/backups"
mkdir -p "$dir"
stamp="$(date -u +%Y-%m-%dT%H%MZ)"
file="fasteign-$stamp.dump"
if command -v docker >/dev/null && docker container inspect fasteign-db >/dev/null 2>&1; then
  docker exec fasteign-db pg_dump -U "${FASTEIGN_DB_OWNER:-fasteign}" -d "${FASTEIGN_DB_NAME:-fasteign}" \
    --format=custom --compress=6 >"$dir/$file.part"
else
  pg_dump --dbname="${DATABASE_URL:?DATABASE_URL is not set}" --format=custom --compress=6 --file="$dir/$file.part"
fi
mv "$dir/$file.part" "$dir/$file"
# A dump that cannot be listed is not a backup.
pg_list() { if command -v pg_restore >/dev/null; then pg_restore --list; else docker exec -i fasteign-db pg_restore --list; fi; }
pg_list <"$dir/$file" >/dev/null
(cd "$dir" && sha256sum "$file" >"$file.sha256")
echo "backup $file $(du -h "$dir/$file" | cut -f1)"

# Retention.
cd "$dir"
keep=$(
  ls -1 fasteign-*.dump | sort -r | head -7
  for f in $(ls -1 fasteign-*.dump | sort -r); do
    d="${f#fasteign-}"; d="${d%%T*}"
    [ "$(date -u -d "$d" +%u)" = 7 ] && echo "$f"
  done | head -4
  { ls -1 fasteign-*-01T*.dump 2>/dev/null || true; } | sort -r | head -6
)
for f in fasteign-*.dump; do
  grep -qxF "$f" <<<"$keep" || rm -f "$f" "$f.sha256"
done
