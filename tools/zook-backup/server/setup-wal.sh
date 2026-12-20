#!/bin/bash
# Explicit, independent install. Only a configuration reload is permitted.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $EUID == 0 && $(uname) == Linux ]]
pg() { runuser -u postgres -- psql -XAtw -v ON_ERROR_STOP=1 -d postgres -c "$1"; }
cap=/etc/postgresql/14/main/conf.d/90-zook-wal.conf
new_cap=false new_slot=false new_service=false new_timer=false reloaded=false
rollback() {
  rc=$?
  trap - EXIT
  set +e
  if $new_timer; then systemctl disable --now zook-collect.timer; fi
  if $new_service; then systemctl disable --now zook-receiver.service; fi
  if $new_slot; then
    pg "SELECT pg_drop_replication_slot('zook_backup') WHERE EXISTS (
        SELECT FROM pg_replication_slots WHERE slot_name='zook_backup' AND NOT active)"
  fi
  # Never leave a slot with unlimited retention.
  if $new_cap && [[ $(pg 'SELECT count(*) FROM pg_replication_slots') == 0 ]]; then
    unlink "$cap"
    if $reloaded; then pg 'SELECT pg_reload_conf()'; fi
  fi
  exit "$rc"
}
trap rollback EXIT
start=$(pg 'SELECT pg_postmaster_start_time()')
[[ $(pg "SELECT current_setting('server_version_num')::int / 10000=14 AND
    current_setting('wal_level') IN ('replica','logical') AND current_setting('full_page_writes')='on'
    AND current_setting('synchronous_standby_names')='' AND NOT pg_is_in_recovery()
    AND current_setting('wal_segment_size')='16MB'
    AND NOT EXISTS (SELECT FROM pg_file_settings WHERE error IS NOT NULL)
    AND NOT EXISTS (SELECT FROM pg_settings WHERE pending_restart)
    AND NOT EXISTS (SELECT FROM pg_hba_file_rules WHERE error IS NOT NULL)
    AND current_setting('max_wal_senders')::int >= 4
    AND current_setting('max_replication_slots')::int >= 2
    AND NOT EXISTS (SELECT FROM pg_replication_slots WHERE slot_name <> 'zook_backup')") == t ]]
test -s /etc/zook-backup/recipient
test -x /usr/lib/postgresql/14/bin/pg_verifybackup
test -x /usr/lib/postgresql/14/bin/pg_receivewal
dir=/var/lib/zookwal
if ! id zookwal >/dev/null 2>&1; then
  test ! -e "$dir"
  [[ $(pg "SELECT count(*) FROM pg_roles WHERE rolname='zookwal'") == 0 ]]
  [[ $(pg "SELECT count(*) FROM pg_replication_slots") == 0 ]]
  useradd --system --gid zookbackup --no-create-home --home-dir "$dir" --shell /usr/sbin/nologin zookwal
  pg 'CREATE ROLE zookwal LOGIN REPLICATION CONNECTION LIMIT 5'
fi
[[ $(getent passwd zookwal | cut -d: -f6) == "$dir" ]]
install -d -o zookwal -g zookbackup -m 0710 "$dir"
install -d -o zookwal -g zookbackup -m 0750 "$dir/out"
install -d -o zookwal -g zookbackup -m 0700 "$dir/wal" "$dir/work"
pg 'GRANT CONNECT ON DATABASE postgres TO zookwal;
    GRANT EXECUTE ON FUNCTION pg_catalog.pg_switch_wal(), pg_catalog.pg_control_system() TO zookwal'
runuser -u zookwal -- test -r /var/lib/zook/appRunData/feedback
if [[ $(pg 'SHOW max_slot_wal_keep_size') == -1 ]]; then
  test ! -e "$cap"
  [[ $(pg 'SHOW config_file') == /etc/postgresql/14/main/postgresql.conf ]]
  [[ $(pg "SELECT bool_and((pg_stat_file(f)).modification <= pg_conf_load_time()) FROM
    (SELECT DISTINCT sourcefile f FROM pg_file_settings UNION SELECT 'postgresql.auto.conf'
     UNION SELECT setting FROM pg_settings WHERE name IN ('hba_file','ident_file')) files") == t ]]
  new_cap=true
  echo "max_slot_wal_keep_size = '1GB'" > "$cap"
  if [[ $(pg "SELECT count(*) FROM pg_file_settings WHERE error IS NOT NULL") != 0 ]]; then
    exit 1
  fi
  reloaded=true
  pg 'SELECT pg_reload_conf()'
  sleep 1
fi
[[ $(pg "SELECT setting FROM pg_settings WHERE name='max_slot_wal_keep_size'") == 1024 ]]
[[ $(pg 'SELECT pg_postmaster_start_time()') == "$start" ]]
if [[ $(pg "SELECT count(*) FROM pg_replication_slots WHERE slot_name='zook_backup'") == 0 ]]; then
  new_slot=true
  pg "SELECT pg_create_physical_replication_slot('zook_backup')"
fi
./install.sh server
for unit in server/zook-*.service server/zook-*.timer; do
  install -m 644 "$unit" /etc/systemd/system/
done
systemctl daemon-reload
systemctl is-active --quiet zook-receiver.service || new_service=true
systemctl enable --now zook-receiver.service
sleep 3
[[ $(pg "SELECT active FROM pg_replication_slots WHERE slot_name='zook_backup' AND slot_type='physical'") == t ]]
systemctl is-active --quiet zook-collect.timer || new_timer=true
systemctl enable --now zook-collect.timer
[[ $(pg 'SELECT pg_postmaster_start_time()') == "$start" ]]
trap - EXIT
echo "WAL receiver active, postmaster unchanged"
