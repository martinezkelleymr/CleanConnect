# JWTs and JWT signing keys

Sources (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/jwts , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/jwts.mdx
- https://supabase.com/docs/guides/auth/signing-keys , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/signing-keys.mdx
(There is no `jwts/signing-keys` page; the signing-keys guide is `auth/signing-keys.mdx`.)

- Access token claims that matter: `iss` (append `/.well-known/jwks.json` to get public keys), `exp`, `sub` (user id), `role` (the Postgres role, `authenticated`), `session_id`. Other claims (`user_metadata`, `app_metadata`) are convenient but not fresh.
- Project accepts `Authorization: Bearer <jwt>`; supabase-js sends it for you. The `apikey` header carries the publishable key.
- **Verifying in a function:**
  - Asymmetric key (ES256 or RS256): `supabase.auth.getClaims(jwt)` verifies the signature locally against the JWKS (`GET <project>/auth/v1/.well-known/jwks.json`), usually with no per-request network call.
  - Symmetric key (HS256, the legacy secret): `getClaims()` falls back to a request to the Auth server, like `getUser()`. The docs say verify with the Auth server (`GET /auth/v1/user` with `apikey` + Bearer: HTTP 200 means valid) and **strongly recommend against** verifying with the shared secret.
- JWKS caching: Supabase edge caches the endpoint for 10 minutes and supabase-js may cache another 10 (the whole cache is cleared every 20 minutes). Supabase products themselves (Data API/RLS, Storage, Realtime) do not use the cache, so RLS revocation is instant, but your own function can trust a revoked key for up to ~20 minutes. Wait at least 20 minutes after creating a standby key or revoking one.
- The JWKS endpoint returns no keys unless the project uses asymmetric signing keys. Migrate from the legacy secret with "Migrate JWT secret" on the dashboard JWT signing keys page. Revoke the legacy secret only after one JWT expiry plus 15 minutes.
- `getClaims()` is only for JWTs issued by Supabase Auth.
- Claims go stale: a role stored in a claim changes only when the token is refreshed. CleanConnect therefore reads `profiles.role` fresh under RLS for authorization (decision D6).
