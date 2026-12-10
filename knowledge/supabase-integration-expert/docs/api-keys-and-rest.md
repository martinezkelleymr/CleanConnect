# Data REST API (PostgREST) and API keys

Sources:
- https://supabase.com/docs/guides/api
- https://supabase.com/docs/guides/api/api-keys
- https://supabase.com/docs/guides/api/securing-your-api

- Supabase auto-generates a REST API from the schema with PostgREST at `https://<project_ref>.supabase.co/rest/v1/`. Each request becomes **one SQL statement**. It respects Postgres roles, grants and RLS.
- It works from the browser (two-tier) or behind your own API (three-tier). CleanConnect uses both, with the same key and the same rules: the browser for user-scoped reads/writes under RLS, and Netlify Functions that call the REST API **as the caller** (publishable key plus the caller's `Authorization: Bearer <access_token>`), so RLS applies there too.
- Keys:
  - **Publishable key** `sb_publishable_...`: safe in the browser; maps to the `anon` role or, with a user JWT, `authenticated`. Protection comes from RLS, not from hiding the key.
  - *Reference only:* Supabase also offers a **secret key** `sb_secret_...` that maps to `service_role` and **bypasses RLS**, plus legacy JWT `anon`/`service_role` keys. **CleanConnect uses none of them (decision D6): there is no Supabase secret-key variable, and CI fails if one appears.** Trusted writes go through narrow `security definer` RPCs (see row-level-security.md) or run as the user under RLS.
- Securing the API (securing-your-api page):
  - enable RLS on all tables in exposed schemas;
  - grants are checked **before** RLS: revoke privileges you don't want exposed (e.g. `revoke all on table x from anon`);
  - you can remove a schema from "Exposed schemas" or put private tables in a non-exposed schema (e.g. `private`);
  - use the Security Advisor in the dashboard to catch tables without RLS.
- supabase-js maps to REST: `supabase.from('bookings').select('id, status, pro:pros(display_name)').eq('status','requested')`; `insert(...).select()` returns the row; errors come back as `{ data, error }`, never thrown.

Verified locally on a Supabase stack (GoTrue v2.199), not from the docs:
- `GET /auth/v1/user` with the publishable key and a user's Bearer token returns the user; a tampered token returns `403 bad_jwt`.
- A PATCH blocked by RLS returns **HTTP 200 with `[]`**, not an error: a function must turn an empty result into 404/403.
- `anon` with no grant on a table gets `401` with Postgres code `42501`.
