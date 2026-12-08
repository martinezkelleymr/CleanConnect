# Redirect URLs (allow-list)

Source (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/redirect-urls , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/redirect-urls.mdx

- `redirectTo` / `emailRedirectTo` must match the allow-list under Auth > URL Configuration. The **Site URL** is the default when none is given and is used in email templates (`{{ .SiteURL }}`); change it from `http://localhost:3000` to production.
- Wildcards: `*` any run of non-separator characters (separators are `.` and `/`), `**` any characters, `?` one non-separator character. `http://localhost:3000/*` matches `/foo` but not `/foo/bar`; `/**` matches both.
- **CleanConnect rule (production project):** the allow-list holds exactly two entries, `https://<prod>/auth/callback` and `https://<prod>/auth/reset`. No wildcard (`*`, `**`, `?`), no `localhost`, no Netlify preview pattern, and the Site URL is the production origin. A wildcard such as `https://**--site.netlify.app/**` lets a sign-in redirect land on any host that matches the pattern, including ones we do not control, so the sign-in result (the `?code=` or an error fragment) would be delivered there. PKCE limits what a stolen code is worth, but we do not rely on it alone. Deploy previews and local development use a **separate Supabase project** (its own URL and publishable key, its own allow-list, no real users or data).
- Supabase's own recommendation: use `**` for local development and previews, but the **exact path** for the production site URL. (CleanConnect follows the exact-path half for production and puts the `**` entries only in the separate preview project.)
- Netlify previews (the docs' recipe): set `SITE_URL` to the official site, add `http://localhost:3000/**` and `https://**--my_org.netlify.app/**`. **Do not do this in CleanConnect's production project**: put those entries only in the separate preview/dev Supabase project (rule above).
- When using `redirectTo`, replace `{{ .SiteURL }}` with `{{ .RedirectTo }}` in email templates.
- On failure the user is still redirected; error details arrive in the **URL fragment** (`#error=...&error_code=...&error_description=...`). Parse them and show a friendly message.
- Callback endpoints that take a `next` parameter must keep it **same-origin only** (the official callback examples compare `host` and reject `//`), or the callback becomes an open redirect.
