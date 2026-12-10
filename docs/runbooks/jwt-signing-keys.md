# Runbook: JWT signing keys, legacy secret and legacy API keys

Owner: Vera (`supabase-auth-engineer`). Actor: the project lead, in the Supabase dashboard (an agent cannot do any of this). Reviewed by: Argus.
Sources: `knowledge/supabase-auth-engineer/docs/jwts-signing-keys.md` (signing-keys guide, fetched 2026-12-08). Guard code: `netlify/functions/_lib/guard.ts`.

Do this on the production project and on the separate preview project (each has its own keys).

## Why this matters

- The guard (`guard.ts`) now accepts only tokens whose header says `alg: ES256` and carries a plausible `kid`. It refuses HS256, `none`, RS256 and EdDSA before calling Supabase.
- That protects the Netlify Functions only. PostgREST (the Data API and RLS), Storage and Realtime still accept anything signed by a key the project trusts. While the legacy JWT secret exists, whoever holds it can mint a token for any user or role and skip the guard entirely by calling the Data API directly. Revoking the legacy secret is the real fix; the guard check is defense in depth.
- The legacy `anon` and `service_role` API keys are JWTs signed with that same secret. D6 says no `service_role` exists anywhere, so the legacy service-role key should be dead, not just unused.

## Step 1: confirm the CURRENT key is ECC P-256

1. Dashboard > Project Settings > JWT Keys > JWT Signing Keys.
2. The key marked **Current** must be type **ECC (P-256)** with key ID `8ef9ceab-a688-4f92-b370-835145c1ba30`. If it is a different ID, STOP and tell Vera: the guard does not pin a kid, but the docs and tests name this one, and an unexpected key means someone rotated.
3. Cross-check without the dashboard: open `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`. It must list that `kid` with `"kty":"EC"`, `"crv":"P-256"`, `"alg":"ES256"` (public values only). An empty `keys` list means the project is still on the legacy secret: do not continue, migrate first ("Migrate JWT secret").
4. Sign in to the app, copy the access token from the browser (devtools > Application), and decode only its header (the part before the first dot, base64url). It must read `"alg":"ES256"` and the same `kid`. Do not paste the token anywhere.
5. The legacy HS256 secret should show as **Previously used** or **Standby**, not Current.

## Step 2: disable the legacy API keys FIRST

1. Before anything: confirm the browser bundle and the functions use the publishable key (`sb_publishable_...`) and nothing else (the CI secret scan and `readConfig` in `guard.ts` already refuse a secret key in the function environment). Grep the Netlify env vars list for any legacy anon JWT; replace it with the publishable key first.
2. Dashboard > Project Settings > API Keys > Legacy API Keys: disable the legacy `anon` key and the legacy `service_role` key (use the disable action for the JWT-based keys; check the dashboard wording).
3. Do this before Step 3: it needs no waiting, and it kills the legacy `service_role` and `anon` keys at once instead of leaving them valid until the secret is revoked. Do not rely on being able to undo this. If the dashboard offers re-enabling, treat that as an emergency path only and record its use in the audit notes.

## Step 3: wait, then revoke the legacy JWT secret (only after Step 2)

1. Note the time the ES256 key became Current (the dashboard shows it, or use the time of the rotation).
2. Look up the access-token lifetime (Authentication > Sessions, "JWT expiry"; the default is 3600 s). Wait **at least one token lifetime plus 15 minutes** after the switch, so every HS256 access token issued before it has expired and refreshed onto ES256. Also allow 20 minutes for JWKS caches (Supabase edge 10 min plus supabase-js 10 min).
3. Dashboard > Project Settings > JWT Keys > Legacy JWT Secret: revoke it. Check the current dashboard wording and its warning text before confirming; revoking makes every token and API key signed with the legacy secret stop verifying.
4. Expect every signed-in user to refresh once; sessions refresh onto ES256 without signing out. A user who was offline for longer than the token lifetime simply refreshes on their next request.

## Step 4: verify (record the results in the weekly security note)

- Sign in with email and password on production and on the preview project: works. Open the Agent Console page as super_admin: works (guard accepts ES256).
- A request to `https://<ref>.supabase.co/rest/v1/profiles?select=id` with the old legacy anon key as `apikey`: refused (401/403). With the publishable key and no user token: returns an empty list or an RLS refusal, as before.
- The JWKS URL still lists only the ES256 key.
- Run `npx vitest run tests/unit/guard*` on `main`: all green (nothing here changes code).

## Known limit: an unknown kid still reaches Supabase Auth (accepted for now)

The guard requires `alg ES256` and a `kid` shaped like `^[A-Za-z0-9_-]{1,128}$`, but it does not pin the kid to the project's keys (pinning would break on every rotation). So a forger who builds a well-shaped ES256 token with a made-up kid makes supabase-js do one fetch of the JWKS and then one `GET /auth/v1/user`, which answers 401. auth-js never caches a JWKS miss (it caches only keys it found), so this happens on EVERY forged request: one JWKS fetch plus one `/user` call each time, with no saving from repeats. The result is 401 `invalid_token` and no access. /user` is rate limited per IP by Auth and all functions share one egress IP, so a flood of forged tokens could use up that bucket and make real super_admin requests fail with 503 `auth_unavailable` for a while (fail closed, no privilege gain).

- Expired forged tokens never get that far (supabase-js checks `exp` before any fetch).
- A test pins the current behavior: `tests/unit/guard-real-lib.test.ts`, "ACCEPTED LIMIT". If the fetch count there ever grows, investigate.
- Mitigations in place: the Netlify per-IP rate-limit rules on the console routes. If abuse shows up in the function logs, options are: pin the kid to a short allow-list kept in an env var (update it at each rotation), or verify the ES256 signature ourselves with a JWKS fetched and cached by the function. Both are a lead decision.

## TODO (tracked): local JWKS handling before the first claims-mode route ships

No ordinary `getClaims` (claims-mode) route ships in this release: every route today uses `getUser()` (super_admin). Before the FIRST ordinary claims-mode route ships, change the guard so a made-up kid no longer reaches Auth:

- Keep the project's public JWKS in a module-level variable of the guard (public keys only, so this is not a secret or a role cache).
- On an unknown kid, refetch the JWKS at most once per 60 s.
- If the kid is still unknown after that, answer 401 `invalid_token` locally, with no call to Supabase.
- Pass `{ jwks }` to `getClaims` so auth-js uses our copy and never falls back to `/auth/v1/user`.
- The test must expect 0 `/auth/v1/user` calls for a made-up kid (today `tests/unit/guard-real-lib.test.ts`, "ACCEPTED LIMIT", pins the current fetch count and must be updated with the change).
- Owner: Vera, with Argus's sign-off. Not implemented now.

## If the signing key ever rotates to RS256 (or anything other than ES256)

1. The guard will answer 401 `invalid_token` to every new token, so change the code BEFORE the new key becomes Current: in `guard.ts` change `ALLOWED_ALG` (during the overlap, temporarily allow both algorithms) and update the "forged header" tests (`tests/unit/guard-real-lib.test.ts`, `tests/unit/guard.test.ts`).
2. Create the new key as **Standby**, wait 20 minutes for JWKS caches, deploy the guard change, then make the key Current.
3. After one token lifetime plus 15 minutes, revoke the old ES256 key and drop it from the allowed algorithms.
4. Update the key ID and type in step 1 of this runbook and in `knowledge/supabase-auth-engineer/docs/jwts-signing-keys.md` (via `agent-builder`).
