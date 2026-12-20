"""Client entry point. Only backup runs write to the mounted volume."""
import argparse
import fcntl
import json
import os
import plistlib
import shutil
import re
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

from guard import ProgressReader, preflight
from archive import STAMP, batches, expired, receive, verify
from layout import CORE, PARTS

HOME = Path.home() / ".zook/backup"
VOLUME = Path("/Volumes/SSD")


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def volume(uuid):
    info = plistlib.loads(subprocess.check_output(
        ["/usr/sbin/diskutil", "info", "-plist", str(VOLUME)], timeout=10))
    if (not uuid or info.get("VolumeUUID") != uuid or info.get("MountPoint") != str(VOLUME)
            or not os.path.ismount(VOLUME)):
        raise ValueError("wrong volume")
    root = VOLUME / "Development/Backups/u43"
    if root.resolve() != root:
        raise ValueError("unexpected symlink")
    return root


def space(root, device):
    usage = shutil.disk_usage(root)
    if root.stat().st_dev != device or VOLUME.stat().st_dev != device or usage.free < usage.total * .10:
        raise OSError("volume unavailable or full")
    return usage.free / usage.total


def ssh(config):
    if not re.fullmatch(r"[A-Za-z0-9.-]+", config["host"]):
        raise ValueError("expected a host name")
    if not re.fullmatch(r"[a-f0-9]{64}", config["recipientSha256"]):
        raise ValueError("expected SHA-256")
    return ["ssh", "-F", "/dev/null", "-T", "-oBatchMode=yes", "-oIdentitiesOnly=yes",
            "-oStrictHostKeyChecking=yes", "-oIdentityAgent=none", "-oGlobalKnownHostsFile=/dev/null",
            "-oUserKnownHostsFile=" + str(HOME / "known_hosts"), "-oConnectTimeout=15",
            "-oServerAliveInterval=15", "-oServerAliveCountMax=3", "-i", str(HOME / "id_ed25519"),
            "--", "zookbackup@" + config["host"], "export-v1"]


def transfer(command, root, stamp, check, fingerprint):
    temporary = Path(tempfile.mkdtemp(prefix=".incoming-", dir=root))
    temporary = root / temporary.name
    entries = {}
    code = None
    try:
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              stdin=subprocess.DEVNULL) as child:
            try:
                receive(ProgressReader(child.stdout), temporary, check, fingerprint, entries)
                code = child.wait(timeout=15)
                if code not in (0, 1) or (code == 0) != (len(entries) == len(PARTS)):
                    raise RuntimeError("export failed")
            except Exception:
                if not entries:
                    raise
                code = -1
            finally:
                if child.poll() is None:
                    child.kill()
        if not entries:
            raise RuntimeError("empty export")
        for name in set(PARTS) - entries.keys():
            (temporary / (name + ".age")).unlink(missing_ok=True)
        atomic(temporary / "manifest.json", {"version": 1, "started": stamp,
               "recipient": fingerprint, "files": entries})
        check()
        dest = root / (stamp if not code else stamp + ".partial")
        verify(temporary, partial=bool(code))
        temporary.rename(dest)
        return entries, bool(code)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)


def prune(root, partial):
    # Only delete recognizable tool-owned batches. KEEP also protects drills.
    kept = {}
    for path in batches(root, partial=True):
        meta = json.loads((path / "manifest.json").read_text())
        if meta.get("version") != 1 or meta.get("started") + ".partial" != path.name:
            continue
        keys = list(meta["files"])
        if set(CORE) <= meta["files"].keys():
            keys.append("core")
        if any(kept.get(k, 0) < 2 for k in keys):
            for k in keys:
                kept[k] = kept.get(k, 0) + 1
        elif not (path / "KEEP").exists():
            shutil.rmtree(path)
    if not partial:
        for old in expired(batches(root)):
            meta = json.loads((old / "manifest.json").read_text())
            if meta.get("version") == 1 and meta.get("started") == old.name:
                shutil.rmtree(old)


