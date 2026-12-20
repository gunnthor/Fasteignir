#!/usr/bin/env bash
# Entry point for fasteign-worker@<schedule>.service.
set -euo pipefail
cd "$(dirname "$0")/../.."
worker() { node --import tsx scripts/worker.ts "$@"; }
case "${1:?schedule}" in
  every_3h | daily | weekly | monthly) worker run-scheduled "$1" ;;
  # Every 15 minutes: retries with backoff, then jobs requested from the admin
  # UI. A failed retry must not hold back the requests ("Keyra núna").
  maintenance) rc=0; worker retry-failed || rc=$?; worker process-requests || rc=$?; exit "$rc" ;;
  *) echo "unknown schedule: $1" >&2; exit 2 ;;
esac
