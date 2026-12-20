#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export COPYFILE_DISABLE=1
keys="$HOME/.zook/recovery/u43"
server=(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes u43)
mini=(ssh -J u43 -p 2222 -o 'HostKeyAlias=[localhost]:2222' -o StrictHostKeyChecking=yes -o BatchMode=yes zhoukai@127.0.0.1)
stage='set -eu; d=$(mktemp -d); trap '\''rm -r -- "$d"'\'' EXIT; cd "$d"; tar -xf -;'
case ${1:-} in
  wal)
    tar -cf - install.sh layout.py chain.py server/*.py server/*.service server/*.timer server/setup-wal.sh |
      "${server[@]}" "sudo -n bash -c $(printf %q "$stage chmod 755 .; ./server/setup-wal.sh")"
    ;;
  provision)
    tar -cf - install.sh layout.py chain.py server/*.py server/provision.sh -C "$keys" ssh.pub recipient |
      "${server[@]}" "sudo -n bash -c $(printf %q "$stage chmod 755 .; ./server/provision.sh")"
    ;;
  server)
    tar -cf - install.sh layout.py chain.py server/*.py |
      "${server[@]}" "sudo -n bash -c $(printf %q "$stage ./install.sh server")"
    ;;
  client)
    tar -cf - install.sh layout.py chain.py client/*.py client/BackupStarter.m client/Info.plist |
      "${mini[@]}" "$stage ./install.sh client"
    ;;
  all) ./deploy.sh server; ./deploy.sh client ;;
  monitor)
    tar -cf - client/monitor-update.py -C ../zook-monitor backup-probe.mjs |
      "${mini[@]}" "$stage python3 client/monitor-update.py"
    ;;
  enable) tar -cf - install.sh | "${mini[@]}" "$stage ./install.sh enable" ;;
  status) "${server[@]}" 'test -s /opt/zook-backup/export.py && age --version'
    "${mini[@]}" '~/.zook/backup/zook-backup status; launchctl print gui/$(id -u)/net.youwoai.zook-backup | grep -E "last exit|runs =|state ="' ;;
  *) echo 'Usage: ./deploy.sh provision|wal|server|client|all|enable|monitor|status' >&2; exit 2 ;;
esac
