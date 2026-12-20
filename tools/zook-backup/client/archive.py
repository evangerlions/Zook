import hashlib
import json
import os
import re
import struct
from datetime import datetime

from layout import BLOCK, MAGIC, PARTS

STAMP = "%Y%m%dT%H%M%SZ"


def exact(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise ValueError("truncated stream")
    return data


def receive(stream, directory, check_space, fingerprint, entries):
    if exact(stream, len(MAGIC)) != MAGIC:
        raise ValueError("wrong protocol")
    if exact(stream, 32).hex() != fingerprint:
        raise ValueError("unexpected recipient")
    for name in PARTS:
        digest = hashlib.sha256()
        target = directory / (name + ".age")
        with target.open("xb") as out:
            while True:
                length, = struct.unpack("!I", exact(stream, 4))
                if not length:
                    break
                if length > BLOCK:
                    raise ValueError("oversized frame")
                if out.tell() % (16 * 1024 * 1024) < BLOCK:
                    check_space()
                data = exact(stream, length)
                digest.update(data)
                out.write(data)
            out.flush()
            os.fsync(out.fileno())
            size = out.tell()
        if exact(stream, 32) != digest.digest():
            raise ValueError("transfer checksum")
        flag = exact(stream, 1)
        if flag == b"N":
            target.unlink()
            continue
        if flag != b"Y" or not size:
            raise ValueError("invalid completion")
        entries[name] = {"bytes": size, "sha256": digest.hexdigest()}
    if stream.read(1):
        raise ValueError("trailing data")
    return entries


def verify(directory, partial=False):
    entries = json.loads((directory / "manifest.json").read_text())["files"]
    if not entries or not set(entries) <= set(PARTS) or (not partial and set(entries) != set(PARTS)):
        raise ValueError("incomplete batch")
    for name in entries:
        path = directory / (name + ".age")
        if path.is_symlink() or not path.stat().st_size:
            raise ValueError("invalid archive")
        h = hashlib.sha256()
        with path.open("rb") as f:
            for chunk in iter(lambda: f.read(BLOCK), b""):
                h.update(chunk)
        if entries[name] != {"bytes": path.stat().st_size, "sha256": h.hexdigest()}:
            raise ValueError("checksum mismatch")


def batches(root, partial=False):
    pattern = r"\d{8}T\d{6}Z" + (r"\.partial" if partial else "")
    return sorted((p for p in root.iterdir() if re.fullmatch(pattern, p.name)
                   and not p.is_symlink() and p.is_dir() and (p / "manifest.json").is_file()),
                  reverse=True)


def expired(paths):
    # One newest complete batch per UTC calendar bucket. Never prune partial batches here.
    protected = set()
    for fmt, count in [("%Y%m%d%H", 48), ("%Y%m%d", 30), ("%G%V", 12), ("%Y%m", 12)]:
        seen = set()
        for path in paths:
            key = datetime.strptime(path.name, STAMP).strftime(fmt)
            if key not in seen and len(seen) < count:
                protected.add(path)
                seen.add(key)
    return [p for p in paths if p not in protected and not (p / "KEEP").exists()]
