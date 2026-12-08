# Row Level Security (the parts auth depends on)

Source (fetched 2026-12-08):
- https://supabase.com/docs/guides/database/postgres/row-level-security , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/database/postgres/row-level-security.mdx

- Two checks run: **grants** first (a missing grant raises `42501` before any policy), then **policies** (a policy that matches nothing returns zero rows).
- On existing projects a new `public` table starts with **every privilege granted** to `anon`, `authenticated` and `service_role`. Policies do not take grants back. For each table: `alter table ... enable row level security; revoke all on table ... from anon, authenticated;` then grant only what each role needs. Put grants and RLS in the same migration.
- With RLS on and no policy, a publishable-key client gets no rows.
- `auth.uid()` is `null` for any request without a `sub` claim (every `anon` request). Never add `or auth.uid() is null`; always write `to authenticated` and wrap as `(select auth.uid())` so Postgres caches it per statement.
- `update` policies need `using` (which rows) and `with check` (what the row may become).
- Do not use `user_metadata` in a policy (users can edit it). `auth.jwt()` claims are stale until the token refreshes: removing a role from `app_metadata` is not seen until refresh. For CleanConnect, role checks read `public.profiles` (a table read happens at query time).
- **Views bypass RLS** by default (created by `postgres`). Expose a view only with `security_invoker` or not at all.
- **`security definer` functions:** run as the owner, who usually bypasses RLS. Set `search_path = ''` and schema-qualify every name inside. **Never create one in an exposed schema** (it is callable over the Data API with the owner's privileges); put helpers in `private`.
- A secret key bypasses RLS only when the request carries no user token. CleanConnect has no secret key (D6), so server code runs as the user under RLS.
- Test with pgTAP (`supabase test db`): anon, owner, stranger.
