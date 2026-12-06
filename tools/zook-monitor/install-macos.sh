#!/usr/bin/env bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")" && pwd)"
state="${ZOOK_MONITOR_STATE:-$HOME/.zook/ops-monitor}"
node="${ZOOK_MONITOR_NODE:-$(command -v node)}"
label="net.youwoai.zook-monitor"
target="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"

[[ -x "$node" && -f "$root/dashboard/build/web/index.html" ]]
mkdir -p "$state" "$(dirname "$plist")"
chmod 700 "$state"
if [[ -e "$plist" ]]; then
  printf 'LaunchAgent already exists at %s\n' "$plist" >&2
  exit 1
fi

temporary="$(mktemp "$plist.pending.XXXXXXXX")"
trap 'unlink "$temporary"' EXIT
"$node" --input-type=commonjs - "$node" "$root" "$state" "$label" > "$temporary" <<'JS'
const { dirname, join } = require("node:path");
const [node, root, state, label] = process.argv.slice(2);
const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const xml = value => {
  if (typeof value === "boolean") return "<" + value + "/>";
  if (typeof value === "string") return "<string>" + escape(value) + "</string>";
  if (typeof value === "number") return "<integer>" + value + "</integer>";
  if (Array.isArray(value)) return "<array>" + value.map(xml).join("") + "</array>";
  return "<dict>" + Object.entries(value).map(([key, entry]) => "<key>" + key + "</key>" + xml(entry)).join("") + "</dict>";
};
console.log('<?xml version="1.0" encoding="UTF-8"?>');
console.log('<plist version="1.0">' + xml({
  Label: label,
  ProgramArguments: [node, join(root, "main.mjs")],
  RunAtLoad: true,
  KeepAlive: true,
  ThrottleInterval: 20,
  StandardOutPath: join(state, "service.ndjson"),
  StandardErrorPath: join(state, "service.stderr"),
  EnvironmentVariables: {
    ZOOK_MONITOR_STATE: state,
    PATH: dirname(node) + ":/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
  },
}) + '</plist>');
JS
/usr/bin/plutil -lint "$temporary"
ln "$temporary" "$plist"
/bin/launchctl bootstrap "$target" "$plist"
printf 'Installed %s in %s\n' "$label" "$target"
