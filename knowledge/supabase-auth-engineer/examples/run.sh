#!/usr/bin/env bash
# Runs both examples. Needs PostgreSQL 16 binaries (initdb, pg_ctl, psql) and Node 22. No network, no Supabase.
set -euo pipefail
cd "$(dirname "$0")"
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
PORT=54330   # the supabase-integration-expert example uses 54329
DATA=$(mktemp -d); chmod 777 "$DATA"
AS=""; [ "$(id -u)" = 0 ] && AS="runuser -u postgres --"
$AS "$PGBIN/initdb" -D "$DATA/db" -A trust -U postgres >/dev/null
$AS "$PGBIN/pg_ctl" -D "$DATA/db" -o "-k $DATA -p $PORT -c listen_addresses=''" -l "$DATA/log" -w start >/dev/null
trap '$AS "$PGBIN/pg_ctl" -D "$DATA/db" -m fast stop >/dev/null; rm -rf "$DATA"' EXIT
PSQL="psql -h $DATA -p $PORT -U postgres -v ON_ERROR_STOP=1 -X"
$PSQL -q -c 'create database t' >/dev/null
$PSQL -q -d t -f supabase-shim.sql -f 01-profiles-auth.sql
# Show the pgTAP-style "ok - ..." lines (psql prints NOTICEs on stderr) and fail on anything else.
out=$($PSQL -q -d t -f 01-profiles-auth.test.sql 2>&1) || { echo "$out"; echo "SQL tests FAILED"; exit 1; }
echo "$out" | sed -n 's/^psql:.*NOTICE:  //p'
echo "$out" | grep -q 'ALL AUTH RLS TESTS PASSED' || { echo "$out"; exit 1; }
node --test 02-function-guard.test.mjs
