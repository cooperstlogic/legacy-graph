#!/bin/zsh
# Installs backup/backup.sh as a LaunchAgent that runs nightly at 03:45 (or at the next wake).
# Usage: backup/install.sh            install or update
#        backup/install.sh uninstall  remove
#        backup/install.sh run        run a backup now through the LaunchAgent
set -euo pipefail

LABEL="com.legacygraph.backup"
REPO=${0:A:h:h}
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/legacy-graph-backup.log"
DOMAIN="gui/$(id -u)"

if [[ "${1:-}" == "run" ]]; then
  launchctl kickstart "$DOMAIN/$LABEL"
  echo "started; log: $LOG"
  exit 0
fi

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true

if [[ "${1:-}" == "uninstall" ]]; then
  rm -f "$PLIST"
  echo "uninstalled"
  exit 0
fi

mkdir -p "${PLIST:h}" "${LOG:h}"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>$REPO/backup/backup.sh</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>3</integer>
    <key>Minute</key><integer>45</integer>
  </dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF

launchctl bootstrap "$DOMAIN" "$PLIST"
echo "installed: nightly at 03:45; log: $LOG"