def due(state, now, weekly=False, start_hour=3):
    # Shanghai 03:00. Never catch up a missed full during daytime traffic.
    hour = now // 3600
    if (hour + 8) % 24 != start_hour:
        return False
    if weekly and datetime.fromtimestamp(now + 28800, timezone.utc).weekday() != 6:
        return False
    return state.get("attempt", 0) // 3600 != hour


def run(config, scheduled):
    with (HOME / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        path = HOME / "status.json"
        state = json.loads(path.read_text()) if path.exists() else {}
        now = int(time.time())
        state.pop("delay", None)
        mode = config.get("physical", "off")
        if mode not in ("off", "trial", "active"):
            raise ValueError("bad physical mode")
        # During trial keep the daily dump. After acceptance keep it on Sundays.
        logical = not scheduled or due(state, now, mode == "active", 3 if mode == "off" else 5)
        if not logical and mode != "off":
            from physical import sync
            state.update(schedule=mode, pulling=True, pullStarted=now)
            atomic(path, state)
            try:
                root = volume(config["uuid"])
                device = VOLUME.stat().st_dev
                os.chdir(root)
                check = lambda: space(Path("."), device)
                check()
                preflight(Path("."))
                sync(ssh(config)[:-1], Path("."), config["recipientSha256"],
                     state, check, config.get("prune") is True)
                state.update(pullError=None, lowSpace=check() < .20)
            except Exception as error:
                state["pullError"] = type(error).__name__
                raise
            finally:
                state["pulling"] = False
                atomic(path, state)
            return
        if not logical:
            if state.get("schedule") != "daily":
                state["schedule"] = "daily"
                atomic(path, state)
            if state.get("error"):
                return
            # Also exercise removable-volume permissions from launchd on startup.
            try:
                space(volume(config["uuid"]), VOLUME.stat().st_dev)
            except Exception as error:
                state.update(error=type(error).__name__)
                atomic(path, state)
                raise
            return
        state.update(attempt=now, running=True, schedule="daily" if mode == "off" else mode)
        atomic(path, state)
        try:
            root = volume(config["uuid"])
            device = VOLUME.stat().st_dev
            root.mkdir(mode=0o700, parents=True, exist_ok=True)
            os.chdir(root)
            # Relative writes keep the mounted directory pinned if the drive disconnects.
            root = Path(".")
            def check():
                return space(root, device)
            check()
            preflight(root)
            stamp = datetime.fromtimestamp(now, timezone.utc).strftime(STAMP)
            entries, partial = transfer(ssh(config), root, stamp, check, config["recipientSha256"])
            state["missing"] = sorted(set(PARTS) - entries.keys())
            if all(name in entries for name in CORE):
                state["lastCore"] = now
            if config.get("prune") is True:
                prune(root, partial)
            if partial:
                raise RuntimeError("partial export")
            state.update(lastSuccess=now, failures=0, error=None)
            state["lowSpace"] = check() < .20
        except Exception as error:
            failures = state.get("failures", 0) + 1
            state.update(error=type(error).__name__, failures=failures)
            raise
        finally:
            state["running"] = False
            atomic(path, state)


def timeout(*_):
    raise TimeoutError()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["run", "scheduled", "status", "list", "verify", "restore"])
    parser.add_argument("batch", nargs="?")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.action == "status":
        print((HOME / "status.json").read_text())
        return
    config = json.loads((HOME / "config.json").read_text())
    if args.action in ("run", "scheduled"):
        signal.signal(signal.SIGALRM, timeout)
        signal.alarm(45 * 60)
        run(config, args.action == "scheduled")
        return
    root = volume(config["uuid"])
    paths = sorted(batches(root) + batches(root, partial=True), reverse=True)
    if args.action == "list":
        print("\n".join(p.name for p in paths))
        return
    if args.action == "restore" and not args.dry_run:
        parser.error("only restore --dry-run is supported")
    target = next((p for p in paths if p.name == args.batch), None)
    if not target:
        parser.error("select a complete batch from list")
    verify(target, partial=target.name.endswith(".partial"))
    print("Ciphertext checksums OK. No database modified.")
    if args.action == "restore":
        print("Offline restore inventory (not decrypted):", *json.loads((target / "manifest.json").read_text())["files"])


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit("Backup error: " + type(error).__name__)
