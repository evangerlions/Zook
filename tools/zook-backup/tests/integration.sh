#!/bin/bash
# Only synthetic data, on a fresh Unix socket with TCP disabled.
set -euo pipefail
cd "$(dirname "$0")/.."
unset PGSERVICE PGDATABASE PGUSER PGHOSTADDR PGOPTIONS
export COPYFILE_DISABLE=1 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PWD:$PWD/client:$PWD/server"
umask 077
tmp=$(mktemp -d /tmp/zook-backup.XXXXXXXX)
export PGHOST="$tmp"
cleanup() {
  if [[ -f "$tmp/db/postmaster.pid" ]]; then pg_ctl -D "$tmp/db" -m fast -w stop >/dev/null; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
initdb -A trust -D "$tmp/db" >/dev/null
pg_ctl -D "$tmp/db" -o "-k $tmp -c listen_addresses=''" -l "$tmp/server.log" -w start
for db in zook_online zook_dev qudaka_online qudaka_dev zanalytics restored; do createdb "$db"; done
psql -X -v ON_ERROR_STOP=1 zook_online -c "create table orders(id integer primary key, paid integer); insert into orders values(1,99); create table zook_feedback_attachments(storage_path text,size_bytes bigint); insert into zook_feedback_attachments values('feedback/sample',5)"
mkdir -p "$tmp/data/feedback"
echo test > "$tmp/data/feedback/sample"
echo log > "$tmp/data/.hidden"
age-keygen -o "$tmp/key" 2>/dev/null
age-keygen -y "$tmp/key" > "$tmp/public"
python3 - "$tmp" <<'PY'
import sys, pathlib, backup, layout, hashlib
root = pathlib.Path(sys.argv[1])
cmd = [sys.executable, "-c", """
import export, sys, pathlib
root = pathlib.Path(sys.argv[1])
sys.exit(0 if export.export(root/'data', (root/'public').read_text().strip(), sys.stdout.buffer) else 1)
""", str(root)]
fp = hashlib.sha256((root/'public').read_bytes().strip()).hexdigest()
entries, partial = backup.transfer(cmd, root, "20260101T000000Z", lambda:None, fp)
if partial or len(entries) != len(layout.PARTS):
    raise SystemExit("unexpected partial")
(root/"data/feedback").rename(root/"data/unavailable")
entries, partial = backup.transfer(cmd, root, "20260101T010000Z", lambda:None, fp)
if not partial or "zook_online.dump" not in entries or "feedback-before.tar.gz" in entries:
    raise SystemExit("missing attachment isolation failed")
PY
decrypt() { age -d -i "$tmp/key" "$tmp/20260101T000000Z/$1.age"; }
decrypt zook_online.dump | pg_restore -e -d restored
test "$(psql -XAt restored -c 'select paid from orders where id=1')" = 99
test "$(decrypt feedback-after.tar.gz | tar -xzOf - feedback/sample)" = test
decrypt runtime.tar.gz | tar -tzf - |grep -F .hidden
psql -XAt -v ON_ERROR_STOP=1 restored -c 'COPY (SELECT storage_path,size_bytes FROM zook_feedback_attachments) TO STDOUT CSV' > "$tmp/refs"
python3 client/audit.py "$tmp/20260101T000000Z" "$tmp/key" "$tmp/refs"
echo 'feedback/missing,10' >> "$tmp/refs"
if python3 client/audit.py "$tmp/20260101T000000Z" "$tmp/key" "$tmp/refs" 2>/dev/null; then exit 1; fi
echo 'Restore passed'
