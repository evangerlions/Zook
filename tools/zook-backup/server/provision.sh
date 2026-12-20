#!/bin/bash
# Initial provisioning. Updates deliberately never rotate credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $EUID == 0 && $(uname) == Linux ]]
test -x /usr/bin/age
grep -Eq '^age1[a-z0-9]{58}$' recipient
[[ $(wc -l < recipient) -eq 1 ]]
[[ $(wc -l < ssh.pub) -eq 1 ]]
grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+ zook-backup$' ssh.pub
ssh-keygen -lf ssh.pub >/dev/null
base=/var/lib/zookbackup
if ! id zookbackup >/dev/null 2>&1; then
  test ! -e "$base"
  [[ $(runuser -u postgres -- psql -XAt -c "SELECT count(*) FROM pg_roles WHERE rolname='zookbackup'") == 0 ]]
  useradd --system --no-create-home --home-dir "$base" --shell /bin/sh zookbackup
  install -d -m 755 -o root -g root "$base" "$base/.ssh"
  runuser -u postgres -- createuser --no-superuser --no-createdb --no-createrole zookbackup
else
  [[ $(getent passwd zookbackup | cut -d: -f6) == "$base" ]]
fi
./install.sh server
if test -e /etc/zook-backup/recipient; then cmp recipient /etc/zook-backup/recipient; fi
install -m 644 recipient /etc/zook-backup/recipient
for db in zook_online zook_dev qudaka_online qudaka_dev zanalytics; do
  runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -c "GRANT CONNECT ON DATABASE $db TO zookbackup"
  runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d "$db" <<'SQL'
BEGIN;
SET LOCAL lock_timeout='2s';
GRANT USAGE ON SCHEMA public TO zookbackup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO zookbackup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO zookbackup;
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO zookbackup',tableowner)
FROM (SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname='public') roles \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON SEQUENCES TO zookbackup',tableowner)
FROM (SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname='public') roles \gexec
COMMIT;
SQL
done
printf 'restrict,command="/usr/bin/timeout -k 10s 44m /usr/bin/python3 -Es /opt/zook-backup/export.py" %s\n' "$(cat ssh.pub)" > restricted.pub
if test -e "$base/.ssh/authorized_keys"; then cmp restricted.pub "$base/.ssh/authorized_keys"; fi
install -o root -g root -m 644 restricted.pub "$base/.ssh/authorized_keys"
