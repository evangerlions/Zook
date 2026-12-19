#!/bin/bash
# First installation only. Leave DNS, Caddy and all existing services alone.
set -euo pipefail
cd "$(dirname "$0")"
[[ $EUID == 0 && $(uname -s) == Linux && $# == 1 ]] || {
  echo "Usage: sudo ./install.sh control.example.com" >&2
  exit 2
}
domain=$1
python3 - "$domain" <<'PY'
import re, sys
name = sys.argv[1]
if len(name) > 253 or not re.fullmatch(r"([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", name):
    sys.exit("Expected a lowercase HTTPS hostname without scheme or port")
PY
dir=/opt/zook-headscale
volume=/var/lib/zookhs
image=$volume.ext4
unit=/etc/systemd/system
for file in "$dir" "$volume" "$image" "$unit/var-lib-zookhs.mount" "$unit/zook-headscale.service"; do
  if [[ -e $file || -L $file ]]; then
    echo "Refusing to replace $file" >&2
    exit 1
  fi
done
for cmd in docker systemctl curl mkfs.ext4 fallocate mountpoint findmnt losetup; do command -v "$cmd" >/dev/null; done
[[ $(docker info --format '{{.CgroupVersion}}') == 2 ]]
containers=$(docker compose ps --all --quiet)
[[ -z $containers ]] || { echo "Compose project already in use" >&2; exit 1; }
[[ $(df --output=avail -k /var/lib | tail -1) -gt 1048576 ]]
docker compose config -q
ref=$(docker compose config --images)
if ! docker image inspect "$ref" >/dev/null 2>&1; then
  docker compose pull control
fi

umask 077
install -d -m 0755 "$dir" "$dir/config"
install -m 0644 compose.yaml "$dir/"
install -m 0644 policy.json "$dir/config/"
install -m 0755 verify.sh "$dir/"
sed "s/__DOMAIN__/$domain/g" config.yaml.in > "$dir/config/config.yaml"
chmod 644 "$dir/config/config.yaml"
sed "s/__DOMAIN__/$domain/g" Caddyfile.in > "$dir/Caddyfile.fragment"
chmod 644 "$dir/Caddyfile.fragment"

# Format a newly created regular file only. Never reformat on restart.
tmp=$(mktemp /var/lib/.zookhs.XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
fallocate -l 256M "$tmp"
mkfs.ext4 -F -q -m 0 "$tmp"
ln -T "$tmp" "$image"
install -d -m 0700 "$volume"
install -m 0644 var-lib-zookhs.mount zook-headscale.service "$unit/"
systemctl daemon-reload
rollback() {
  echo "Startup failed. Stopping only Headscale. Keeping data and configuration." >&2
  systemctl disable --now zook-headscale.service || true
  systemctl stop var-lib-zookhs.mount || true
}
trap rollback ERR
systemctl start var-lib-zookhs.mount
mountpoint -q "$volume"
install -d -o 65532 -g 65532 -m 0700 "$volume/data"
cd "$dir"
docker compose run --rm --no-deps -T control configtest
systemctl start zook-headscale.service
./verify.sh
systemctl enable zook-headscale.service
trap - ERR
echo "Internal endpoint ready. Caddy and DNS unchanged."
