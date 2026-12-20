#!/usr/bin/env bash
# Sends the background worker's code to /opt/fasteign-worker on the server and
# installs its dependencies there. Run on your PC, from Git Bash:
#
#   deploy/worker/push-worker.sh root@SERVER
#
# Sent: package files, tsconfig.json, lib/, scripts/, db/ and deploy/worker/
# as they are in the working tree, new files included (git-ignored files are
# not). The website in /opt/fasteign is not touched. Running jobs keep the code
# they started with; the next run uses the new code.
set -euo pipefail
SERVER="${1:?usage: deploy/worker/push-worker.sh root@SERVER}"
cd "$(dirname "$0")/../.."
PATHS=(package.json package-lock.json tsconfig.json lib scripts db deploy/worker)

# A throwaway index captures untracked files too and stores LF line endings.
idx="$(mktemp)"
trap 'rm -f "$idx"' EXIT
GIT_INDEX_FILE="$idx" git read-tree --empty
GIT_INDEX_FILE="$idx" git -c core.safecrlf=false add -- "${PATHS[@]}"
TREE="$(GIT_INDEX_FILE="$idx" git write-tree)"
VERSION="$(git rev-parse --short HEAD) + working tree, sent $(date -u +%Y-%m-%dT%H:%MZ)"
echo "sending worker ($VERSION) to $SERVER"

# shellcheck disable=SC2086
git -c core.autocrlf=false archive --format=tar "$TREE" | ssh ${SSH_OPTS:-} "$SERVER" "
  set -e
  id fasteign >/dev/null
  mkdir -p /opt/fasteign-worker && chown fasteign:fasteign /opt/fasteign-worker
  cd /opt/fasteign-worker
  old=\$(sha256sum package-lock.json 2>/dev/null | cut -d' ' -f1 || true)
  rm -rf lib scripts db deploy
  sudo -H -u fasteign tar -x -m -f - -C /opt/fasteign-worker
  echo '$VERSION' > VERSION
  if [ ! -d node_modules ] || [ \"\$old\" != \"\$(sha256sum package-lock.json | cut -d' ' -f1)\" ]; then
    echo 'installing dependencies'
    sudo -H -u fasteign env PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund --ignore-scripts --loglevel=error
  fi
"
echo "done: worker code on $SERVER; first time: ssh $SERVER bash /opt/fasteign-worker/deploy/worker/install-worker.sh"
