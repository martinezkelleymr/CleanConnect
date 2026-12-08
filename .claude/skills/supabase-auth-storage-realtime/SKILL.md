---
name: supabase-auth-storage-realtime
description: "Implement Supabase Auth, Storage and Realtime for CleanConnect with supabase-js and the publishable key. Use for sign-in flows, photo uploads, live booking updates or verifying users in functions."
---

# Supabase Auth, Storage, Realtime

## Auth
- Methods (decision D7): email + password and Continue with Google (PKCE). Details, `profiles` and roles: skills `supabase-auth-email-oauth` and `auth-roles-rls` (owner `supabase-auth-engineer`). Phone OTP comes later (needs an SMS provider).
- Under Auth settings → URL configuration, the production project's redirect allow-list is exactly `https://<prod>/auth/callback` and `https://<prod>/auth/reset`: no wildcard, no deploy-preview URL, no localhost. Previews and localhost use a separate preview Supabase project.
- Client: `createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)`. Keep the session in the default storage. Call `onAuthStateChange` to update the UI.
- Functions build a client per request with the publishable key plus the caller's Bearer token, verify it (`getClaims()`; `getUser()` for super_admin actions), then act on the verified `user.id` under RLS. No secret key (D6).

## Storage
- Bucket `job-photos` is private. Upload path `{booking_id}/{before|after}/{uuid}.jpg`. Resize on the client to ≤ 1600 px, JPEG quality ~0.8, to save the 1 GB Free storage.
- Read with signed URLs that expire (≤ 1 h).

## Realtime
- Subscribe to `bookings` filtered by `customer_id=eq.<uid>` or `pro_id=eq.<uid>`. RLS still applies.
- Unsubscribe on page hide, and resubscribe on focus (mobile battery).

## Free-plan care
- 50k MAU, 5 GB egress, and the project **pauses after 7 idle days**. A scheduled function makes a small real query daily.
