#!/bin/zsh
# Nightly backup of the LegacyGraph data folder. Installed as a LaunchAgent by
# backup/install.sh; safe to run by hand.
#
#   people/, stories/, assets/, _meta/  git push to the data folder's backup remote
#                                       (LG_BACKUP_REMOTE, default "backup": a private repository):
#                                       every branch and every snapshot (tag). Branches are never
#                                       force-pushed. A detached HEAD (after a full restore in the
#                                       app) goes to the branch detached-HEAD-backup, with a warning.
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
notify() {  # title, message; LG_BACKUP_NOTIFY=0 turns notifications off
  [[ ${LG_BACKUP_NOTIFY:-1} == 0 ]] && return 0
  osascript -e "display notification \"$2\" with title \"$1\"" 2>/dev/null || true
}
fail() {
  log "FAILED: $*"
  notify "LegacyGraph backup failed" "$*"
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
# Every branch (including ones made in Settings after a restore) and every snapshot tag.
# Not forced: a branch that moved on at the remote fails the backup rather than being overwritten.
refspecs=('refs/heads/*:refs/heads/*' 'refs/tags/*:refs/tags/*')
detached=
if ! branch=$(git -C "$DATA" symbolic-ref --quiet --short HEAD); then
  # After a full restore the app leaves HEAD detached, and later edits are committed on top of it,
  # on no branch. Keep them in one forced branch until a branch is made in the app.
  detached=1
  branch=detached-HEAD-backup
  refspecs+=("+HEAD:refs/heads/$branch")
fi
git -C "$DATA" push --quiet "$REMOTE" "${refspecs[@]}" || fail "git push to '$REMOTE' failed"
dirty=$(git -C "$DATA" status --porcelain | wc -l | tr -d ' ')
log "git: pushed all branches and snapshots to $REMOTE, HEAD $(git -C "$DATA" rev-parse --short HEAD) as $branch; $dirty uncommitted change(s) not included"
if [[ -n $detached ]]; then
  msg="the data folder is on a detached HEAD (after a restore); its commits are backed up as $branch until you create a branch in Settings > Git Status"
  log "WARNING: $msg"
  notify "LegacyGraph backup warning" "$msg"
fi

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
