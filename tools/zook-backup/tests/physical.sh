#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
unset PGSERVICE PGDATABASE PGUSER PGHOSTADDR PGOPTIONS
export PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PWD:$PWD/client:$PWD/server" COPYFILE_DISABLE=1
umask 077
tmp=$(mktemp -d /tmp/zook-physical.XXXXXXXX)
export PGHOST="$tmp" PGPORT=52491
cleanup() {
  if [[ -n "${receiver:-}" ]]; then kill "$receiver" 2>/dev/null || true; fi
  for db in db restore/pg; do
    if [[ -f "$tmp/$db/postmaster.pid" ]]; then pg_ctl -D "$tmp/$db" -m fast -w stop >/dev/null; fi
  done
  rm -rf "$tmp"
}
trap cleanup EXIT
initdb -A trust -D "$tmp/db" >/dev/null
pg_ctl -D "$tmp/db" -o "-p $PGPORT -k $tmp -c listen_addresses='' -c checkpoint_timeout=30 -c checkpoint_completion_target=0.1 -c max_slot_wal_keep_size=1024" -l "$tmp/server.log" -w start
mkdir -p "$tmp"/{wal,work,out,data/feedback}
echo sample > "$tmp/data/feedback/a"
echo temp > "$tmp/data/old"
age-keygen -o "$tmp/key" 2>/dev/null
sed -n 's/^# public key: //p' "$tmp/key" > "$tmp/public"
test -s "$tmp/public"
psql -Xq -v ON_ERROR_STOP=1 postgres -c 'CREATE ROLE zookwal LOGIN REPLICATION; GRANT EXECUTE ON FUNCTION pg_catalog.pg_switch_wal(), pg_catalog.pg_control_system() TO zookwal'
pg_receivewal -U zookwal -D "$tmp/wal" -S zook_backup --create-slot
pg_receivewal -U zookwal -D "$tmp/wal" -S zook_backup --synchronous &
receiver=$!
sleep 1
psql -Xq -v ON_ERROR_STOP=1 postgres -c 'CREATE TABLE orders(id integer PRIMARY KEY,paid integer); INSERT INTO orders VALUES(1,99)'
collect() {
 PGUSER=zookwal python3 - "$tmp" "$1" <<'PY'
from pathlib import Path
import collect,sys
d=Path(sys.argv[1])
h=int(sys.argv[2])
collect.collect(d,d/"data",d/"public",h==0,1767294000+h*3600)
PY
}
collect 0
psql -Xq -v ON_ERROR_STOP=1 postgres -c 'INSERT INTO orders VALUES(2,123)'
echo changed > "$tmp/data/feedback/a"
unlink "$tmp/data/old"
collect 1
psql -Xq -v ON_ERROR_STOP=1 postgres -c 'UPDATE orders SET paid=50 WHERE id=2'
collect 2
# The recovery tool must reject a missing intermediate package.
middle=$(ls "$tmp/out"|sed -n '2p')
mv "$tmp/out/$middle" "$tmp/"
if python3 client/recover.py "$tmp/out" "$(ls "$tmp/out"|tail -1)" "$tmp/key" "$tmp/broken" 2>/dev/null; then exit 1; fi
test ! -f "$tmp/broken/READY"
mv "$tmp/$middle" "$tmp/out/"
target=$(ls "$tmp/out"|tail -1)
# Exercise the restricted transfer protocol without SSH or throttling.
python3 - "$tmp" <<'PY'
import hashlib,json,sys,time
from pathlib import Path
import physical
d=Path(sys.argv[1])
(d/"receiver.json").write_text(json.dumps({"time":int(time.time()),"warning":False}))
cmd=[sys.executable, "-c", """
from pathlib import Path
import deliver,sys
deliver.HOME=Path(sys.argv[1])
deliver.time.sleep=lambda _:None
deliver.deliver(sys.argv[2])
""",str(d)]
pin=hashlib.sha256((d/"public").read_bytes().strip()).hexdigest()
state={}
physical.sync(cmd,d,pin,state,lambda:None,True)
assert state["lastPhysical"] == 1767294000+7200 and not state["filesIncomplete"]
PY
python3 client/recover.py "$tmp/physical" "$target" "$tmp/key" "$tmp/restore"
test "$(cat "$tmp/restore/files/feedback/a")" = changed
test ! -f "$tmp/restore/files/old"
kill "$receiver"
wait "$receiver" || true
receiver=""
pg_ctl -D "$tmp/db" -m fast -w stop
pg_ctl -D "$tmp/restore/pg" -o "-p $PGPORT -c hot_standby=off -k $tmp -c listen_addresses=''" -l "$tmp/recovery.log" -w start || { tail "$tmp/recovery.log"; exit 1; }
for n in {1..40}; do
  if [[ $(psql -XAt postgres -c "select pg_is_in_recovery()" 2>/dev/null) == f ]]; then break; fi
  sleep .5
done
test "$(psql -XAt postgres -c "select pg_is_in_recovery()")" = f
test "$(psql -XAt postgres -c 'select sum(paid) from orders')" = 149
echo WAL_REPLAY_OK
