# Redirect URLs (allow-list)

Source (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/redirect-urls , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/redirect-urls.mdx

- `redirectTo` / `emailRedirectTo` must match the allow-list under Auth > URL Configuration. The **Site URL** is the default when none is given and is used in email templates (`{{ .SiteURL }}`); change it from `http://localhost:3000` to production.
- Wildcards: `*` any run of non-separator characters (separators are `.` and `/`), `**` any characters, `?` one non-separator character. `http://localhost:3000/*` matches `/foo` but not `/foo/bar`; `/**` matches both.
- Supabase's own recommendation: use `**` for local development and previews, but the **exact path** for the production site URL.
- Netlify previews: set `SITE_URL` to the official site, add `http://localhost:3000/**` and `https://**--my_org.netlify.app/**` (the docs write `my_org`; for CleanConnect the pattern is the site name, so verify it matches only your own deploy previews).
- When using `redirectTo`, replace `{{ .SiteURL }}` with `{{ .RedirectTo }}` in email templates.
- On failure the user is still redirected; error details arrive in the **URL fragment** (`#error=...&error_code=...&error_description=...`). Parse them and show a friendly message.
- Callback endpoints that take a `next` parameter must keep it **same-origin only** (the official callback examples compare `host` and reject `//`), or the callback becomes an open redirect.
