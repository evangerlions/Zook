"""Supervise one asynchronous, locally connected pg_receivewal process."""
import json
import os
import shutil
import subprocess
import time

from chain import MiB
from collect import CAP, HOME, SLOT, query


def guard():
    wal = sum(p.stat().st_size for p in (HOME / "wal").iterdir() if p.is_file())
    queued = sum(p.stat().st_size for p in (HOME / "out").glob("*/data.age"))
    slot = query("SELECT coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(),restart_lsn),0)::bigint "
                 f"FROM pg_replication_slots WHERE slot_name='{SLOT}' AND slot_type='physical'")
    if not slot:
        raise RuntimeError("missing slot")
    ok = wal < CAP and shutil.disk_usage(HOME).free >= 6 * 1024 * MiB
    status = {"time": int(time.time()), "warning": not ok or queued >= CAP or max(wal, int(slot)) >= 512 * MiB}
    path = HOME / "receiver.tmp"
    path.write_text(json.dumps(status))
    path.chmod(0o640)
    path.replace(HOME / "receiver.json")
    if not ok:
        raise RuntimeError("local staging guard")


if __name__ == "__main__":
    os.umask(0o077)
    if query("SELECT current_setting('synchronous_standby_names')='' AND "
             "(SELECT setting FROM pg_settings WHERE name='max_slot_wal_keep_size')='1024'") != "t":
        raise RuntimeError("unsafe replication settings")
    guard()
    with subprocess.Popen(["pg_receivewal", "-w", "--no-loop", "--synchronous",
                           "-D", HOME / "wal", "-S", SLOT]) as process:
        try:
            while process.poll() is None:
                time.sleep(5)
                guard()
            raise RuntimeError("receiver exited")
        finally:
            if process.poll() is None:
                process.terminate()
