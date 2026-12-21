"""Forced SSH command. Only age ciphertext and framing go to stdout."""
import fcntl
import hashlib
import os
from pathlib import Path
import struct
import subprocess
import sys
import time

from layout import BLOCK, MAGIC, PARTS

ROOT = Path("/var/lib/zook/appRunData")
RECIPIENT = Path("/etc/zook-backup/recipient")


def producer(name, root):
    if name.endswith(".dump"):
        return ["pg_dump", "-Fc", "--no-password", "--lock-wait-timeout=3s", name[:-5]]
    if name == "roles.sql":
        return ["pg_dumpall", "--no-password", "--roles-only", "--no-role-passwords"]
    tar = ["tar", "-czf", "-", "-C", str(root)]
    if name == "runtime.tar.gz":
        return tar + ["--exclude=./feedback", "."]
    if (root / "feedback").is_symlink():
        raise ValueError("feedback symlink")
    if not (root / "feedback").is_dir():
        raise ValueError("missing feedback")
    return tar + ["feedback"]


def send(name, root, recipient, output, rate):
    digest = hashlib.sha256()
    try:
        command = producer(name, root)
        process = subprocess.Popen(command, stdout=subprocess.PIPE)
    except (ValueError, OSError):
        # Unavailable attachment storage must not prevent the subsequent DB dump.
        output.write(struct.pack("!I", 0) + digest.digest() + b"N")
        output.flush()
        return False
    with process as source:
        try:
            with subprocess.Popen(["age", "-r", recipient], stdin=source.stdout,
                                  stdout=subprocess.PIPE) as cipher:
                source.stdout.close()
                try:
                    while True:
                        started = time.monotonic()
                        chunk = cipher.stdout.read(min(BLOCK, 16384))
                        if not chunk:
                            break
                        output.write(struct.pack("!I", len(chunk)))
                        output.write(chunk)
                        digest.update(chunk)
                        time.sleep(max(0, len(chunk) / rate - (time.monotonic() - started)))
                finally:
                    cipher.stdout.close()
            good = not cipher.returncode and not source.wait()
        finally:
            source.stdout.close()
    # Even a failed producer can yield a valid age file. Never bless that stream.
    output.write(struct.pack("!I", 0))
    output.write(digest.digest() + (b"Y" if good else b"N"))
    output.flush()
    return good


def export(root, recipient, output, rate=128*1024):
    output.write(MAGIC + hashlib.sha256(recipient.encode()).digest())
    ok = True
    for name in PARTS:
        ok = send(name, root, recipient, output, rate) and ok
    return ok


if __name__ == "__main__":
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    if os.getuid() == 0:
        sys.exit(2)
    os.environ.clear()
    os.environ.update(PATH="/usr/bin:/bin", PGHOST="/var/run/postgresql",
                      PGOPTIONS="-c default_transaction_read_only=on", PGCONNECT_TIMEOUT="10")
    os.nice(10)
    with open(RECIPIENT, "rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if command != "export-v1":
            from deliver import deliver
            deliver(command)
            sys.exit(0)
        sys.exit(0 if export(ROOT, lock.read().decode().strip(), sys.stdout.buffer) else 1)
