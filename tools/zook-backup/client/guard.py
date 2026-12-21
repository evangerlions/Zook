"""Bound local disk preflight and stalled reads without extending the job deadline."""
import os
import select
import signal
import tempfile
import time
from pathlib import Path


class DiskPreflightTimeout(TimeoutError):
    pass


class TransferStalled(TimeoutError):
    pass


def preflight(directory, seconds=12):
    def expired(*_):
        raise DiskPreflightTimeout()

    started = time.monotonic()
    remaining, interval = signal.setitimer(signal.ITIMER_REAL, 0)
    original = signal.signal(signal.SIGALRM, expired)
    try:
        signal.setitimer(signal.ITIMER_REAL, min(remaining or seconds, seconds))
        with tempfile.TemporaryDirectory(prefix=".check-", dir=directory) as tmp:
            path = Path(tmp) / "probe"
            with path.open("xb") as stream:
                stream.write(b"ok")
                stream.flush()
                os.fsync(stream.fileno())
            if path.read_bytes() != b"ok":
                raise OSError("SSD preflight failed")
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, original)
        if remaining:
            left = remaining - (time.monotonic() - started)
            signal.setitimer(signal.ITIMER_REAL, max(left, 0.001), interval)


class ProgressReader:
    """Read exactly size bytes, allowing slow streams while bytes keep arriving."""
    def __init__(self, pipe, idle_seconds=120):
        self.fd = pipe.fileno()
        self.idle_seconds = idle_seconds

    def read(self, size):
        data = bytearray()
        while len(data) < size:
            if not select.select([self.fd], [], [], self.idle_seconds)[0]:
                raise TransferStalled()
            part = os.read(self.fd, size - len(data))
            if not part:
                break
            data.extend(part)
        return bytes(data)
