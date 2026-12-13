#!/bin/zsh
# Schedules backup/backup.sh nightly at 03:45 for the user who runs it (SPECIFICATION.md §7.4):
#   macOS  a LaunchAgent (a run missed while asleep happens at wake)
#   Linux  a systemd user service + timer (a run missed while off happens at boot), or a
#          crontab line where there is no systemd user manager
# Run it on the machine that holds the data folder: with Docker, on the host, not in the container.
#
# Usage: backup/install.sh            install or update (safe to re-run)
#        backup/install.sh uninstall  remove the schedule (the log and backups stay)
#        backup/install.sh run        run a backup now through the installed schedule
#
# LG_DATA_DIR, LG_BACKUP_REMOTE and LG_BACKUP_LOCAL set when you run this are written into the
# schedule; otherwise backup.sh reads them from the repository's .env each night.
set -euo pipefail

REPO=${0:A:h:h}
SCRIPT="$REPO/backup/backup.sh"
# As PATH finds it, not resolved: a resolved Nix or Homebrew store path goes stale on upgrade.
ZSH_BIN=${commands[zsh]:-/bin/zsh}
SETTINGS=(LG_DATA_DIR LG_BACKUP_REMOTE LG_BACKUP_LOCAL)
ACTION=${1:-install}

case $ACTION in
  install|uninstall|run) ;;
  *) print -u2 "usage: ${0:t} [install|uninstall|run]"; exit 2 ;;
esac

if [[ $(id -u) == 0 ]]; then
  print -u2 "run ${0:t} as the user who owns the data folder, not as root"
  exit 1
fi

# A newline would split a setting in two, and other control characters cannot be written
# safely into a plist, a systemd unit or a cron line.
for name in $SETTINGS; do
  if [[ ${(P)name:-} == *[[:cntrl:]]* ]]; then
    print -u2 "$name contains a control character (a newline, tab, …): nothing was changed"
    exit 1
  fi
done

# Name=value for each setting that is set, then the log.
settings() {
  local name
  for name in $SETTINGS; do
    if [[ -n ${(P)name:-} ]]; then print -r -- "$name=${(P)name}"; fi
  done
  print -r -- "LG_BACKUP_LOG=$LOG"
}

