"""Offline only. Compare restored DB references with both archives without extracting paths."""
import csv
import hashlib
import json
import subprocess
import sys
import tarfile
from pathlib import Path

from archive import verify
from layout import BLOCK, CORE


def inventory(path, identity):
    items = {}
    with subprocess.Popen(["age", "-d", "-i", identity, path], stdout=subprocess.PIPE) as decrypt:
        try:
            with tarfile.open(fileobj=decrypt.stdout, mode="r|gz") as archive:
                for entry in archive:
                    if entry.isdir():
                        continue
                    name = Path(entry.name)
                    if (not entry.isfile() or name.is_absolute() or ".." in name.parts
                            or not entry.name.startswith("feedback/") or entry.name in items):
                        raise ValueError("unexpected archive member")
                    h = hashlib.sha256()
                    with archive.extractfile(entry) as data:
                        for chunk in iter(lambda: data.read(BLOCK), b""):
                            h.update(chunk)
                    items[entry.name] = (entry.size, h.digest())
            while decrypt.stdout.read(BLOCK):
                pass
        finally:
            decrypt.stdout.close()
    if decrypt.returncode:
        raise ValueError("decryption failed")
    return items


def audit(directory, identity, rows):
    verify(directory, partial=directory.name.endswith(".partial"))
    files = json.loads((directory / "manifest.json").read_text())["files"]
    if not set(CORE) <= files.keys():
        raise ValueError("no complete production set")
    copies = [inventory(directory / (name + ".age"), identity) for name in (CORE[0], CORE[2])]
    count = 0
    for name, size in rows:
        variants = {copy[name] for copy in copies if name in copy}
        if len(variants) != 1 or variants.pop()[0] != int(size):
            raise ValueError("missing, conflicting or wrong-sized attachment")
        count += 1
    return count


if __name__ == "__main__":
    try:
        with open(sys.argv[3], newline="") as f:
            print("References checked:", audit(Path(sys.argv[1]), sys.argv[2], csv.reader(f)))
    except Exception as error:
        sys.exit("Audit failed: " + type(error).__name__)
