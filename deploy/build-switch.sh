#!/usr/bin/env bash
# Runs on the server as root. Builds the site into the build folder that is not
# live (.next-a or .next-b), then restarts the site on it. A failed build leaves
# the live site untouched, and a new build that does not answer is switched back.
set -euo pipefail
cd /opt/fasteign

live="$(sed -n 's/^FASTEIGN_DIST_DIR=//p' .dist.env 2>/dev/null || true)"
if [ "$live" = .next-a ]; then next=.next-b; else next=.next-a; fi
echo "building into $next (live: ${live:-none})"
sudo -H -u fasteign env FASTEIGN_ENV=production FASTEIGN_DIST_DIR="$next" npm run build

echo "FASTEIGN_DIST_DIR=$next" >.dist.env
systemctl restart fasteign-web
for _ in $(seq 1 45); do
  if curl -fs -o /dev/null --max-time 5 http://127.0.0.1:3001/; then
    echo "site is answering from $next"
    exit 0
  fi
  sleep 1
done

echo "the new build does not answer" >&2
if [ -n "$live" ]; then
  echo "switching back to $live" >&2
  echo "FASTEIGN_DIST_DIR=$live" >.dist.env
  systemctl restart fasteign-web
fi
exit 1
