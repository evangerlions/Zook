import hashlib
import json
import os
import shutil
import subprocess
import time
import tempfile
from pathlib import Path

from guard import ProgressReader
from chain import MiB, PART_SIZE, batches, check_file, read, validate


def fetch(cmd, directory, meta, check, deep=True, deadline=None):
    dest = directory / meta["id"]
    if dest.exists():
        if dest.is_symlink() or read(dest) != meta:
            raise ValueError("conflicting batch")
        if deep:
            check_file(dest, meta)
        elif (dest / "data.age").is_symlink() or (dest / "data.age").stat().st_size != meta["size"]:
            raise ValueError("invalid local batch")
        return
    stage = directory / (".pull-" + meta["sha"])
    if stage.is_symlink():
        raise ValueError("invalid staging directory")
    stage.mkdir(mode=0o700, exist_ok=True)
    blob = stage / "data.age"
    if blob.is_symlink():
        raise ValueError("invalid staging file")
    offset = blob.stat().st_size if blob.exists() else 0
    if offset > meta["size"]:
        blob.unlink()
        raise ValueError("oversized partial")
    # Request byte ranges from immutable ciphertext. Only one SSH process
    # runs at a time. A timeout leaves the exact byte offset on the SSD.
    with blob.open("a+b") as f:
        for index, digest in enumerate(meta["parts"]):
            start = index * PART_SIZE
            end = min(start + PART_SIZE, meta["size"])
            if offset < end:
                if deadline is not None and time.monotonic() >= deadline:
                    return False
                check()
                with subprocess.Popen(cmd + ["fetch-v2 %s %d" % (meta["id"], offset)],
                                      stdout=subprocess.PIPE, stdin=subprocess.DEVNULL) as child:
                    try:
                        stream = ProgressReader(child.stdout)
                        while offset < end:
                            check()
                            data = stream.read(min(end - offset, MiB))
                            if not data:
                                raise ValueError("short transfer")
                            f.write(data)
                            offset += len(data)
                        if stream.read(1) or child.wait(timeout=15):
                            raise ValueError("bad transfer")
                    finally:
                        if child.poll() is None:
                            child.kill()
                f.flush()
                os.fsync(f.fileno())
            f.seek(start)
            if hashlib.sha256(f.read(end - start)).hexdigest() != digest:
                f.truncate(start)
                raise ValueError("part checksum mismatch")
            f.seek(0, os.SEEK_END)
    try:
        check_file(stage, meta)
    except ValueError:
        blob.unlink()
        raise
    (stage / "manifest.json").unlink(missing_ok=True)
    with (stage / "manifest.json").open("x") as f:
        json.dump(meta, f)
        f.flush()
        os.fsync(f.fileno())
    check()
    stage.rename(dest)


def prune(directory):
    generations = {}
    for path in batches(directory):
        item = read(path)
        if item["version"] == 2:
            generations.setdefault(item["base"], []).append(path)
    for key in sorted(generations)[:-7]:
        paths = generations[key]
        if not any((path / "KEEP").exists() for path in paths):
            for path in reversed(paths):
                shutil.rmtree(path)


def sync(cmd, root, pin, state, check, cleanup):
    directory = root / "physical"
    if directory.is_symlink():
        raise ValueError("unexpected symlink")
    directory.mkdir(exist_ok=True, mode=0o700)
    status = json.loads(subprocess.check_output(cmd + ["index-v2"], timeout=30))
    now = int(time.time())
    state["walWarning"] = status["receiver"]["warning"] or abs(now - status["receiver"]["time"]) > 120
    entries = status["batches"]
    if not entries:
        if state.get("schedule") == "trial" and not state.get("lastBase"):
            # Test a real write from launchd. macOS may allow stat() on a
            # removable volume even when the agent cannot create a file.
            with tempfile.TemporaryDirectory(dir=directory) as scratch:
                probe = Path(scratch) / "probe"
                probe.write_bytes(b"ok")
                if probe.read_bytes() != b"ok":
                    raise OSError("volume probe failed")
            state.setdefault("waitingSince", now)
            return
        raise ValueError("no published base")
    # Leave time to finish the current part before the process alarm.
    deadline = time.monotonic() + 38 * 60
    groups = {}
    for item in entries:
        groups.setdefault(item["base"], []).append(item)
    deep = state.get("verifiedDay") != now // 86400
    newest = max(groups)
    state["historyWarning"] = False
    for base in sorted(groups, reverse=True):
        previous = None
        try:
            if base != newest and not (directory / base).exists():
                continue
            for item in groups[base]:
                validate(item, previous, pin)
                if item["at"] > now + 60:
                    raise ValueError("clock skew")
                previous = item
                if fetch(cmd, directory, item, check, deep or state.get("retryHistory"), deadline) is False:
                    return
                if base == newest:
                    if not item["parent"]:
                        state["lastBase"] = item["at"]
                    state["lastPhysical"] = item["at"]
                    state["filesIncomplete"] = not item["filesOK"]
        except (ValueError, OSError):
            if base == newest:
                raise
            state["historyWarning"] = True
    state["retryHistory"] = state["historyWarning"]
    state["verifiedDay"] = now // 86400
    if cleanup and not state["historyWarning"]:
        prune(directory)
        live = {".pull-" + item["sha"] for item in entries}
        for path in directory.glob(".pull-*"):
            if (path.name not in live and len(path.name) == 70 and not path.is_symlink()
                    and path.is_dir() and now - path.stat().st_mtime > 3 * 86400):
                shutil.rmtree(path)
