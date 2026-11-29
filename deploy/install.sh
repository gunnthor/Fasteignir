#!/usr/bin/env bash
# Runs on the server as root, after deploy/push.sh has unpacked the code in
# /opt/fasteign. Safe to run again: it only changes what is out of date.
set -euo pipefail
cd /opt/fasteign

# Swap: the 4 GB server also runs CS2 Analytics; ingestion and builds peak briefly.
if ! swapon --show=NAME --noheadings | grep -q .; then
  echo "adding a 2 GB swap file"
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

# Dependencies, only when the lock file changed: npm ci replaces node_modules,
# which the running site loads from.
sum="$(sha256sum package-lock.json | cut -d' ' -f1)"
if [ "$(cat node_modules/.installed-lock 2>/dev/null)" != "$sum" ]; then
  sudo -H -u fasteign npm ci --no-audit --no-fund
  echo "$sum" | sudo -u fasteign tee node_modules/.installed-lock >/dev/null
fi

# Services and timers. The listings timer is installed but not enabled; see
# docs/DEPLOY.md before enabling it.
cp deploy/fasteign-web.service deploy/fasteign-refresh.service deploy/fasteign-refresh.timer \
  deploy/fasteign-listings.service deploy/fasteign-listings.timer /etc/systemd/system/

# Caddy. CS2 Analytics' deploy replaces /etc/caddy/Caddyfile with its own site,
# so Caddy loads main.caddy, which imports that file and /etc/caddy/sites/*.caddy.
mkdir -p /etc/caddy/sites /etc/systemd/system/caddy.service.d
cp deploy/caddy-main.caddy /etc/caddy/main.caddy
cp deploy/caddy-sites.conf /etc/systemd/system/caddy.service.d/sites.conf
cp deploy/fasteign.caddy /etc/caddy/sites/fasteign.caddy
caddy validate --adapter caddyfile --config /etc/caddy/main.caddy >/dev/null 2>&1 ||
  { caddy validate --adapter caddyfile --config /etc/caddy/main.caddy; exit 1; }

systemctl daemon-reload
systemctl enable --quiet fasteign-web fasteign-refresh.timer
systemctl start fasteign-refresh.timer
systemctl reload caddy

if [ -s data/processed/sales.json.gz ]; then
  bash deploy/build-switch.sh
elif [ -s data/state/observations.tsv ]; then
  echo "first deployment: fetching the official data before the first build (a few minutes)"
  bash deploy/refresh.sh --locked
else
  echo "no observation state yet: run deploy/seed-state.sh first (docs/DEPLOY.md)" >&2
  exit 1
fi
