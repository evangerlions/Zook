#!/bin/bash
set -euo pipefail
cd /opt/zook-headscale
mountpoint -q /var/lib/zookhs
device=$(findmnt -n -o SOURCE --mountpoint /var/lib/zookhs)
[[ $(losetup -n -O BACK-FILE "$device") == /var/lib/zookhs.ext4 ]]
[[ $(stat -c %s /var/lib/zookhs.ext4) == 268435456 ]]
systemctl is-active --quiet zook-headscale.service
url=http://127.0.0.1:18088
for _ in {1..45}; do
  if curl --noproxy '*' -fs --max-time 2 "$url/health" >/dev/null; then break; fi
  sleep 1
done
curl --noproxy '*' -fsS --max-time 3 "$url/health" >/dev/null
docker compose exec -T control headscale policy check -f /etc/headscale/policy.json
[[ $(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' --max-time 3 "$url/derp") == 404 ]]
id=$(docker compose ps -q control)
docker inspect "$id" | python3 -c '
import json, sys
from pathlib import Path
container, = json.load(sys.stdin)
host = container["HostConfig"]
pid = container["State"]["Pid"]
cg = Path("/sys/fs/cgroup") / Path(f"/proc/{pid}/cgroup").read_text().strip().split("0::/")[1]
quota, period = map(int, (cg/"cpu.max").read_text().split())
def require(ok, label):
    if not ok:
        sys.exit("Check failed: "+label)
require(quota * 2 == period, "CPU quota")
require(int((cg/"memory.max").read_text()) == 192 * 1024**2, "RAM limit")
require(cg.parent == Path("/sys/fs/cgroup/zookhs.slice"), "dedicated systemd slice")
require((cg.parent/"memory.swap.max").read_text().strip() == "0", "slice swap limit")
require((cg/"memory.swap.current").read_text().strip() == "0", "swap use")
require(host["ReadonlyRootfs"] and container["Config"]["User"] == "65532:65532", "read-only / UID")
require(any(m["Source"] == "/var/lib/zookhs/data" and m["Destination"] == "/var/lib/headscale"
            for m in container["Mounts"]), "bounded data directory")
require(host["PortBindings"] == {"8080/tcp":[{"HostIp":"127.0.0.1","HostPort":"18088"}]}, "published ports")
logs = host["LogConfig"]
require(logs["Type"] == "local" and logs["Config"].get("max-size") == "5m" and logs["Config"].get("max-file") == "3", "log rotation")
print("PASS: CPU 0.5, RAM 192 MiB, swap 0, log rotation 3 x 5 MiB, loopback HTTP, DERP disabled")
'
df -h /var/lib/zookhs
docker stats --no-stream --format '{{.CPUPerc}} CPU, {{.MemUsage}} RAM' "$id"
