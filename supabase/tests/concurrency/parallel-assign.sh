#!/usr/bin/env bash
# Lloyd's F4: two customers cannot get the same pro for the same time, even when both call assign_pro at once.
# pgTAP runs in ONE session (one transaction), so it cannot race. This script opens TWO psql sessions against a database that
# already holds the migrations (run-local.sh calls it after pg_prove; with the CLI: `supabase db reset`, then run it with the
# connection of the local database).
#   usage: parallel-assign.sh <psql host or socket dir> <port> <database> [user]
# It writes its own fixtures (random UUIDs, committed) and is meant for a THROWAWAY database, never production.
# Why it holds: assign_pro locks the booking, then the pros row (FOR UPDATE), then re-checks overlap with a fresh snapshot, so the
# second caller waits for the first to commit and then sees the first booking: it gets 'pro_unavailable' (docs/03, ADR 0003).
set -euo pipefail
HOST=${1:?host}; PORT=${2:?port}; DB=${3:?database}; USER_=${4:-postgres}
PSQL=(psql -h "$HOST" -p "$PORT" -U "$USER_" -d "$DB" -X -q -t -A -v ON_ERROR_STOP=1)
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
fail=0
ok()  { echo "ok - $1"; }
bad() { echo "not ok - $1"; fail=1; }

u() { "${PSQL[0]}" "${PSQL[@]:1}" -c "select gen_random_uuid()"; }
PRO=$(u); CA=$(u); CB=$(u); NROUNDS=${CC_RACE_ROUNDS:-15}

# Fixtures as the database owner: one active pro (Mondays 08:00-18:00, zip 33101, standard, payouts enabled), two customers,
# each with a property. Round 0 is the deterministic round; rounds 1..N are bursts, each on its own Monday so they never overlap.
"${PSQL[@]}" <<SQL
insert into auth.users (id, email) values ('$PRO', 'race-pro-$PRO@example.test'), ('$CA', 'race-a-$CA@example.test'), ('$CB', 'race-b-$CB@example.test');
update public.profiles set role = 'pro' where id = '$PRO';
insert into public.pros (id, public_name, bio, service_zips, languages, active, background_check_status, accepting_jobs, payout_status)
  values ('$PRO', 'Race P.', 'race', '{33101}', '{en}', true, 'passed', true, 'enabled');
insert into public.pro_services (pro_id, service) values ('$PRO', 'standard');
insert into public.pro_availability (pro_id, weekday, start_min, end_min) values ('$PRO', 1, 480, 1080);
insert into public.properties (id, owner_id, kind, address_line, zip, beds, baths) values
  ('$(u)', '$CA', 'home', '1 Race St', '33101', 2, 1);
SQL
PA=$("${PSQL[@]}" -c "select id from public.properties where owner_id = '$CA'")
"${PSQL[@]}" -c "insert into public.properties (owner_id, kind, address_line, zip, beds, baths) values ('$CB', 'home', '2 Race St', '33101', 2, 1)"
PB=$("${PSQL[@]}" -c "select id from public.properties where owner_id = '$CB'")
# bookings: for round r, both customers book next Monday + r weeks at 10:00 New York time.
"${PSQL[@]}" <<SQL
insert into public.bookings (customer_id, property_id, service, scheduled_at, status, price_cents, booking_fee_cents, commission_cents)
select c.cid, c.pid, 'standard',
       ((date_trunc('week', (now() at time zone 'America/New_York') + interval '8 days') + (r * interval '7 days') + interval '10 hours') at time zone 'America/New_York'),
       'requested', 14500, 1015, 1885
  from generate_series(0, $NROUNDS) r, (values ('$CA'::uuid, '$PA'::uuid), ('$CB'::uuid, '$PB'::uuid)) c(cid, pid);
SQL
booking() { "${PSQL[@]}" -c "select b.id from public.bookings b where b.customer_id = '$1' order by b.scheduled_at offset $2 limit 1"; }

