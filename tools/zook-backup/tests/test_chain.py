import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

import backup
import chain
import physical


class ChainTest(unittest.TestCase):
    def test_ranges(self):
        self.assertEqual(chain.segments("0000000100000000000000FF","000000010000000100000000"),
                         ["000000010000000100000000"])
        for bad in ("000000020000000000000001", "000000010000000000000000",
                    "000000010000000000000100"):
            with self.assertRaises(ValueError):
                chain.segments("000000010000000000000001",bad)

    def test_stagger(self):
        now = 20000 * 86400 + 19 * 3600
        self.assertTrue(backup.due({}, now))
        self.assertFalse(backup.due({}, now, start_hour=5))
        self.assertTrue(backup.due({}, now+7200, start_hour=5))

    def test_resumable_parts(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            name = chain.stamp(100)
            src = root / "out" / name
            src.mkdir(parents=True)
            data = os.urandom(chain.PART_SIZE + 4096)
            blob = src / "data.age"
            blob.write_bytes(data)
            digest, parts = chain.checksums(blob)
            meta = dict(id=name, size=len(data), sha=digest, parts=parts)
            tmp = root / (".pull-"+digest)
            tmp.mkdir()
            offset = chain.PART_SIZE-1000
            (tmp/"data.age").write_bytes(data[:offset])
            cmd = [sys.executable, "-c", """
import deliver,sys,pathlib
deliver.HOME=pathlib.Path(sys.argv[1])
deliver.time.sleep=lambda _:None
with (deliver.HOME/'offsets').open('a') as f:
    print(sys.argv[2].split()[-1],file=f)
deliver.deliver(sys.argv[2])
""",d]
            physical.fetch(cmd, root, meta, lambda:None)
            self.assertEqual((root/name/"data.age").read_bytes(),data)
            self.assertEqual((root/"offsets").read_text().splitlines(),[str(offset), str(chain.PART_SIZE)])
            (root/name/"data.age").write_bytes(b"x"*len(data))
            with self.assertRaises(ValueError):
                physical.fetch(cmd,root,meta,lambda:None)

    def test_cut_off(self):
        with tempfile.TemporaryDirectory() as d:
            data = b"sample"
            h = hashlib.sha256(data).hexdigest()
            meta = dict(id=chain.stamp(10), size=len(data), sha=h, parts=[h])
            def send(buf):
                physical.fetch([sys.executable, "-c", f"import sys;sys.stdout.buffer.write({buf!r})"],
                               Path(d),meta,lambda:None)
            with self.assertRaises(ValueError):
                send(b"sa")
            with self.assertRaises(ValueError):
                send(b"xxxx")
            send(data)
            self.assertEqual((Path(d)/meta["id"]/"data.age").read_bytes(),data)

    def test_pause_before_part(self):
        with tempfile.TemporaryDirectory() as d:
            digest = hashlib.sha256(b"data").hexdigest()
            meta = dict(id=chain.stamp(10), size=4, sha=digest, parts=[digest])
            self.assertFalse(physical.fetch(["never-run"],Path(d),meta,lambda:None,deadline=0))
            self.assertFalse((Path(d)/meta["id"]).exists())

    def test_preflight_and_corrupt_history(self):
        from unittest.mock import patch
        import time
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            state = {"schedule":"trial"}
            now = int(time.time())
            status = dict(receiver={"time":now,"warning":False},batches=[])
            with patch.object(physical.subprocess, "check_output", side_effect=lambda *a,**k:json.dumps(status)):
                physical.sync([],root,"key",state,lambda:None,True)
                self.assertIn("waitingSince",state)
                paths = root/"physical"
                self.assertEqual(list(paths.iterdir()),[])
                for t in [now-86400,now]:
                    batch = chain.stamp(t)
                    dest = paths/batch
                    dest.mkdir()
                    blob = dest/"data.age"
                    blob.write_bytes(b"test")
                    digest, parts = chain.checksums(blob)
                    meta = dict(id=batch,at=t,base=batch,size=4,sha=digest,parts=parts,version=2,
                                parent=None,recipient="key",last="000000010000000000000001",filesOK=True)
                    status["batches"].append(meta)
                    (dest/"manifest.json").write_text(json.dumps(meta))
                (paths/chain.stamp(now-86400)/"data.age").write_bytes(b"oops")
                physical.sync([],root,"key",state,lambda:None,True)
                self.assertEqual(state["lastPhysical"],now)
                self.assertTrue(state["historyWarning"])
