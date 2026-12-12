#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
pg_bin="${LIGHTTICK_HOUSEHOLD_PG_BIN:-$(pg_config --bindir)}"
fixture_dir="$(mktemp -d /tmp/lighttick-household-pg.XXXXXX)"
fixture_data="$fixture_dir/data"
fixture_user=lighttick_household_test
fixture_db=lighttick_household_test

cleanup() {
  if "$pg_bin/pg_ctl" -D "$fixture_data" status >/dev/null 2>&1; then
    "$pg_bin/pg_ctl" -D "$fixture_data" -m fast -w stop >/dev/null
  fi
  rm -rf -- "$fixture_dir"
}
trap cleanup EXIT

fixture_port="$(node -e 'const server=require("node:net").createServer().listen(0,"127.0.0.1",()=>{ console.log(server.address().port); server.close(); });')"
"$pg_bin/initdb" -D "$fixture_data" -U "$fixture_user" --auth=trust --encoding=UTF8 --locale=C > "$fixture_dir/init.log" 2>&1 || {
  cat "$fixture_dir/init.log" >&2
  exit 1
}
"$pg_bin/pg_ctl" -D "$fixture_data" -l "$fixture_dir/server.log" -o "-h 127.0.0.1 -p $fixture_port -k $fixture_dir" -w start >/dev/null || {
  cat "$fixture_dir/server.log" >&2
  exit 1
}
"$pg_bin/createdb" -h 127.0.0.1 -p "$fixture_port" -U "$fixture_user" "$fixture_db"
LIGHTTICK_HOUSEHOLD_FINANCE_TEST_DATABASE_URL="postgresql://$fixture_user@127.0.0.1:$fixture_port/$fixture_db" \
  node --experimental-transform-types --test test/integration/lighttick-household-finance-postgres.test.ts