# One caller as a signed-in customer (role authenticated + JWT sub, like PostgREST). $1 uid, $2 booking, $3 sleep seconds held inside the transaction.
call() {
  "${PSQL[@]}" <<SQL
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"$1","role":"authenticated"}';
select clock_timestamp();
select public.assign_pro('$2', '$PRO');
select pg_sleep($3);
select clock_timestamp();
commit;
SQL
}
secs() { python3 -c "from datetime import datetime as d; import sys; f=lambda s: d.fromisoformat(s.strip().replace('+00','+00:00') if s.strip().endswith('+00') else s.strip()); print((f(sys.argv[2])-f(sys.argv[1])).total_seconds())" "$1" "$2"; }

# ---- Round 0, deterministic: A holds the pro's row lock for 2 s; B starts 0.8 s later and must WAIT, then be refused.
BA=$(booking "$CA" 0); BB=$(booking "$CB" 0)
call "$CA" "$BA" 2 > "$OUT/a" & PA_PID=$!
sleep 0.8
call "$CB" "$BB" 0 > "$OUT/b" & PB_PID=$!
wait $PA_PID; wait $PB_PID
ra=$(sed -n 2p "$OUT/a"); rb=$(sed -n 2p "$OUT/b")
[ "$ra" = assigned ] && ok "first customer is assigned" || bad "first customer got '$ra'"
[ "$rb" = pro_unavailable ] && ok "second customer is refused with pro_unavailable" || bad "second customer got '$rb'"
waited=$(secs "$(sed -n 1p "$OUT/b")" "$(sed -n 4p "$OUT/b")")
python3 -c "import sys; sys.exit(0 if float('$waited') >= 0.9 else 1)" && ok "second call waited ${waited}s for the first commit (the lock is what serialises them)" || bad "second call did not wait (${waited}s): the pro row lock is not serialising"
n=$("${PSQL[@]}" -c "select count(*) from public.bookings where pro_id = '$PRO' and scheduled_at = (select scheduled_at from public.bookings where id = '$BA')")
[ "$n" = 1 ] && ok "exactly one booking holds the pro at that time" || bad "$n bookings hold the pro at the same time"

# ---- Rounds 1..N: both start at the same instant (no sleep, racing on the lock).
dbl=0
for r in $(seq 1 "$NROUNDS"); do
  BA=$(booking "$CA" "$r"); BB=$(booking "$CB" "$r")
  call "$CA" "$BA" 0 > "$OUT/a$r" & p1=$!
  call "$CB" "$BB" 0 > "$OUT/b$r" & p2=$!
  wait $p1; wait $p2
  x=$(sed -n 2p "$OUT/a$r"); y=$(sed -n 2p "$OUT/b$r")
  held=$("${PSQL[@]}" -c "select count(*) from public.bookings where pro_id = '$PRO' and id in ('$BA', '$BB')")
  if ! { [ "$held" = 1 ] && { [ "$x,$y" = assigned,pro_unavailable ] || [ "$x,$y" = pro_unavailable,assigned ]; }; }; then
    dbl=$((dbl + 1)); echo "  round $r: A=$x B=$y pro holds $held of the two bookings"
  fi
done
[ "$dbl" = 0 ] && ok "$NROUNDS simultaneous rounds: exactly one winner each time" || bad "$dbl of $NROUNDS rounds ended wrong (double booking or two refusals)"

# ---- Invariant over everything: this pro has no two live bookings that overlap (3 h jobs).
o=$("${PSQL[@]}" -c "select count(*) from public.bookings a join public.bookings b on a.pro_id = b.pro_id and a.id < b.id
   where a.pro_id = '$PRO' and a.status in ('requested','accepted','in_progress') and b.status in ('requested','accepted','in_progress')
     and tstzrange(a.scheduled_at, a.scheduled_at + interval '180 minutes') && tstzrange(b.scheduled_at, b.scheduled_at + interval '180 minutes')")
[ "$o" = 0 ] && ok "no overlapping live bookings for the pro" || bad "$o overlapping live booking pairs for the pro"

[ "$fail" = 0 ] && echo "parallel assignment: PASS" || { echo "parallel assignment: FAIL"; exit 1; }
