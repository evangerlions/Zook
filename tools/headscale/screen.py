#!/usr/bin/env python3
"""Open macOS Screen Sharing via SSH to a directly connected, tagged Mini."""
import ipaddress
import json
import shutil
import socket
import subprocess
import sys
import time

CLI = shutil.which("tailscale") or "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
# Same host key already trusted for the Mac mini via its existing SSH tunnel.
HOST_KEY = "[localhost]:2222"


def target(status, direct):
    if status.get("BackendState") != "Running":
        raise ValueError("Tailscale is not connected")
    nodes = [p for p in (status.get("Peer") or {}).values() if "tag:mini" in (p.get("Tags") or [])]
    if len(nodes) != 1 or not nodes[0].get("Online"):
        raise ValueError("Expected exactly one online tag:mini")
    node = nodes[0]
    if direct and (not node.get("CurAddr") or node.get("PeerRelay")):
        raise ValueError("No direct P2P path")
    for ip in node["TailscaleIPs"]:
        if ipaddress.ip_address(ip) in ipaddress.ip_network("100.64.0.0/10"):
            return ip
    raise ValueError("Missing Tailscale IPv4 address")


def resolve(direct=True):
    return target(json.loads(subprocess.check_output([CLI, "status", "--json"], timeout=5)), direct)


def ssh_args(ip, port):
    return ["ssh", "-F", "/dev/null", "-NT", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
            "-oHostKeyAlias=" + HOST_KEY, "-oExitOnForwardFailure=yes", "-oConnectTimeout=8",
            "-oServerAliveInterval=10", "-oServerAliveCountMax=2",
            "-L", f"127.0.0.1:{port}:127.0.0.1:5900", "--", ip]


def main():
    ip = resolve(False)
    # The ping may start on a relay. Never open the desktop based on ping alone.
    subprocess.run([CLI, "ping", "--until-direct", "--c=8", "--timeout=2s", ip],
                   stdout=subprocess.DEVNULL, timeout=30, check=True)
    if resolve() != ip:
        raise ValueError("Peer changed")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    with subprocess.Popen(ssh_args(ip, port)) as tunnel:
        try:
            for _ in range(100):
                if tunnel.poll() is not None:
                    raise ValueError("SSH unavailable. Check the existing Mini host key and identity.")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=3) as probe:
                        if probe.recv(4, socket.MSG_WAITALL) != b"RFB ":
                            raise ValueError("Screen Sharing unavailable")
                    break
                except ConnectionRefusedError:
                    time.sleep(.1)
            else:
                raise ValueError("SSH tunnel did not open")
            if resolve() != ip:
                raise ValueError("Peer changed")
            subprocess.run(["open", "-a", "Screen Sharing", f"vnc://127.0.0.1:{port}"], check=True)
            print("Direct SSH tunnel active. Press Ctrl+C here to disconnect.", flush=True)
            while tunnel.poll() is None:
                time.sleep(3)
                if resolve() != ip:
                    raise ValueError("Peer changed")
            return tunnel.returncode
        finally:
            if tunnel.poll() is None:
                tunnel.terminate()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"Screen sharing stopped: {error}")
