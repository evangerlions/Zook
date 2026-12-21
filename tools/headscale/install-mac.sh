#!/bin/bash
# Installs a private copy of the two Homebrew binaries. No system VPN or service.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
dir="$HOME/.local/lib/mini-screen"
command="$HOME/.local/bin/mini-screen"
if [[ -e $command || -L $command ]]; then
  [[ -L $command && $(readlink "$command") == "$dir/screen.py" ]] || {
    echo "Refusing to replace $command" >&2
    exit 1
  }
fi

install_client() {
  local tmp
  tmp=$(mktemp -d)
  trap 'rm -r -- "$tmp"' EXIT
  export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1
  /opt/homebrew/bin/brew fetch --force-bottle tailscale
  /opt/homebrew/bin/brew info --json=v2 --formula tailscale > "$tmp/info.json"
  /usr/bin/python3 - "$tmp" <<'PY'
import hashlib, json, pathlib, sys, tarfile
tmp = pathlib.Path(sys.argv[1])
formula = json.loads((tmp/'info.json').read_text())['formulae'][0]
version = formula['versions']['stable']
cache = pathlib.Path.home()/'Library/Caches/Homebrew/downloads'
for tag, bottle in formula['bottle']['stable']['files'].items():
    if not tag.startswith('arm64_') or 'linux' in tag:
        continue
    for pkg in cache.glob(f'*--tailscale-*{version}.{tag}.bottle.tar.gz'):
        if hashlib.sha256(pkg.read_bytes()).hexdigest() != bottle['sha256']:
            continue
        with tarfile.open(pkg, 'r:gz') as tar:
            for name in ('tailscale', 'tailscaled'):
                data = tar.extractfile(f'tailscale/{version}/bin/{name}').read()
                (tmp/name).write_bytes(data)
        sys.exit(0)
sys.exit('No verified Apple Silicon Homebrew bottle found')
PY
  mkdir -p "$dir"
  for name in tailscale tailscaled screen.py; do
    source="$tmp/$name"
    if [[ $name = screen.py ]]; then source=screen.py; fi
    install -m 700 "$source" "$dir/.$name.new"
    mv "$dir/.$name.new" "$dir/$name"
  done
  "$dir/tailscale" version | head -1
  rm -r -- "$tmp"
  trap - EXIT
}

if [[ ${1:-} == --mini ]]; then
  install_client
  exit
fi
echo "Installing on Mac mini"
COPYFILE_DISABLE=1 tar --no-xattrs -cf - install-mac.sh screen.py |
  ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -J u43 -p 2222 localhost '
    set -eu
    dir=$(mktemp -d)
    trap '\''rm -r -- "$dir"'\'' EXIT
    tar -xf - -C "$dir"
    /bin/bash "$dir/install-mac.sh" --mini
  '
echo "Installing locally"
install_client
mkdir -p "$HOME/.local/bin"
if [[ ! -L $command ]]; then ln -s "$dir/screen.py" "$command"; fi
echo "Installed $command"
