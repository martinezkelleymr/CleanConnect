# CAPTCHA protection

Source (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/auth-captcha , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-captcha.mdx

- Supports **hCaptcha** and **Cloudflare Turnstile**, on sign-up, sign-in and password reset. Turn it on under Auth > Bot and Abuse Protection with the provider's **secret key**; the page's **site key** goes in the front end (public).
- The widget returns a token; pass it as `options: { captchaToken }` to `signUp`, `signInWithPassword` and `resetPasswordForEmail`. Reset the widget after each call (a token is single-use).
- Local testing needs a hosts-file entry or tunnel (hCaptcha) or an allowed `localhost` (Turnstile).
- `auth-smtp` calls CAPTCHA "the most effective way" to stop bots that sign up many emails to burn your sender reputation. Invisible challenges rarely bother real users.
- The CAPTCHA secret lives in the Supabase dashboard, not in a function or the repo. The site key is public and may be in the client.
- Gap: these pages do not state a plan restriction for CAPTCHA.
