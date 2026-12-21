"""No path arguments or database access. Caller can read only published ciphertext."""
import json
import os
import re
import sys
import time
from pathlib import Path

from chain import PART_SIZE, batches, read

HOME = Path("/var/lib/zookwal")


def deliver(command):
    out = HOME / "out"
    if command == "index-v2":
        status = json.loads((HOME / "receiver.json").read_text())
        print(json.dumps({"batches": [read(p) for p in batches(out)], "receiver": status}))
        return
    match = re.fullmatch(r"fetch-v2 (\d{8}T\d{6}Z) ([0-9]{1,10})", command)
    if not match:
        raise ValueError("invalid request")
    path = out / match[1]
    if path not in batches(out):
        raise ValueError("unknown batch")
    offset = int(match[2])
    with (path / "data.age").open("rb") as f:
        end = min(os.fstat(f.fileno()).st_size, (offset // PART_SIZE + 1) * PART_SIZE)
        if offset >= end:
            raise ValueError("invalid offset")
        f.seek(offset)
        while f.tell() < end:
            chunk = f.read(min(16384, end - f.tell()))
            if not chunk:
                raise ValueError("truncated batch")
            sys.stdout.buffer.write(chunk)
            time.sleep(len(chunk) / (128 * 1024))
