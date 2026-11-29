#!/usr/bin/env bash
# Once, before the first deployment: copies the observation state (when each
# sale was first seen) from the ingest-state branch to the server, so
# /nyskrad keeps its history. Refuses if the server already has state. Run on
# your PC, from Git Bash, in the project folder:
#
#   deploy/seed-state.sh root@SERVER
set -euo pipefail

SERVER="${1:?usage: deploy/seed-state.sh root@SERVER}"
cd "$(dirname "$0")/.."

git fetch --quiet --no-tags origin ingest-state
SHA="$(git rev-parse FETCH_HEAD)"
SUMS="$(for f in observations.tsv runs.json; do
  printf '%s  %s\n' "$(git cat-file blob "FETCH_HEAD:$f" | sha256sum | cut -d' ' -f1)" "$f"
done)"
echo "sending observation state $SHA to $SERVER"

# core.autocrlf=false: the exact bytes (a Windows checkout would add CRLF, which
# ingestion rejects); the checksums below confirm it.
# shellcheck disable=SC2086
git -c core.autocrlf=false archive --format=tar FETCH_HEAD observations.tsv runs.json | ssh ${SSH_OPTS:-} "$SERVER" "
  set -e
  id fasteign >/dev/null 2>&1 ||
    useradd --system --create-home --home-dir /var/lib/fasteign --shell /usr/sbin/nologin fasteign
  mkdir -p /opt/fasteign/data/state
  if [ -s /opt/fasteign/data/state/observations.tsv ]; then
    echo 'the server already has observation state; nothing replaced' >&2
    exit 1
  fi
  tar -x -f - -C /opt/fasteign/data/state
  cd /opt/fasteign/data/state
  printf '%s\n' '$SUMS' | sha256sum --check --quiet
  echo '$SHA' > .base
  chown -R fasteign:fasteign /opt/fasteign
  wc -l /opt/fasteign/data/state/observations.tsv
"