# ---------------------------------------------------------------- macOS: LaunchAgent
install_macos() {
  local label="com.legacygraph.backup"
  local plist="$HOME/Library/LaunchAgents/$label.plist"
  local domain="gui/$(id -u)"
  LOG="$HOME/Library/Logs/legacy-graph-backup.log"

  if [[ $ACTION == run ]]; then
    launchctl kickstart "$domain/$label"
    echo "started; log: $LOG"
    return
  fi

  launchctl bootout "$domain/$label" 2>/dev/null || true
  if [[ $ACTION == uninstall ]]; then
    rm -f "$plist"
    echo "uninstalled"
    return
  fi

  xml() { local v=${1//&/&amp;}; v=${v//</&lt;}; print -r -- ${v//>/&gt;} }
  local env_xml="" pair
  for pair in "${(@f)$(settings)}"; do
    env_xml+="    <key>$(xml "${pair%%=*}")</key><string>$(xml "${pair#*=}")</string>"$'\n'
  done

  mkdir -p "${plist:h}" "${LOG:h}"
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$(xml "$SCRIPT")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env_xml}  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>3</integer>
    <key>Minute</key><integer>45</integer>
  </dict>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF

  launchctl bootstrap "$domain" "$plist"
  echo "installed: LaunchAgent, nightly at 03:45; log: $LOG"
}

# ---------------------------------------------------------------- Linux: systemd user timer
UNIT=legacy-graph-backup
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

have_systemd() {
  (( $+commands[systemctl] )) && systemctl --user show-environment >/dev/null 2>&1
}

# A value inside a double-quoted systemd word: escape \ and ", and % (a specifier).
sd_quote() { local v=${1//\\/\\\\}; v=${v//\"/\\\"}; print -r -- "\"${v//\%/%%}\"" }

install_systemd() {
  local pair
  {
    print -r -- "[Unit]"
    print -r -- "Description=LegacyGraph nightly backup"
    print -r -- ""
    print -r -- "[Service]"
    print -r -- "Type=oneshot"
    for pair in "${(@f)$(settings)}"; do
      print -r -- "Environment=$(sd_quote "$pair")"
    done
    print -r -- "ExecStart=$(sd_quote "$ZSH_BIN") $(sd_quote "$SCRIPT")"
    print -r -- "StandardOutput=append:${LOG//\%/%%}"
    print -r -- "StandardError=append:${LOG//\%/%%}"
    print -r -- "Nice=10"
    print -r -- "IOSchedulingClass=idle"
  } > "$UNIT_DIR/$UNIT.service"

  cat > "$UNIT_DIR/$UNIT.timer" <<EOF
[Unit]
Description=Run the LegacyGraph backup nightly at 03:45

[Timer]
OnCalendar=*-*-* 03:45:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable --now "$UNIT.timer"
  echo "installed: systemd user timer $UNIT.timer, nightly at 03:45; log: $LOG"

  local user=$(id -un)
  if [[ $(loginctl show-user "$user" --property=Linger --value 2>/dev/null || true) != yes ]]; then
    echo "note: user timers run only while $user is logged in. To run it on a server you are not"
    echo "      logged in to, turn lingering on: loginctl enable-linger $user"
  fi
}

uninstall_systemd() {
  if [[ -f "$UNIT_DIR/$UNIT.timer" || -f "$UNIT_DIR/$UNIT.service" ]]; then
    systemctl --user disable --now "$UNIT.timer" 2>/dev/null || true
    rm -f "$UNIT_DIR/$UNIT.timer" "$UNIT_DIR/$UNIT.service"
    systemctl --user daemon-reload 2>/dev/null || true
    echo "uninstalled: systemd user timer"
  fi
}

# ---------------------------------------------------------------- Linux: crontab fallback
MARKER="# legacy-graph-backup"

CRONTAB=""

# Reads the crontab into CRONTAB: empty only when the user has none ("no crontab for …").
# Any other failure aborts, so a read error is never written back as an empty crontab.
read_crontab() {
  local err=$(mktemp) st=0 msg
  CRONTAB=$(crontab -l 2>"$err") || st=$?
  msg=$(<"$err")
  rm -f "$err"
  if (( st )); then
    if [[ $msg != *"no crontab for"* ]]; then
      print -u2 "could not read the crontab, so it was left unchanged: ${msg:-crontab -l exited $st}"
      exit 1
    fi
    CRONTAB=""
  fi
}

# The crontab read last without our line(s), and our last line.
crontab_others() { local -a lines=("${(@f)CRONTAB}"); print -r -- "${(F)${(@)lines:#*$MARKER*}}" }
crontab_ours() { local -a ours=("${(@M)${(@f)CRONTAB}:#*$MARKER*}"); print -r -- "${ours[-1]:-}" }

# A shell word for the cron line: quoted for sh, % escaped (cron turns it into a newline).
cron_quote() { local v=${(q)1}; print -r -- "${v//\%/\\%}" }

install_cron() {
  local pair cmd=""
  for pair in "${(@f)$(settings)}"; do
    cmd+="${pair%%=*}=$(cron_quote "${pair#*=}") "
  done
  cmd+="$(cron_quote "$ZSH_BIN") $(cron_quote "$SCRIPT") >> $(cron_quote "$LOG") 2>&1"
  read_crontab
  local others
  others=$(crontab_others)   # read in full before crontab - replaces it
  {
    if [[ -n $others ]]; then print -r -- "$others"; fi
    print -r -- "45 3 * * * $cmd $MARKER"
  } | crontab -
  echo "installed: crontab line, nightly at 03:45; log: $LOG"
}

uninstall_cron() {
  read_crontab
  if [[ -z $(crontab_ours) ]]; then return 0; fi
  local others
  others=$(crontab_others)
  if [[ -n $others ]]; then
    print -r -- "$others" | crontab -
  else
    crontab -r
  fi
  echo "uninstalled: crontab line"
}

install_linux() {
  LOG="${XDG_STATE_HOME:-$HOME/.local/state}/legacy-graph/backup.log"
  local has_crontab=$(( $+commands[crontab] ))

  case $ACTION in
    run)
      if [[ -f "$UNIT_DIR/$UNIT.service" ]]; then
        systemctl --user start --no-block "$UNIT.service"
        echo "started; log: $LOG"
      else
        local line="" cmd
        if (( has_crontab )); then
          read_crontab
          line=$(crontab_ours)
        fi
        if [[ -z $line ]]; then
          print -u2 "the backup schedule is not installed: run ${0:t} first"
          return 1
        fi
        cmd=${line#45 3 \* \* \* }
        cmd=${cmd% $MARKER}
        echo "running; log: $LOG"
        sh -c "$cmd"
        echo "done"
      fi
      ;;
    uninstall)
      uninstall_systemd
      if (( has_crontab )); then uninstall_cron; fi
      echo "uninstalled"
      ;;
    install)
      mkdir -p "${LOG:h}"
      if have_systemd; then
        mkdir -p "$UNIT_DIR"
        install_systemd
        # Replaces a crontab line from an install made before systemd was available.
        if (( has_crontab )); then uninstall_cron >/dev/null; fi
      elif (( has_crontab )); then
        install_cron
      else
        print -u2 "found neither a systemd user manager nor crontab: run $SCRIPT nightly some other way"
        return 1
      fi
      ;;
  esac
}

case $(uname -s) in
  Darwin) install_macos ;;
  Linux) install_linux ;;
  *) print -u2 "unsupported platform: $(uname -s) (macOS and Linux only)"; exit 1 ;;
esac
