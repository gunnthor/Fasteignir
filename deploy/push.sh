#!/usr/bin/env bash
# Sends the code to the Hetzner server over SSH, builds it there and switches
# the site to the new build (docs/DEPLOY.md). Run on your PC, from Git Bash, in
# the project folder:
#
#   deploy/push.sh root@SERVER
#
# Sent: the files git tracks, as they are now (uncommitted changes to them
# included; files git does not know yet are not). Left alone on the server:
# data/ (official data, observation state, listings), node_modules and the
# builds. Extra ssh options can be given in SSH_OPTS.
set -euo pipefail

SERVER="${1:?usage: deploy/push.sh root@SERVER}"
cd "$(dirname "$0")/.."

TREE="$(git stash create)"
if [ -n "$TREE" ]; then NOTE=" with uncommitted changes"; else TREE=HEAD; NOTE=""; fi
VERSION="$(git rev-parse --short HEAD)$NOTE"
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
