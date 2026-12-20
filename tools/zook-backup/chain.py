"""Physical chains. A daily generation and all its hourly deltas are one retention unit."""
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path

SEG = 16 * 1024 * 1024
MiB = 1024 * 1024
PART_SIZE = 16 * MiB
STAMP = "%Y%m%dT%H%M%SZ"


def stamp(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime(STAMP)


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(MiB), b""):
            h.update(chunk)
    return h.hexdigest()


def checksums(path):
    whole, parts = hashlib.sha256(), []
    with path.open("rb") as f:
        for data in iter(lambda: f.read(PART_SIZE), b""):
            whole.update(data)
            parts.append(hashlib.sha256(data).hexdigest())
    return whole.hexdigest(), parts


def split(segment):
    if not re.fullmatch("[0-9A-F]{24}", segment) or int(segment[-8:], 16) >= 256:
        raise ValueError("bad segment")
    return segment[:8], int(segment[8:16], 16) * 256 + int(segment[-8:], 16)


def segments(previous, last):
    timeline, start = split(previous)
    other, end = split(last)
    if other != timeline or not 0 <= end - start <= 128:
        raise ValueError("timeline, rewind or backlog")
    return [f"{timeline}{i//256:08X}{i%256:08X}" for i in range(start+1, end+1)]


def validate(meta, previous, pin):
    if (meta["version"] != 2 or meta["recipient"] != pin or meta["id"] != stamp(meta["at"])
            or not re.fullmatch("[a-f0-9]{64}", meta["sha"]) or not 0 < meta["size"] <= 2**31):
        raise ValueError("invalid manifest")
    if (len(meta["parts"]) != (meta["size"] + PART_SIZE - 1) // PART_SIZE
            or not all(re.fullmatch("[0-9a-f]{64}", h) for h in meta["parts"])):
        raise ValueError("bad part list")
    split(meta["last"])
    if previous is None:
        if meta["parent"] is not None or meta["base"] != meta["id"]:
            raise ValueError("missing base")
    else:
        if (meta["parent"] != previous["sha"] or meta["base"] != previous["base"]
                or meta["at"] <= previous["at"] or meta["system"] != previous["system"]):
            raise ValueError("broken chain")
        segments(previous["last"], meta["last"])


def batches(root):
    return sorted(p for p in root.iterdir() if re.fullmatch(r"\d{8}T\d{6}Z", p.name)
                  and p.is_dir() and not p.is_symlink())


def read(path):
    item = json.loads((path / "manifest.json").read_text())
    if item["id"] != path.name:
        raise ValueError("batch name mismatch")
    return item


def check_file(path, meta):
    blob = path / "data.age"
    if blob.is_symlink() or blob.stat().st_size != meta["size"] or sha(blob) != meta["sha"]:
        raise ValueError("bad ciphertext")
