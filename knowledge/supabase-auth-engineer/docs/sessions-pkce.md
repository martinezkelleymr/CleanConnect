# Sessions and the PKCE flow

Sources (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/sessions , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/sessions.mdx
- https://supabase.com/docs/guides/auth/sessions/pkce-flow , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/sessions/pkce-flow.mdx

## Sessions
- A session = a short-lived access token (JWT) + a single-use refresh token. By default it lasts until sign-out and a user may have unlimited sessions.
- supabase-js has `autoRefreshToken: true` by default; a browser app needs no refresh code. Listen for `TOKEN_REFRESHED` to get the new access token.
- JWT expiry: default 1 hour; do not go below 5 minutes (2 minutes at the very least): clock skew and load. Over 1 hour is discouraged.
- Refresh-token reuse detection: a token may be reused within a 10-second interval; any other reuse revokes the whole session. Keep it on.
- **Session time-boxing, inactivity timeout and single-session-per-user are Pro plan and above.** On Free, sessions last until sign-out.
- Settings are enforced when the session is next refreshed, so the real lifetime is the setting plus the JWT expiry.
- A signed-out user's access token stays valid until `exp` (no revocation of an issued JWT). For sensitive actions, check the `session_id` claim against `auth.sessions` (a row exists only while the session is alive; rows can linger after time-box or inactivity expiry, so the row alone is not proof) or use `getUser()`.
- HTTP-only cookies are feasible only for server-rendered apps. A client-side app (CleanConnect) keeps the default `localStorage`; protect it with a strict CSP and no third-party scripts.

## PKCE flow
- After the provider (or email link) the user returns with `?code=<...>`. Call `exchangeCodeForSession(code)`. The code lives **5 minutes** and is single-use.
- Set `auth: { flowType: 'pkce' }`. With `detectSessionInUrl: true` the client exchanges the code by itself.
- The code verifier is stored in the browser where the flow started, so the exchange must happen **in the same browser and device**. An email link opened on another device fails.
- Two PKCE flows started in the same browser overwrite each other's verifier (experimental `appendPkceFlowIdToRedirects` and `flowId` exist).
- The implicit flow is the supabase-js default; PKCE must be chosen explicitly for a client-only app.
