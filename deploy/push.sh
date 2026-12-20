#!/usr/bin/env bash
# Sends the code to the Hetzner server over SSH, builds it there and switches
# the site to the new build (docs/DEPLOY.md). Run on your PC, from Git Bash, in
# the project folder:
#
#   deploy/push.sh root@SERVER
#
# Sent: the working tree as it is now, uncommitted changes and new files
# included; git-ignored files and the root *_PROMPT.md files are not. Left alone
# on the server: data/ (official data, observation state, listings),
# node_modules, the builds and .env.web. Extra ssh options can be given in
# SSH_OPTS.
set -euo pipefail

SERVER="${1:?usage: deploy/push.sh root@SERVER}"
cd "$(dirname "$0")/.."

# A throwaway index (HEAD plus the working tree) captures new files too and
# stores LF line endings; the real index is not touched.
idx="$(mktemp)"
trap 'rm -f "$idx"' EXIT
GIT_INDEX_FILE="$idx" git read-tree HEAD
GIT_INDEX_FILE="$idx" git -c core.safecrlf=false add -A -- . ':(exclude,glob)*_PROMPT.md'
TREE="$(GIT_INDEX_FILE="$idx" git write-tree)"
if [ "$TREE" = "$(git rev-parse 'HEAD^{tree}')" ]; then NOTE=""; else NOTE=" with uncommitted changes"; fi
VERSION="$(git rev-parse --short HEAD)$NOTE, sent $(date -u +%Y-%m-%dT%H:%MZ)"
echo "sending $VERSION to $SERVER"

# core.autocrlf=false: send the repository's bytes (LF), not a Windows checkout's CRLF.
# shellcheck disable=SC2086
git -c core.autocrlf=false archive --format=tar "$TREE" | ssh ${SSH_OPTS:-} "$SERVER" "
  set -e
  # One deployment or data refresh at a time (deploy/refresh.sh takes the same lock).
  exec 9>/run/lock/fasteign.lock
  flock -n 9 || { echo 'a data refresh or another deployment is running; try again in a few minutes'; exit 1; }
  id fasteign >/dev/null 2>&1 ||
    useradd --system --create-home --home-dir /var/lib/fasteign --shell /usr/sbin/nologin fasteign
  mkdir -p /opt/fasteign && chown fasteign:fasteign /opt/fasteign
  cd /opt/fasteign
  # Replaced as a whole, so that a file deleted on the PC disappears here too.
  # The live site runs from its build folder and is not affected.
  rm -rf app components lib scripts tests docs deploy
  sudo -H -u fasteign tar -x -f - -C /opt/fasteign
  echo '$VERSION' > VERSION
  bash deploy/install.sh
"
echo "done: $VERSION is running on $SERVER"
