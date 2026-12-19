#!/usr/bin/python3
"""One on-demand Headscale session for the two Macs. Python 3.9+."""
import argparse
from contextlib import contextmanager, ExitStack
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import secrets
import select
import shlex
import signal
import socket
import subprocess as sp
import sys
import tempfile
import time

HOME = Path.home() / ".local/lib/mini-screen"
CONTROL = "http://127.0.0.1:18088"
SSH = ["ssh", "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
       "-oConnectTimeout=10", "-oControlPath=none", "-oForwardAgent=no", "-oExitOnForwardFailure=yes",
       "-oServerAliveInterval=15", "-oServerAliveCountMax=3"]
HOST_KEY = "[localhost]:2222"
ERRORS = (ValueError, KeyError, OSError, sp.SubprocessError, RuntimeError)


def log(message):
    print(message, file=sys.stderr, flush=True)


def admin(*args):
    # No registration key in shell arguments, logs or files.
    command = SSH + ["u43", "sudo", "-n", "docker", "exec", "zook-headscale-control-1",
                     "headscale", *args, "-o", "json"]
    return sp.check_output(command, timeout=20)


@contextmanager
def ticket(role, name):
    tag = "tag:" + role
    data = json.loads(admin("preauthkeys", "create", "--ephemeral", "--expiration",
                            "2m", "--tags", tag))
    key_id = str(int(data["id"]))
    try:
        if not data.get("ephemeral") or data.get("reusable") or data.get("acl_tags") != [tag]:
            raise RuntimeError("一次性配对权限不匹配")
        yield data["key"].encode()
    finally:
        try:
            nodes = json.loads(admin("nodes", "list")) or []
            for node in nodes:
                if node["name"] == name and node.get("tags") == [tag]:
                    admin("nodes", "delete", "-i", str(int(node["id"])), "--force")
        except ERRORS:
            log("未能核对临时设备清理结果，请检查 Headscale 设备列表")
        try:
            admin("preauthkeys", "delete", "-i", key_id, "--force")
        except ERRORS:
            log("未能清除本次配对记录，未用的密钥会在创建两分钟后过期")


@contextmanager
def process(args, **kwargs):
    child = sp.Popen(args, **kwargs)
    try:
        yield child
    finally:
        if child.poll() is None:
            child.terminate()
            # A stopped SSH must resume to process SIGTERM.
            child.send_signal(signal.SIGCONT)
            try:
                child.wait(timeout=4)
            except sp.TimeoutExpired:
                child.kill()
                child.wait()


def status(cli):
    return json.loads(sp.check_output(cli + ["status", "--json"], timeout=4))


def check_running(*children):
    if any(child.poll() is not None for child in children):
        raise RuntimeError("连接进程已退出，请检查两端到 u43 的 SSH 和本机端口")


@contextmanager
def client(name, key):
    # Never submit a pairing key to a pre-existing loopback listener.
    with socket.socket() as test:
        test.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            test.bind(("127.0.0.1", 18088))
        except OSError as exc:
            raise RuntimeError("本机 18088 端口不可用，未启动临时客户端") from exc
    with ExitStack() as stack:
        tmp = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="mini-screen-", dir="/tmp")))
        path = "--socket=" + str(tmp / "ts.sock")
        cli = [str(HOME / "tailscale"), path]
        forwarding = stack.enter_context(process(
            SSH + ["-N", "-L", "127.0.0.1:18088:127.0.0.1:18088", "u43"],
            stdin=sp.DEVNULL))
        daemon = stack.enter_context(process(
            [str(HOME / "tailscaled"), path, "--statedir=" + str(tmp), "--state=mem:",
             "--port=0", "--tun=userspace-networking", "--no-logs-no-support"],
            stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL))
        deadline = time.monotonic() + 18
        while time.monotonic() < deadline:
            check_running(forwarding, daemon)
            if (tmp / "ts.sock").exists() and sp.run(
                    ["curl", "--noproxy", "*", "-fs", "--max-time", "2", CONTROL + "/health"],
                    stdout=sp.DEVNULL).returncode == 0:
                check_running(forwarding, daemon)
                break
            time.sleep(.25)
        else:
            raise RuntimeError("Headscale 本机通道未就绪")
        result = sp.run(cli + ["up", "--login-server=" + CONTROL, "--accept-dns=false",
                              "--accept-routes=false", "--hostname=" + name,
                              "--auth-key=file:/dev/stdin", "--timeout=30s"],
                        input=key, capture_output=True, timeout=35)
        if result.returncode:
            raise RuntimeError("临时客户端配对失败，请检查 Headscale 和 Tailscale 版本")
        yield cli, (daemon, forwarding)


