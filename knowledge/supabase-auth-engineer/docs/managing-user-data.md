# Managing user data: the profiles table and signup trigger

Source (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/managing-user-data , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/managing-user-data.mdx

- The `auth` schema is not exposed to the API. Put user data in your own `public` table, with RLS on, referencing `auth.users` by **primary key** with `on delete cascade` (only primary keys are guaranteed stable).
- New `public` tables on hosted projects start with **every privilege granted to `anon` and `authenticated`**. Grant explicitly, per role and operation, and revoke what you do not need.
- A trigger `after insert on auth.users` that calls a `security definer` function with `set search_path = ''` creates the profile row. Inside such a function, schema-qualify every name (`public.profiles`) or every sign-up fails with `Database error saving new user`. A failing trigger blocks sign-ups, so test it.
- The official example puts the function in `public`; CleanConnect puts it in a non-exposed `private` schema (Supabase's RLS guide: never create a `security definer` function in an exposed schema, it would be callable over the Data API).
- Do not insert the profile from the client. With no insert policy the client insert fails by design; the trigger can insert because the function runs as its owner (`postgres`, which bypasses RLS).
- The official policy example lets users update their own row; CleanConnect narrows it with **column grants** so `role` can never change.
- **`user_metadata` is user-editable** (`updateUser({ data })`), and `signUp({ options: { data } })` writes `raw_user_meta_data` at sign-up. Never use it for roles or in RLS. `app_metadata` is not user-editable but the docs set it with the secret key (`auth.admin.updateUserById`), which CleanConnect does not have (D6), so roles live in `public.profiles`.
- Deleting a user does not sign them out: their JWT stays valid until `exp`. Deleting via the admin API revokes refresh tokens. A ban only blocks sign-in.
