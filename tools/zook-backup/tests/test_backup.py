import hashlib
import json
import struct
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import archive
import backup
from layout import MAGIC, PARTS

PIN = b"x" * 32
DATA = b"encrypted"
FRAME = struct.pack("!I", len(DATA)) + DATA + bytes(4) + hashlib.sha256(DATA).digest()
OK = FRAME + b"Y"
STAMP = "20260101T000000Z"


class Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def transfer(self, frames, pin=PIN, status=0):
        data = MAGIC + pin + frames
        cmd = [sys.executable, "-c", f"import sys;sys.stdout.buffer.write({data!r});sys.exit({status})"]
        return backup.transfer(cmd, self.root, STAMP, lambda: None, PIN.hex())

    def test_wrong_recipient(self):
        with self.assertRaises(ValueError):
            self.transfer(OK, bytes(32))
        self.assertFalse(list(self.root.iterdir()))

    def test_corrupt_frame(self):
        with self.assertRaises(ValueError):
            self.transfer(OK.replace(DATA, b"X" * len(DATA)))

    def test_cut_off(self):
        files, partial = self.transfer(OK * 2 + OK[:6])
        self.assertTrue(partial)
        self.assertEqual(list(files), list(PARTS[:2]))
        self.assertFalse(archive.batches(self.root))
        archive.verify(archive.batches(self.root, True)[0], partial=True)

    def test_failed_producer(self):
        files, partial = self.transfer(OK * (len(PARTS)-1) + FRAME + b"N", status=1)
        self.assertTrue(partial)
        self.assertNotIn(PARTS[-1], files)

    def test_failed_transport(self):
        self.assertTrue(self.transfer(OK * len(PARTS), status=255)[1])

    def test_tamper(self):
        self.assertFalse(self.transfer(OK * len(PARTS))[1])
        path = self.root / STAMP
        (path / (PARTS[0] + ".age")).write_bytes(b"changed")
        with self.assertRaises(ValueError):
            archive.verify(path)

    def test_retention(self):
        paths = [self.root / (datetime(2026,1,1)-timedelta(hours=i)).strftime(archive.STAMP)
                 for i in range(9000)]
        paths[200].mkdir()
        (paths[200] / "KEEP").touch()
        kept = set(paths) - set(archive.expired(paths))
        self.assertTrue(set(paths[:48]) <= kept)
        self.assertIn(paths[200], kept)
        self.assertLessEqual(len(kept), 103)
        self.assertGreaterEqual(len({p.name[:6] for p in kept}), 12)

    def test_no_volume(self):
        with patch.object(backup, "HOME", self.root), patch.object(backup, "volume", side_effect=OSError):
            with self.assertRaises(OSError):
                backup.run({"uuid": "fake"}, False)
            backup.run({"uuid": "fake"}, True)
            state = json.loads((self.root / "status.json").read_text())
            self.assertEqual(state["failures"], 1)
            self.assertNotIn("lastSuccess", state)

    def test_partial_pruning(self):
        for i in range(5):
            path = self.root / f"20260101T0{i}0000Z.partial"
            path.mkdir()
            backup.atomic(path / "manifest.json", {"version": 1, "started": path.name[:16],
                          "files": dict.fromkeys(PARTS)})
            if i == 0:
                (path / "KEEP").touch()
        backup.prune(self.root, True)
        self.assertEqual([p.name[10] for p in archive.batches(self.root, True)], ["4","3","0"])

    def test_daily(self):
        for hour in range(24):
            now = 20000 * 86400 + hour * 3600
            self.assertEqual(backup.due({}, now), hour == 19)
            self.assertFalse(backup.due({"attempt":now}, now+299))

    def test_weekly(self):
        for i in range(7):
            now = (20000+i)*86400 + 19*3600
            self.assertEqual(backup.due({}, now, True), i == 1)