def mini(name):
    key = sys.stdin.buffer.readline(4096).strip()
    if not key:
        raise RuntimeError("未收到本次配对信息")
    with client(name, key) as (_, children):
        print("READY", flush=True)
        # The viewer holds stdin open via its SSH session. EOF releases the Mini.
        while not select.select([sys.stdin], [], [], 2)[0]:
            check_running(*children)


@contextmanager
def remote(name, key):
    with process(SSH + ["-J", "u43", "-p", "2222", "localhost",
                        "exec ~/.local/lib/mini-screen/screen.py --mini " + name],
                 stdin=sp.PIPE, stdout=sp.PIPE) as child:
        try:
            child.stdin.write(key + b"\n")
            child.stdin.flush()
            if not select.select([child.stdout], [], [], 60)[0] or child.stdout.readline() != b"READY\n":
                raise RuntimeError("Mac mini 临时客户端启动失败")
            yield child
        finally:
            child.stdin.close()
            try:
                child.wait(timeout=8)
            except sp.TimeoutExpired:
                log("Mac mini 清理超时，正在断开控制连接")


def target(data, name):
    peers = [p for p in (data.get("Peer") or {}).values()
             if p.get("HostName") == name and "tag:mini" in (p.get("Tags") or [])]
    if data.get("BackendState") != "Running" or len(peers) != 1 or not peers[0].get("Online"):
        raise ValueError("本次配对的 Mac mini 未上线")
    peer = peers[0]
    for ip in peer["TailscaleIPs"]:
        if ipaddress.ip_address(ip) in ipaddress.ip_network("100.64.0.0/10"):
            return ip, bool(peer.get("CurAddr") and not peer.get("PeerRelay"))
    raise ValueError("没有分配 Tailscale IPv4 地址")


def discover(cli, name):
    deadline = time.monotonic() + 25
    while True:
        try:
            return target(status(cli), name)[0]
        except ValueError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(.5)


def direct(cli, name, ip):
    try:
        peer, ok = target(status(cli), name)
    except (ValueError, KeyError, sp.SubprocessError):
        return False
    if peer != ip:
        raise RuntimeError("设备地址已变化，已终止连接")
    return ok


def ssh_args(cli, ip, port):
    # Only this private userspace client can carry the screen connection.
    proxy = shlex.join(cli + ["nc", "%h", "%p"])
    return ["ssh", "-F", "/dev/null", "-NT", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
            "-oHostKeyAlias=" + HOST_KEY, "-oProxyCommand=" + proxy, "-oExitOnForwardFailure=yes",
            "-oConnectTimeout=16", "-oServerAliveInterval=10", "-oServerAliveCountMax=6",
            "-L", f"127.0.0.1:{port}:127.0.0.1:5900", "--", ip]


def check_screen(tunnel, port):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        check_running(tunnel)
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=6) as sock:
                if sock.recv(4, socket.MSG_WAITALL) != b"RFB ":
                    raise RuntimeError("Mac mini 屏幕共享未响应")
                return
        except ConnectionRefusedError:
            time.sleep(.1)
    raise RuntimeError("SSH 桌面隧道启动超时")


