#!/bin/zsh
# Nightly backup of the LegacyGraph data folder. Scheduled by backup/install.sh (a macOS
# LaunchAgent, or on Linux a systemd user timer or crontab line); safe to run by hand.
#
#   people/, stories/, assets/, _meta/  git push to the data folder's backup remote
#                                       (LG_BACKUP_REMOTE, default "backup": a private repository):
#                                       - every branch, never forced
#                                       - every snapshot (tag), forced: the app may delete one and
#                                         make a new one with the same name
#                                       - "latest": always HEAD, what the app shows now (forced);
#                                         restore with `git clone --branch latest`
#                                       - "detached/<id>": edits made on a detached HEAD after a
#                                         full restore, one branch per restore, never forced; removed
#                                         once a branch holds them
#   _meta/auth.yaml                     not in git (password hashes, session secret)
#                                       -> LG_BACKUP_LOCAL/auth/  (local only, 14 days)
#
# The app commits its own edits. Files changed by hand outside the app stay uncommitted
# until you commit them; they are counted in the log but not pushed.
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
REPO=${0:A:h:h}
KEEP_DAYS=14
# Where the schedule sends this script's output (install.sh passes it); named in failure messages.
if [[ -n ${LG_BACKUP_LOG:-} ]]; then LOG=$LG_BACKUP_LOG
elif [[ $OSTYPE == darwin* ]]; then LOG="$HOME/Library/Logs/legacy-graph-backup.log"
else LOG="${XDG_STATE_HOME:-$HOME/.local/state}/legacy-graph/backup.log"
fi
day=$(date +%F)

log() { print -r -- "$(date '+%F %T') $*" }
notify() {  # title, message; LG_BACKUP_NOTIFY=0 turns notifications off
  [[ ${LG_BACKUP_NOTIFY:-1} == 0 ]] && return 0
  osascript -e "display notification \"$2\" with title \"$1\"" 2>/dev/null || true
}
warn() {
  log "WARNING: $*"
  notify "LegacyGraph backup warning" "$*"
}
fail() {
  log "FAILED: $*"
  notify "LegacyGraph backup failed" "$*"
  exit 1
}
trap 'fail "a step failed, see $LOG"' ERR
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
# Branches unforced: one that moved on at the remote fails the backup rather than being
# overwritten. A local "latest" (a folder restored from a backup is on it) is left out, since
# HEAD goes there, forced. Listed one by one: a negative refspec would also drop HEAD:latest.
refspecs=('+refs/tags/*:refs/tags/*' '+HEAD:refs/heads/latest')
for ref in $(git -C "$DATA" for-each-ref --format='%(refname)' refs/heads); do
  [[ $ref == refs/heads/latest ]] || refspecs+=("$ref:$ref")
done
detached_ref=
if ! branch=$(git -C "$DATA" symbolic-ref --quiet --short HEAD); then
  branch="detached HEAD"
  # After a full restore the app leaves HEAD detached, and later edits are committed on top of
  # it, on no branch. Name their branch after the first of them: it moves forward as edits go on,
  # and a second restore starts a new one instead of overwriting the first.
  first=$(git -C "$DATA" rev-list --topo-order HEAD --not --branches | tail -1)
  if [[ -n $first ]]; then
    detached_ref=detached/${first[1,12]}
    refspecs+=("HEAD:refs/heads/$detached_ref")
  fi
fi
git -C "$DATA" push --quiet "$REMOTE" "${refspecs[@]}" || fail "git push to '$REMOTE' failed"
# Finder's .DS_Store files are not data (the app's git status skips them too).
dirty=$(git -C "$DATA" status --porcelain -- . ':(exclude,glob)**/.DS_Store' | wc -l | tr -d ' ')
log "git: pushed branches and snapshots to $REMOTE; latest = $(git -C "$DATA" rev-parse --short HEAD) ($branch); $dirty uncommitted change(s) not included"

# Detached backups whose edits a branch now holds (a branch was created in the app) are done.
for sha ref in $(git -C "$DATA" ls-remote "$REMOTE" 'refs/heads/detached/*'); do
  [[ $ref == refs/heads/$detached_ref ]] && continue
  if [[ -n $(git -C "$DATA" for-each-ref --contains "$sha" refs/heads 2>/dev/null) ]]; then
    git -C "$DATA" push --quiet "$REMOTE" ":$ref" || fail "could not remove $ref from '$REMOTE'"
    log "git: removed ${ref#refs/heads/}, its edits are on a branch now"
  fi
done

if [[ -n $detached_ref ]]; then
  warn "the data folder is on a detached HEAD after a restore; edits since are backed up as $detached_ref until you create a branch in Settings > Git Status"
fi

# ---- auth.yaml: local only
umask 077
mkdir -p "$LOCAL/auth"
if [[ -f "$DATA/_meta/auth.yaml" ]]; then
  cp "$DATA/_meta/auth.yaml" "$LOCAL/auth/auth-$day.yaml"
  cutoff=$(date -v-${KEEP_DAYS}d +%F 2>/dev/null || date -d "-$KEEP_DAYS days" +%F)
  for f in "$LOCAL/auth"/auth-<->-<->-<->.yaml(N); do
    d=${${f:t}#auth-}; d=${d[1,10]}
    if [[ $d < $cutoff ]]; then rm -f -- "$f"; fi
  done
  log "auth: copied to $LOCAL/auth/auth-$day.yaml"
fi
# A tracked file is pushed whatever .gitignore says (and check-ignore reports it as not ignored)
if git -C "$DATA" ls-files --error-unmatch _meta/auth.yaml >/dev/null 2>&1; then
  warn "_meta/auth.yaml (password hashes) is tracked in the data folder's git repository and is pushed with it; stop tracking it (the file stays): git -C $DATA rm --cached _meta/auth.yaml && git -C $DATA commit -m 'Stop tracking _meta/auth.yaml'"
elif [[ -f "$DATA/_meta/auth.yaml" ]] && ! git -C "$DATA" check-ignore --quiet _meta/auth.yaml; then
  warn "_meta/auth.yaml (password hashes) is not in the data folder's .gitignore: add the line _meta/auth.yaml so it is never committed and pushed"
fi
