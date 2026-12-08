# Worked example: end-to-end design note, "Before/after job photos"

**Goal:** pros upload up to 10 before/after photos per booking; the customer sees them; photos are dispute evidence.

## Data
```sql
create table public.job_photos (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id) default auth.uid(),
  kind text not null check (kind in ('before','after')),
  path text not null unique,           -- storage path: <booking_id>/<uuid>.webp
  created_at timestamptz not null default now()
);
alter table public.job_photos enable row level security;
create index on public.job_photos (booking_id);
```
- Policy: `select` if `(select auth.uid())` is the booking's customer or pro; `insert` only by the assigned pro while status is `accepted`, `in_progress` or `completed` (statuses as in docs/03-architecture.md) within 24 h.
- Storage: private bucket `job-photos`; `storage.objects` policies use `(storage.foldername(name))[1]::uuid` = a booking the user belongs to. Count limit (10) enforced in the insert policy via a narrow `security definer` helper (`public.job_photo_slots_left(booking_id)`): `revoke execute ... from public, anon`, grant to `authenticated`, check `auth.uid()` and the booking relationship inside, `set search_path = ''`. Nothing here needs a secret key (decision D6); every write runs as the signed-in pro under RLS.

## Flow
1. Browser resizes to ≤ 1600 px WebP (~200 KB) — protects the 1 GB Free storage and 5 GB egress.
2. Browser uploads straight to Storage with the user's JWT (no function needed: RLS guards it), then inserts the `job_photos` row.
3. Customer views via `createSignedUrl(path, 3600)`.
4. **Open question for payments (Penny) and the lead:** a Stripe dispute webhook has no signed-in user and there is no secret key (D6), so it cannot read `job_photos` under RLS. Candidate answers: the dispute event only creates a notification and a `super_admin` collects the evidence while signed in, or a narrow RPC designed for this one case. Do not use a bypass key. Argus to review the chosen design.

## Non-functional
- Budget: 1,000 bookings/month × 6 photos × 200 KB ≈ 1.2 GB/month → exceeds Free storage in a month: **retention job** (scheduled function) deletes photos 90 days after completion unless a dispute is open. Flag to product-strategist: Supabase Pro needed at ~800 bookings/month.
- Offline: queue uploads in IndexedDB, retry on reconnect (pwa-mobile-expert).
- Security review: path traversal impossible (UUID paths built client-side but validated by policy); EXIF GPS stripped during resize (privacy).

## Hand-offs
payments-engineer (open question in step 4), supabase-integration-expert (migration + policies + pgTAP), pwa-mobile-expert (resize/offline queue), ux-designer-apple-hig (capture flow), security-expert (sign-off), qa-engineer (E2E on iPhone/Pixel).
