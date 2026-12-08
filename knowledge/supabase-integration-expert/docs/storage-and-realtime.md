# Storage access control and Realtime Postgres Changes

Sources:
- https://supabase.com/docs/guides/storage/security/access-control
- https://supabase.com/docs/guides/realtime/postgres-changes

## Storage
- Storage uses RLS on `storage.objects`. Without policies **no uploads** are allowed.
- Policies on `storage.objects` control upload (`insert`), download/list/sign (`select`), overwrite with `upsert` (`select` + `update`), and `delete`. Bucket methods need policies on `storage.buckets` only if clients call them.
- Public buckets skip policy checks for downloads via the public URL; signed URLs skip checks because policies were checked when the URL was created.
- Per-user folder pattern (official example):
  ```sql
  create policy "Allow authenticated uploads" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'my_bucket_id'
              and (storage.foldername(name))[1] = (select auth.jwt()->>'sub'));
  ```
- Owner read: `using ((select auth.jwt()->>'sub') = owner_id)`.
- Supabase's service key bypasses all Storage RLS; CleanConnect has none (D6), so Storage access always goes through the user's own token and Storage policies.
- CleanConnect: private bucket `job-photos`, path `<booking_id>/<file>`; policies check that the user is the booking's customer or assigned pro.

## Realtime Postgres Changes
- Add the table to the `supabase_realtime` publication: `alter publication supabase_realtime add table public.bookings;`
- Subscribe:
  ```js
  supabase.channel('booking-updates')
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'bookings', filter: 'id=eq.' + bookingId },
        (payload) => render(payload.new))
    .subscribe()
  ```
- Realtime checks **RLS `select` policies** for each subscriber, so users only receive rows they could read. Every change is authorized per subscriber, which limits throughput; for high fan-out, Supabase recommends Broadcast.
- `DELETE` events cannot be filtered and, with RLS on, contain only the primary key (`old`). Set `alter table ... replica identity full` to receive previous values on update/delete.
