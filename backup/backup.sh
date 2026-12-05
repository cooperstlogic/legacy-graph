#!/bin/zsh
# Nightly backup of the LegacyGraph data folder. Installed as a LaunchAgent by
# backup/install.sh; safe to run by hand.
#
#   people/, stories/, assets/, _meta/  git push to the data folder's backup remote
#                                       (LG_BACKUP_REMOTE, default "backup": a private repository)
#   _meta/auth.yaml                     not in git (password hashes, session secret)
#                                       -> LG_BACKUP_LOCAL/auth/  (local only, 14 days)
#
# The app commits its own edits. Files changed by hand outside the app stay uncommitted
# until you commit them; they are counted in the log but not pushed.
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
REPO=${0:A:h:h}
KEEP_DAYS=14
day=$(date +%F)

log() { print -r -- "$(date '+%F %T') $*" }
fail() {
  log "FAILED: $*"
  osascript -e "display notification \"$*\" with title \"LegacyGraph backup failed\"" 2>/dev/null || true
  exit 1
}
trap 'fail "a step failed, see ~/Library/Logs/legacy-graph-backup.log"' ERR
envval() {
  [[ -f "$REPO/.env" ]] || return 0
  local v=$(sed -n "s/^$1=//p" "$REPO/.env" | tail -1); v=${v#[\"\']}; print -r -- ${v%[\"\']}
}

DATA=${LG_DATA_DIR:-$(envval LG_DATA_DIR)}
REMOTE=${LG_BACKUP_REMOTE:-$(envval LG_BACKUP_REMOTE)}; REMOTE=${REMOTE:-backup}
LOCAL=${LG_BACKUP_LOCAL:-$(envval LG_BACKUP_LOCAL)}; LOCAL=${LOCAL:-$HOME/Backups/legacy-graph}

[[ -n $DATA && -d $DATA/.git ]] || fail "LG_DATA_DIR is not a git repository: ${DATA:-unset}"
git -C "$DATA" remote get-url "$REMOTE" >/dev/null 2>&1 \
  || fail "the data folder has no git remote '$REMOTE' (git -C $DATA remote add $REMOTE <url>)"

# ---- git: everything the app has committed
branch=$(git -C "$DATA" symbolic-ref --short HEAD)
git -C "$DATA" push --quiet "$REMOTE" "HEAD:refs/heads/$branch" || fail "git push to '$REMOTE' failed"
dirty=$(git -C "$DATA" status --porcelain | wc -l | tr -d ' ')
log "git: pushed $branch ($(git -C "$DATA" rev-parse --short HEAD)) to $REMOTE; $dirty uncommitted change(s) not included"

# ---- auth.yaml: local only
umask 077
mkdir -p "$LOCAL/auth"
if [[ -f "$DATA/_meta/auth.yaml" ]]; then
  cp "$DATA/_meta/auth.yaml" "$LOCAL/auth/auth-$day.yaml"
  cutoff=$(date -v-${KEEP_DAYS}d +%F)
  for f in "$LOCAL/auth"/auth-<->-<->-<->.yaml(N); do
    d=${${f:t}#auth-}; d=${d[1,10]}
    [[ $d < $cutoff ]] && rm -f -- "$f"
  done
  log "auth: copied to $LOCAL/auth/auth-$day.yaml"
fi