def guard(tunnel, connected):
    if connected():
        return
    tunnel.send_signal(signal.SIGSTOP)
    log("直连中断，暂停传输，等待最多 14 秒…")
    deadline = time.monotonic() + 14
    while time.monotonic() < deadline:
        time.sleep(.4)
        check_running(tunnel)
        if connected() and time.monotonic() <= deadline:
            tunnel.send_signal(signal.SIGCONT)
            log("直连恢复，继续传输")
            return
    raise RuntimeError("直连未恢复，已断开，请重新运行 mini-screen")


def attached(tunnel, port):
    args = ["/usr/sbin/lsof", "-nP", "-a", "-p", str(tunnel.pid),
            "-iTCP:" + str(port), "-sTCP:ESTABLISHED", "-t"]
    return sp.run(args, stdout=sp.DEVNULL, timeout=3).returncode == 0


def monitor(cli, name, ip, tunnel, port, children):
    # Screen Sharing may close its first TCP connection during login.
    close_after = time.monotonic() + 90
    while True:
        check_running(tunnel, *children)
        guard(tunnel, lambda: direct(cli, name, ip))
        if attached(tunnel, port):
            close_after = time.monotonic() + 10
        elif time.monotonic() > close_after:
            log("屏幕共享已关闭，正在清理临时连接")
            return
        time.sleep(.6)


def desktop(cli, name, children, check):
    ip = discover(cli, name)
    log("正在建立 P2P 直连…")
    for attempt in range(2):
        sp.run(cli + ["ping", "--until-direct", "--c=8", "--timeout=2s", ip],
               stdout=sp.DEVNULL, timeout=28)
        if not direct(cli, name, ip):
            raise RuntimeError("未建立直连，未打开桌面")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        # Keep probing while SSH negotiates and while the tunnel is paused.
        with ExitStack() as stack:
            probe = stack.enter_context(process(
                cli + ["ping", "--until-direct=false", "--c=0", "--timeout=2s", ip],
                stdout=sp.DEVNULL, stderr=sp.DEVNULL))
            tunnel = stack.enter_context(process(ssh_args(cli, ip, port)))
            try:
                check_screen(tunnel, port)
            except (RuntimeError, OSError):
                if attempt:
                    raise
                log("首次桌面握手未完成，重新检查直连并再试一次…")
                continue
            guard(tunnel, lambda: direct(cli, name, ip))
            if check:
                log("检查通过，P2P、SSH 和屏幕共享握手正常")
                return
            sp.run(["open", "-na", "Screen Sharing", f"vnc://127.0.0.1:{port}"], check=True)
            log("已打开屏幕共享。保留终端，关闭桌面窗口或按 Ctrl+C 结束。")
            monitor(cli, name, ip, tunnel, port, (*children, probe))
            return


def main():
    parser = argparse.ArgumentParser(description="通过 P2P 打开 Mac mini 屏幕共享")
    parser.add_argument("--check", action="store_true", help="只检查连接，不打开桌面")
    parser.add_argument("--mini", help=argparse.SUPPRESS)
    args = parser.parse_args()
    os.umask(0o077)
    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, signal.default_int_handler)
    if args.mini:
        mini(args.mini)
        return
    with (HOME / "session.lock").open("a") as lock, ExitStack() as stack:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("本机已有连接任务，请先关闭原来的桌面窗口")
        session = secrets.token_hex(6)
        viewer_name, mini_name = "viewer-" + session, "mini-" + session
        log("正在通过 u43 临时配对两台 Mac…")
        viewer_key = stack.enter_context(ticket("viewer", viewer_name))
        mini_key = stack.enter_context(ticket("mini", mini_name))
        cli, children = stack.enter_context(client(viewer_name, viewer_key))
        helper = stack.enter_context(remote(mini_name, mini_key))
        desktop(cli, mini_name, (*children, helper), args.check)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
    except ERRORS as exc:
        sys.exit(f"mini-screen 已停止，{exc}")
