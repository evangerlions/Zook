import os
import signal
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from guard import DiskPreflightTimeout, ProgressReader, TransferStalled, preflight


class GuardTests(unittest.TestCase):
    def test_preflight_cleans_up_and_preserves_total_deadline(self):
        original = signal.getsignal(signal.SIGALRM)
        with tempfile.TemporaryDirectory() as root:
            signal.alarm(45)
            try:
                preflight(Path(root))
                self.assertEqual(list(Path(root).iterdir()), [])
                with patch("guard.os.fsync", side_effect=lambda _: time.sleep(1)):
                    with self.assertRaises(DiskPreflightTimeout):
                        preflight(Path(root), seconds=0.05)
                self.assertEqual(list(Path(root).iterdir()), [])
                self.assertEqual(signal.getsignal(signal.SIGALRM), original)
                self.assertTrue(0 < signal.getitimer(signal.ITIMER_REAL)[0] < 45)
            finally:
                signal.alarm(0)

    def test_partial_frame_stalls_and_fresh_reader_can_resume(self):
        read, write = os.pipe()
        with os.fdopen(read, "rb") as stream, os.fdopen(write, "wb", buffering=0) as sender:
            sender.write(b"x")
            with self.assertRaises(TransferStalled):
                ProgressReader(stream, 0.05).read(2)
            sender.write(b"xy")
            sender.close()
            reader = ProgressReader(stream)
            self.assertEqual(reader.read(2), b"xy")
            self.assertEqual(reader.read(1), b"")

    def test_physical_stall_keeps_verified_offset_for_next_poll(self):
        import hashlib
        import sys
        import chain
        import physical

        data = b"a" * chain.MiB + b"end"
        digest = hashlib.sha256(data).hexdigest()
        meta = dict(id=chain.stamp(100), size=len(data), sha=digest, parts=[digest])
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            stalled = [sys.executable, "-c",
                       "import sys,time; sys.stdout.buffer.write(b'a'*1048576); sys.stdout.flush(); time.sleep(5)"]
            with patch.object(physical, "ProgressReader", lambda stream: ProgressReader(stream, 0.5)):
                with self.assertRaises(TransferStalled):
                    physical.fetch(stalled, root, meta, lambda: None)
            self.assertFalse((root / meta["id"]).exists())
            resume = [sys.executable, "-c",
                      "import sys; assert sys.argv[1].endswith(' 1048576'); sys.stdout.buffer.write(b'end')"]
            physical.fetch(resume, root, meta, lambda: None)
            self.assertEqual((root / meta["id"] / "data.age").read_bytes(), data)
