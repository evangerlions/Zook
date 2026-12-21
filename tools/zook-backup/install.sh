#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-}" in
  server)
    [[ $(uname) == Linux && $EUID == 0 ]]
    for bin in python3 pg_dump pg_dumpall age tar; do test -x "/usr/bin/$bin"; done
    install -d -m 755 /opt/zook-backup /etc/zook-backup
    install -m 644 layout.py chain.py server/*.py /opt/zook-backup/
    echo 'Installed code only. Configure the recipient and restricted account per README.'
    ;;
  remove-server)
    [[ $(uname) == Linux && $EUID == 0 ]]
    if systemctl is-active --quiet zook-receiver.service; then echo "Decommission WAL first"; exit 1; fi
    rm -f /opt/zook-backup/{layout,chain,export,deliver,collect,receiver}.py
    echo 'Revoke the dedicated SSH key and DB grants separately.'
    ;;
  enable)
    [[ $(uname) == Darwin && $EUID != 0 ]]
    job="$HOME/Library/LaunchAgents/net.youwoai.zook-backup.plist"
    mkdir -p "$(dirname "$job")"
    install -m 600 "$HOME/.zook/backup/net.youwoai.zook-backup.plist" "$job"
    if launchctl print "gui/$(id -u)/net.youwoai.zook-backup" >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/net.youwoai.zook-backup"
    fi
    launchctl bootstrap "gui/$(id -u)" "$job"
    ;;
  client|remove-client)
    [[ $(uname) == Darwin && $EUID != 0 ]]
    umask 077
    home="$HOME/.zook/backup"
    app="$home/app"
    job="$home/net.youwoai.zook-backup.plist"
    domain="gui/$(id -u)"
    if [[ $1 == remove-client ]]; then
      if launchctl print "$domain/net.youwoai.zook-backup" >/dev/null 2>&1; then
        launchctl bootout "$domain/net.youwoai.zook-backup"
      fi
      rm -f "$HOME/Library/LaunchAgents/net.youwoai.zook-backup.plist" "$job" "$app"/{layout,chain,archive,audit,guard,backup,physical,recover}.py "$home/zook-backup"
      exit 0
    fi
    mkdir -p "$app" "$(dirname "$job")"
    chmod 700 "$home" "$app"
    starter="$HOME/Applications/Zook Backup.app"
    if [[ ! -e "$starter" ]]; then
      mkdir -p "$HOME/Applications"
      build=$(mktemp -d "$HOME/Applications/.backup-build.XXXXXXXX")
      trap 'rm -r -- "$build"' EXIT
      bundle="$build/Zook Backup.app"
      mkdir -p "$bundle/Contents/MacOS"
      install -m 600 client/Info.plist "$bundle/Contents/"
      xcrun clang -fobjc-arc -framework Foundation client/BackupStarter.m -o "$bundle/Contents/MacOS/ZookBackup"
      codesign -s - --force "$bundle"
      mv "$bundle" "$starter"
    fi
    # Preserve code identity on upgrades so consent survives code-only updates.
    codesign --verify --strict "$starter"
    cmp client/Info.plist "$starter/Contents/Info.plist"
    test -x "$starter/Contents/MacOS/ZookBackup"
    py=$(command -v python3)
    "$py" -c 'import sys; assert sys.version_info >= (3,9)'
    install -m 600 layout.py chain.py client/{archive,audit,guard,backup,physical,recover}.py "$app/"
    printf '#!/bin/bash\nexec %q -E -s %q "$@"\n' "$py" "$app/backup.py" > "$home/zook-backup"
    chmod 700 "$home/zook-backup"
    "$py" - "$home" "$job" "$starter" <<'PY'
import sys, plistlib
with open(sys.argv[2], 'wb') as file:
    plistlib.dump(dict(Label="net.youwoai.zook-backup", RunAtLoad=True,
                      StartCalendarInterval=dict(Minute=0), StartInterval=300, ProgramArguments=[sys.argv[3]+"/Contents/MacOS/ZookBackup"]), file)
PY
    plutil -lint "$job"
    echo "After manual validation, run install.sh enable"
    ;;
  *) echo "Usage: $0 server|client|enable|remove-server|remove-client" >&2; exit 2;;
esac
