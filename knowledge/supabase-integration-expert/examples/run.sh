#!/usr/bin/env bash
# Runs both examples. Needs PostgreSQL 16 binaries (initdb, pg_ctl, psql) and Node 22.
set -euo pipefail
cd "$(dirname "$0")"
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
DATA=$(mktemp -d); chmod 777 "$DATA"
AS=""; [ "$(id -u)" = 0 ] && AS="runuser -u postgres --"
$AS "$PGBIN/initdb" -D "$DATA/db" -A trust -U postgres >/dev/null
$AS "$PGBIN/pg_ctl" -D "$DATA/db" -o "-k $DATA -p 54329 -c listen_addresses=''" -l "$DATA/log" -w start >/dev/null
trap '$AS "$PGBIN/pg_ctl" -D "$DATA/db" -m fast stop >/dev/null; rm -rf "$DATA"' EXIT
PSQL="psql -h $DATA -p 54329 -U postgres -v ON_ERROR_STOP=1 -q -X"
$PSQL -c 'create database t' >/dev/null
$PSQL -d t -f supabase-shim.sql -f 01-bookings-rls.sql -f 01-bookings-rls.test.sql
node --test 02-verify-user.test.mjs
