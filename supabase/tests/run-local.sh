#!/usr/bin/env bash
# Local pgTAP run without Docker or the Supabase CLI.
#   starts a throwaway Postgres 16 -> loads supabase/local/shim.sql (roles, auth schema, auth.uid(), pgTAP)
#   -> applies every supabase/migrations/*.sql in order -> runs supabase/tests/database/*.test.sql with pg_prove.
# Needs: PostgreSQL 16 binaries (PGBIN), the pgTAP extension (apt: postgresql-16-pgtap) and pg_prove
# (apt: libtap-parser-sourcehandler-pgtap-perl). With the CLI and Docker, `supabase db reset && supabase test db` is the real run.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
PORT=${PGPORT_LOCAL:-54331}
DATA=$(mktemp -d); chmod 777 "$DATA"
AS=""; [ "$(id -u)" = 0 ] && AS="runuser -u postgres --"
$AS "$PGBIN/initdb" -D "$DATA/db" -A trust -U postgres >/dev/null
$AS "$PGBIN/pg_ctl" -D "$DATA/db" -o "-k $DATA -p $PORT -c listen_addresses=''" -l "$DATA/log" -w start >/dev/null
trap '$AS "$PGBIN/pg_ctl" -D "$DATA/db" -m fast stop >/dev/null; rm -rf "$DATA"' EXIT
PSQL=(psql -h "$DATA" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q -X)
"${PSQL[@]}" -c 'create database t' >/dev/null
"${PSQL[@]}" -d t -c "alter database t set search_path = \"\$user\", public, extensions" >/dev/null
"${PSQL[@]}" -d t -f "$ROOT/local/shim.sql" >/dev/null
for f in "$ROOT"/migrations/*.sql; do
  echo "migration: $(basename "$f")"
  "${PSQL[@]}" -d t -f "$f" >/dev/null
done
echo "pgTAP:"
pg_prove --ext .sql -h "$DATA" -p "$PORT" -U postgres -d t "$ROOT"/tests/database/*.test.sql
echo "parallel assignment (two sessions):"
bash "$ROOT/tests/concurrency/parallel-assign.sh" "$DATA" "$PORT" t postgres
