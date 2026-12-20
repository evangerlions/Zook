"""Hourly local producer. Never accessed directly by the SSH account."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from chain import SEG, MiB, batches, checksums, read, segments, sha, stamp, validate

HOME = Path("/var/lib/zookwal")
FILES = Path("/var/lib/zook/appRunData")
KEY = Path("/etc/zook-backup/recipient")
SLOT = "zook_backup"
CAP = 2048 * MiB


def query(sql):
    return subprocess.check_output(["psql", "-XAtw", "-v", "ON_ERROR_STOP=1", "-d", "postgres",
                                    "-c", sql], text=True, timeout=20).strip()


def wal_position(base):
    manifest = json.loads((base / "backup_manifest").read_bytes())
    region, = manifest["WAL-Ranges"]
    hi, lo = (int(x, 16) for x in region["End-LSN"].split("/"))
    # A partial last segment must be fetched again once the receiver seals it.
    index = ((hi << 32) + lo) // SEG - 1
    return "%08X%08X%08X" % (region["Timeline"], index // 256, index % 256)


def scan(files):
    if files.is_symlink() or not (files / "feedback").is_dir():
        raise ValueError("runtime directory unavailable")
    result = {}
    def fail(error):
        raise error
    for directory, dirs, names in os.walk(files, onerror=fail):
        for name in dirs + names:
            path = Path(directory) / name
            if path.is_symlink():
                raise ValueError("runtime symlink")
        for name in names:
            path = Path(directory) / name
            if not path.is_file():
                raise ValueError("unexpected runtime file")
            result[str(path.relative_to(files))] = sha(path)
    return result


def runtime(files, payload, previous):
    current = scan(files)
    for key, digest in current.items():
        if previous.get(key) == digest:
            continue
        target = payload / "files" / key
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(files / key, target, follow_symlinks=False)
        if target.is_symlink() or sha(target) != digest:
            raise ValueError("changed file")
    # Missing paths are tombstones. The inventory is encrypted with the payload.
    if current != scan(files):
        raise ValueError("unstable runtime snapshot")
    (payload / "inventory.json").write_text(json.dumps(current, sort_keys=True))
    return current


def pack(payload, dest, recipient):
    with subprocess.Popen(["tar", "-cf", "-", "-C", payload, "."], stdout=subprocess.PIPE) as tar:
        with subprocess.Popen(["gzip", "-6"], stdin=tar.stdout, stdout=subprocess.PIPE) as gzip:
            tar.stdout.close()
            try:
                subprocess.run(["age", "-r", recipient, "-o", dest], stdin=gzip.stdout, check=True)
            finally:
                gzip.stdout.close()
    if tar.returncode or gzip.returncode:
        raise RuntimeError("tar failed")


def newest_wal(wal):
    import re
    return sorted(p for p in wal.iterdir() if re.fullmatch("[A-F0-9]{24}", p.name))


def clean_work(home):
    # The systemd oneshot never overlaps itself. Remove abandoned plaintext
    # from an interrupted run before allocating another staging directory.
    for abandoned in (home / "work").glob("stage-*"):
        shutil.rmtree(abandoned)


def trim(home, reserve=0):
    out = home / "out"
    paths = batches(out)
    groups = {}
    size = reserve
    for path in paths:
        groups.setdefault(read(path)["base"], []).append(path)
        size += (path / "data.age").stat().st_size
    while len(groups) > 2 or (len(groups) > 1 and size > CAP):
        # Remove old generations from the tail so an interruption leaves
        # a usable prefix. Never discard the current generation.
        for path in reversed(groups.pop(min(groups))):
            size -= (path / "data.age").stat().st_size
            shutil.rmtree(path)
            (home / ("index-" + path.name)).unlink(missing_ok=True)
    return size


def sync_directory(directory):
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def collect(home, files, key, full, now):
    clean_work(home)
    wal, out = home / "wal", home / "out"
    recipient = key.read_text().strip()
    pin = sha_text(recipient)
    paths = batches(out)
    previous = read(paths[-1]) if paths else None
    if previous and previous["at"] // 3600 >= now // 3600:
        return
    if not previous and not full:
        return  # Wait for the first 03:00 base without switching WAL.
    if not full and trim(home, 1) > CAP:
        raise RuntimeError("spool full")
    if shutil.disk_usage(home).free < 8 * 1024 * MiB:
        raise RuntimeError("disk guard")
    if query("SELECT current_setting('wal_segment_size'),pg_is_in_recovery(),"
             "current_setting('full_page_writes')") != "16MB|f|on":
        raise RuntimeError("unsupported server")
    if not full and query(f"SELECT active FROM pg_replication_slots WHERE slot_name='{SLOT}'") != "t":
        raise RuntimeError("receiver unavailable")
    system = query("SELECT system_identifier FROM pg_control_system()")
    batch = stamp(now)
    if full:
        previous = None
    with tempfile.TemporaryDirectory(dir=home / "work", prefix="stage-") as tmp:
        payload, stage = Path(tmp) / "payload", Path(tmp) / "stage"
        payload.mkdir()
        stage.mkdir()
        if full:
            if query("SELECT count(*) FROM pg_tablespace WHERE spcname NOT IN ('pg_default','pg_global')") != "0":
                raise RuntimeError("external tablespaces")
            base = payload / "base"
            subprocess.run(["pg_basebackup", "-w", "-D", base, "-X", "stream", "--checkpoint=spread",
                            "--max-rate=8192", "--manifest-checksums=SHA256"], check=True)
            subprocess.run(["pg_verifybackup", base], check=True)
            last = wal_position(base)
            old = {}
        else:
            last = query("SELECT pg_walfile_name(pg_switch_wal())")
            old = json.loads((home / ("index-" + previous["id"])).read_text())
            if old["id"] != previous["id"]:
                raise RuntimeError("inventory gap")
            old = old["files"]
            (payload / "wal").mkdir()
            deadline = time.monotonic() + 60
            for name in segments(previous["last"], last):
                src = wal / name
                while not src.exists() and time.monotonic() < deadline:
                    time.sleep(.5)
                if src.stat().st_size != SEG or src.is_symlink():
                    raise ValueError("missing WAL")
                os.link(src, payload / "wal" / name)
        files_ok = False
        for attempt in range(3):
            try:
                inventory = runtime(files, payload, old)
                files_ok = True
                break
            except (OSError, ValueError):
                if (payload / "files").exists():
                    shutil.rmtree(payload / "files")
                time.sleep(1)
        if not files_ok:
            # Ship a usable database point even if the shared runtime files
            # are unstable. The next delta compares with the last good inventory.
            inventory = old
            (payload / "inventory.json").write_text(json.dumps(old))
        settings = query("SELECT name,setting FROM pg_settings WHERE name IN "
                         "('max_connections','max_worker_processes','max_wal_senders',"
                         "'max_prepared_transactions','max_locks_per_transaction')")
        (payload / "settings").write_text(settings)
        meta = dict(version=2, filesOK=files_ok, at=now, id=batch, recipient=pin, system=system, last=last,
                    parent=previous["sha"] if previous else None,
                    base=previous["base"] if previous else batch)
        (payload / "batch.json").write_text(json.dumps(meta))
        blob = stage / "data.age"
        pack(payload, blob, recipient)
        digest, parts = checksums(blob)
        meta.update(size=blob.stat().st_size, sha=digest, parts=parts)
        validate(meta, previous, pin)
        (stage / "manifest.json").write_text(json.dumps(meta))
        # Export only encrypted bundles through the restricted account.
        stage.chmod(0o750)
        for item in stage.iterdir():
            item.chmod(0o640)
            with item.open("rb") as stream:
                os.fsync(stream.fileno())
        if not full and trim(home, meta["size"]) > CAP:
            raise RuntimeError("generation exceeds spool limit")
        sync_directory(stage)
        cache = home / "inventory.next"
        cache.write_text(json.dumps({"id": batch, "files": inventory}))
        with cache.open("rb") as stream:
            os.fsync(stream.fileno())
        cache.replace(home / ("index-" + batch))
        sync_directory(home)
        stage.rename(out / batch)
        sync_directory(out)
        # Retain the latest segment as pg_receivewal's restart cursor.
        for path in newest_wal(wal)[:-1]:
            if path.name[:8] == last[:8] and path.name <= last:
                path.unlink()
        trim(home)


def sha_text(value):
    import hashlib
    return hashlib.sha256(value.encode()).hexdigest()


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:] == ["--clean"]:
        clean_work(HOME)
        sys.exit(0)
    at = int(time.time())
    collect(HOME, FILES, KEY, (at // 3600 + 8) % 24 == 3, at)
