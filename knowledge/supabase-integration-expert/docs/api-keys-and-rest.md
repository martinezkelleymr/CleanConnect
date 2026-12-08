# Data REST API (PostgREST) and API keys

Sources:
- https://supabase.com/docs/guides/api
- https://supabase.com/docs/guides/api/api-keys
- https://supabase.com/docs/guides/api/securing-your-api

- Supabase auto-generates a REST API from the schema with PostgREST at `https://<project_ref>.supabase.co/rest/v1/`. Each request becomes **one SQL statement**. It respects Postgres roles, grants and RLS.
- It works from the browser (two-tier) or behind your own API (three-tier). CleanConnect uses both: the browser for user-scoped reads/writes under RLS, Netlify Functions for privileged work.
- Keys:
  - **Publishable key** `sb_publishable_...`: safe in the browser; maps to the `anon` role or, with a user JWT, `authenticated`. Protection comes from RLS, not from hiding the key.
  - **Secret key** `sb_secret_...`: maps to `service_role`, which **bypasses RLS**. Server only (Netlify Functions env var, Functions scope). Supabase blocks secret keys sent from a browser (by User-Agent).
  - Legacy JWT `anon`/`service_role` keys still work but are being phased out; new projects should use the new keys.
- Securing the API (securing-your-api page):
  - enable RLS on all tables in exposed schemas;
  - grants are checked **before** RLS: revoke privileges you don't want exposed (e.g. `revoke all on table x from anon`);
  - you can remove a schema from "Exposed schemas" or put private tables in a non-exposed schema (e.g. `private`);
  - use the Security Advisor in the dashboard to catch tables without RLS.
- supabase-js maps to REST: `supabase.from('bookings').select('id, status, pro:pros(display_name)').eq('status','requested')`; `insert(...).select()` returns the row; errors come back as `{ data, error }`, never thrown.
