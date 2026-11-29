#!/usr/bin/env bash
# Runs on the server as root, daily from fasteign-refresh.timer: fetches the
# official data, then rebuilds and switches the site. If ingestion fails or its
# guards reject the new data, nothing is rebuilt and the site keeps the
# previous data. Extra arguments go to ingestion, for example after checking
# HMS by hand:
#
#   /opt/fasteign/deploy/refresh.sh --allow-mass-removal
set -euo pipefail
cd /opt/fasteign

if [ "${1:-}" = --locked ]; then
  shift # called from install.sh, which already holds the lock
else
  exec 9>/run/lock/fasteign.lock
  flock 9
fi

# The observation state must exist: a missing file stops the run instead of
# silently starting a new baseline (seeded once by deploy/seed-state.sh).
sudo -H -u fasteign env FASTEIGN_ENV=production FASTEIGN_REQUIRE_STATE=1 \
  npm run ingest -- "$@"
bash deploy/build-switch.sh
