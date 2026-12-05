#!/usr/bin/env bash
set -euo pipefail
umask 077
dir="${ZOOK_CLI_STATE:-$HOME/.zook/cli}"
mkdir -p "$dir"
chmod 700 "$dir"
if [[ ! -x "$dir/zook-keychain" ]]; then
  /usr/bin/swiftc -O "$(dirname "$0")/keychain.swift" -o "$dir/zook-keychain"
fi
