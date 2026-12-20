"""Offline only. Materialize a validated chain into a new, isolated directory."""
import json
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

from chain import batches, check_file, read, segments, sha, validate


def restore(source, end, identity, dest):
    last = read(source / end)
    paths = [p for p in batches(source) if last["base"] <= p.name <= end]
    if not paths or paths[-1].name != end:
        raise ValueError("missing target")
    dest.mkdir(mode=0o700)
    pg = dest / "pg"
    files = dest / "files"
    wal = dest / "wal"
    files.mkdir()
    wal.mkdir()
    previous = None
    limits = {}
    for path in paths:
        meta = read(path)
        validate(meta, previous, last["recipient"])
        check_file(path, meta)
        package = dest / "package"
        package.mkdir()
        with subprocess.Popen(["age", "-d", "-i", identity, path / "data.age"],
                              stdout=subprocess.PIPE) as proc:
            try:
                with tarfile.open(fileobj=proc.stdout, mode="r|gz") as tar:
                    for member in tar:
                        if not (member.isdir() or member.isreg()):
                            raise ValueError("non-regular archive entry")
                        tar.extract(member, package, filter="data")
                while proc.stdout.read(65536):
                    pass
            finally:
                proc.stdout.close()
        if proc.returncode:
            raise ValueError("decryption failed")
        inside = json.loads((package / "batch.json").read_text())
        if inside != {k:v for k,v in meta.items() if k not in ("size","sha","parts")}:
            raise ValueError("manifest mismatch")
        if previous is None:
            (package / "base").rename(pg)
            pg.chmod(0o700)
            subprocess.run(["pg_verifybackup", pg], check=True)
        else:
            for name in segments(previous["last"], meta["last"]):
                (package / "wal" / name).rename(wal / name)
        for line in (package / "settings").read_text().splitlines():
            name, value = line.split("|")
            if name not in {"max_connections","max_worker_processes","max_wal_senders",
                            "max_prepared_transactions","max_locks_per_transaction"}:
                raise ValueError("unexpected parameter")
            limits[name] = max(int(value), limits.get(name, 0))
        index = json.loads((package / "inventory.json").read_text())
        for old in files.rglob("*"):
            if old.is_file() and str(old.relative_to(files)) not in index:
                old.unlink()
        for key, digest in index.items():
            if Path(key).is_absolute() or ".." in Path(key).parts:
                raise ValueError("invalid path")
            delta = package / "files" / key
            target = files / key
            if delta.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                delta.replace(target)
            if sha(target) != digest:
                raise ValueError("file mismatch")
        previous = meta
        shutil.rmtree(package)
    # Debian keeps config outside PGDATA. Never reuse production network,
    # archive or preload settings during a drill.
    for name in ("postgresql.conf", "postgresql.auto.conf", "pg_hba.conf", "pg_ident.conf"):
        if (pg / name).exists():
            (pg / name).rename(dest / ("original-" + name))
    (pg / "postgresql.conf").write_text(
        "listen_addresses = ''\nhot_standby = off\nunix_socket_permissions = 0700\n"
        "unix_socket_directories = '.'\nrestore_command = 'cp ../wal/%f %p'\n" +
        "".join(f"{k} = {v}\n" for k,v in limits.items()))
    (pg / "pg_hba.conf").write_text("local all all peer\n")
    (pg / "pg_ident.conf").touch()
    (pg / "postgresql.auto.conf").touch()
    if not last["filesOK"]:
        (dest / "FILES_INCOMPLETE").touch()
        print("Warning: database only, file inventory incomplete", file=sys.stderr)
    (pg / "recovery.signal").touch()
    (dest / "READY").touch()


if __name__ == "__main__":
    src, target, identity, dest = sys.argv[1:]
    restore(Path(src), target, Path(identity), Path(dest))
