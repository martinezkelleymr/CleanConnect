# Supabase security for CleanConnect

Sources:
- https://supabase.com/docs/guides/api/securing-your-api
- https://supabase.com/docs/guides/database/postgres/row-level-security
- https://supabase.com/docs/guides/api/api-keys
- https://supabase.com/docs/guides/security/production-checklist
- https://supabase.com/docs/guides/storage/security/access-control

Review checklist (each item comes from the pages above):
- [ ] Every table in an exposed schema has `enable row level security` and explicit policies for each operation it supports.
- [ ] Policies target roles (`to authenticated`) and use `(select auth.uid())`; columns used in policies are indexed.
- [ ] Authorization reads `app_metadata` (set server-side), **never `user_metadata`** (user-editable).
- [ ] Grants checked before RLS: unneeded privileges revoked from `anon`/`authenticated`.
- [ ] Views use `security_invoker = true`; `security definer` functions live in a non-exposed schema and set `search_path = ''`.
- [ ] Browser uses only the **publishable** key; the **secret** key (`sb_secret_...`, bypasses RLS) is only in Netlify Functions env vars (Functions scope); Supabase rejects secret keys from browsers.
- [ ] Storage buckets private by default; `storage.objects` policies restrict by bucket and folder.
- [ ] Functions verify the caller with `auth.getUser(token)`, not `getSession()`.
- [ ] Production: SSL enforcement, network restrictions, MFA on the Supabase account, custom SMTP, CAPTCHA, Security Advisor clean.
