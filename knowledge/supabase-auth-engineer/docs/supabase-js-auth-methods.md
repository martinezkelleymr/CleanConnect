# supabase-js auth methods

Sources (fetched 2026-12-08):
- Method list and overview notes: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/spec/supabase_js_v2.yml (canonical reference: https://supabase.com/docs/reference/javascript/introduction)
- That YAML only holds `$ref` links into generated TypeDoc (`spec/enrichments/tsdoc_v2/combined.json` is generated and was not in the repository). The per-method text below therefore comes from the JSDoc in the library source the YAML points to: https://raw.githubusercontent.com/supabase/supabase-js/master/packages/core/auth-js/src/GoTrueClient.ts

## Client setup
- Browser: `createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { flowType: 'pkce' } })`. Defaults: `persistSession` and `autoRefreshToken` true, session in `localStorage`.
- Function (per request, no storage): `createClient(url, publishableKey, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }, global: { headers: { Authorization: 'Bearer <access_token>' } } })`. The YAML's own server-side example sets the three `auth` flags. Anything under `supabase.auth.admin` needs a **secret key**: CleanConnect does not use it (D6).
- Email links and OTPs expire after 24 hours by default. Refresh tokens never expire but work once.

## Methods
| Method | Behavior to remember |
|---|---|
| `signUp({ email, password, options: { emailRedirectTo, data, captchaToken } })` | Confirm email on: returns `user`, `session: null`. Existing confirmed user: an **obfuscated fake user** is returned when both "Confirm email" and "Confirm phone" are on, otherwise the error `User already registered`. PKCE works only when autoconfirm is off. `options.data` becomes `user_metadata` (user-editable). |
| `signInWithPassword({ email, password })` | Error does not distinguish missing account, wrong password or social-only account. |
| `signOut({ scope })` | **Default scope is `'global'`: signs the user out of every device.** Pass `{ scope: 'local' }` for "this device only". Global signs out on the server first; if that fails the local session stays. A 401/403/404 counts as signed out. An already-issued access token stays valid until `exp`. |
| `resetPasswordForEmail(email, { redirectTo, captchaToken })` | Only sends the link; returns `{ data: {}, error: null }` whether or not the account exists. Emits `PASSWORD_RECOVERY` when the user returns. Supports PKCE. |
| `updateUser({ password, current_password, nonce, email, data })` | Needs a session. Email change sends confirmation to old and new address (Secure email change, default on). |
| `signInWithOAuth({ provider, options: { redirectTo, queryParams, scopes } })` | In a browser it redirects. Returns `{ provider, url, flowId }`. PKCE capable. |
| `exchangeCodeForSession(code, { flowId }?)` | PKCE only. Code is single-use and valid 5 minutes. Fails if the verifier is missing (other browser or device). From the source code (`GoTrueClient.ts`, `exchangeCodeForSession`): the verifier is stored with the flow type, so after `resetPasswordForEmail` the result has `data.redirectType === 'recovery'` and the client fires `PASSWORD_RECOVERY` instead of `SIGNED_IN`. With `detectSessionInUrl: true` the client exchanges a `?code=` on load by itself; do not also call this by hand. |
| `getUser(jwt?)` | **Network call to the Auth server**; validates the token (and catches revoked sessions). The docs say to use it whenever authorizing on the server. Pass the token explicitly in a function. |
| `getClaims(jwt?)` | Verifies the JWT against the JWKS (local with asymmetric keys, usually no request per call) and returns `{ claims, header, signature }`. Falls back to a `getUser`-like request for HS256 keys. Refreshes the session first if the token is about to expire (irrelevant when `persistSession: false`). |
| `getSession()` | Reads local storage. **Not safe for authorization on a server.** |
| `onAuthStateChange(cb)` | Events: `INITIAL_SESSION`, `SIGNED_IN` (fires often, on tab focus too: compare the user id), `SIGNED_OUT` (also after expiry or sign-out elsewhere), `TOKEN_REFRESHED`, `USER_UPDATED`, `PASSWORD_RECOVERY`. Client only. Keep callbacks fast; they may be `async`. Returns `{ data: { subscription } }`: call `subscription.unsubscribe()`. |
| `linkIdentity` / `unlinkIdentity` / `getUserIdentities` | Manual linking (beta). |
