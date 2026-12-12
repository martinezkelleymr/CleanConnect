# MFA with an authenticator app (TOTP) for super_admin

**Status (D14, 2026-12-12): TOTP is NOT required for `super_admin`.** The project lead removed it (D14 in `docs/decisions.md` supersedes D10.3, the TOTP part of D8 and D13.4). The guard accepts `aal1`, does not read `aal`, `amr` or `factors`, no route returns `mfa_required`, and the console cookie has no `aal` field. **Everything below is kept as the design to restore** if the lead turns TOTP back on, and as reference on how Supabase MFA works; read "claims", "guard requires all three" and the enrollment sections as the old D10.3 design, not as current behavior. Order to turn it back on (D14, after a new decision entry by the lead): (a) each `super_admin` enrolls an authenticator and a backup at `aal1`, and the lead's read-only query shows a verified TOTP factor for each; (b) restore the guard step after the role check, the cookie `aal` check and the `/auth/mfa` screens (the runnable design is `requireTotp` in `examples/02-function-guard.mjs` and `{ aal2: true }` in `knowledge/security-expert/examples/01-console-session.mjs`); (c) rotate `CONSOLE_COOKIE_SECRET` after that deploy; (d) decide TOTP freshness again.

Former rule (lead decision 2026-12-08, D10.3, superseded by D14): every `super_admin` uses TOTP in addition to the password. `super_admin` routes need `aal2`; an `aal1` session gets `403 mfa_required`. Supabase reports the level; **our guard enforces it**.

Sources (read 2026-12-08 by `supabase-auth-engineer` from supabase.com, the Management API reference and the `master` branch of `supabase/auth` and `supabase/supabase`; no commit SHA, GitHub was not reachable; the live Dashboard was not opened):
- https://supabase.com/docs/guides/auth/auth-mfa
- https://supabase.com/docs/guides/auth/auth-mfa/totp
- https://supabase.com/docs/guides/auth/jwt-fields (claims reference)
- https://supabase.com/docs/reference/javascript/auth-mfa-enroll , `.../auth-mfa-challenge` , `.../auth-mfa-verify` , `.../auth-mfa-getauthenticatorassurancelevel` , `.../auth-mfa-listfactors` , `.../auth-mfa-unenroll`
- https://supabase.com/docs/reference/javascript/auth-getclaims
- https://supabase.com/docs/reference/api/v1-update-auth-service-config (field names and ranges)
- https://supabase.com/pricing ("Basic Multi-Factor Auth: Included in free"; phone MFA is not)
- Dashboard form: https://raw.githubusercontent.com/supabase/supabase/master/apps/studio/components/interfaces/Auth/MfaAuthSettingsForm/TotpMfaForm.tsx
- Server: https://raw.githubusercontent.com/supabase/auth/master/internal/api/mfa.go (`validateFactors`), https://raw.githubusercontent.com/supabase/auth/master/internal/models/factor.go (the factor JSON), https://raw.githubusercontent.com/supabase/auth/master/internal/models/user.go (`factors` on the user)
- Project docs that use this: `docs/04-agent-console.md` §3 and `docs/03-architecture.md` §5.2.

## Free plan
Quote: "TOTP MFA API is free to use and is enabled on all Supabase projects by default." TOTP works on the Free plan. Only phone MFA and the "Enhanced MFA Security" options are gated.

## Settings (Management API, `PATCH /v1/projects/{ref}/config/auth`)
| Field | Type | Meaning |
|---|---|---|
| `mfa_totp_enroll_enabled` | boolean | New TOTP factors may be enrolled. Default `true` |
| `mfa_totp_verify_enabled` | boolean | Challenge and verify may run. Default `true` |
| `mfa_max_enrolled_factors` | integer, 0 to 2147483647 | Factors per user. Server default 10 (unverified ones count; stale unverified ones are purged). Not decided for CleanConnect; 2 (phone + a backup device) is the suggestion |

Dashboard: Authentication > Multi-Factor, select "TOTP (App Authenticator)" with three states: **Enabled** (enroll and verify on), **Verify Enabled** (verify only: no new factor can be enrolled by anyone), **Disabled**. The same schema has `mfa_phone_*` and `mfa_web_authn_*` fields; CleanConnect uses none of them, so `aal2` always means TOTP.

- **Never set TOTP to Disabled, or `mfa_totp_verify_enabled=false`.** That blocks challenge and verify for everyone, including the super_admin, and locks the console.
- **Lockdown option:** once the lead has enrolled the admins, set "Verify Enabled" (`mfa_totp_enroll_enabled=false`) so nobody else can enroll a factor. Turn enrollment on again, temporarily, to enroll a new admin. This is a proposal for the lead; it changes no decision.
- The Pro-only "Limit duration of AAL1 sessions" is not in the public API schema and is shown as an upgrade prompt on Free, so we cannot use it.

## Claims in the access token
- `aal`: a string, `"aal1"` or `"aal2"`. Quote: "This assurance level is encoded in the `aal` claim in the JWT associated with the user." **A token without `aal` is aal1.** After a TOTP verify the session is promoted and the refreshed token carries `"aal": "aal2"`. The level belongs to the session: a new sign-in starts at aal1.
- `amr`: an array of objects, **most recent first**: `[{"method":"totp","timestamp":...},{"method":"password","timestamp":...}]`. Methods include `password`, `oauth`, `totp`. Quote: "Access tokens issued by Supabase Auth contain an `amr` (Authentication Methods Reference) claim."
- A function reads `claims.aal` and `claims.amr` from the token it has already verified with `getClaims()` or `getUser()`: **no extra call**. Do **not** call `mfa.getAuthenticatorAssuranceLevel(jwt)` per request: with a JWT argument it makes a network request.
- **Under D10.3 (restore path only, `requireTotp: true`) the guard requires all three** (`examples/02-function-guard.mjs`): `aal === 'aal2'`, an `amr` entry with `method === 'totp'`, and a verified `totp` factor on the user object. `amr` is an array of objects, not strings.
- A user object from `GET /auth/v1/user` has a `factors` array (omitted when empty). Each entry has `id`, `factor_type` (`totp`, `phone`, `webauthn`, `recovery_code`), `status` (`verified` or `unverified`), `friendly_name`, `created_at`, `updated_at`. **A `recovery_code` factor is created already verified**, so a guard must check `factor_type === 'totp'` and `status === 'verified'`, not just "has a verified factor". The reference guard (`knowledge/supabase-auth-engineer/examples/02-function-guard.mjs`) does and tests it.
- After a factor is unenrolled, existing tokens drop to aal1 only at the next refresh. That is why the guard also requires a verified TOTP factor in the `getUser()` answer (the guard asks Auth on every super_admin request).

## supabase-js calls (all under `supabase.auth.mfa`, in the browser)
- `enroll({ factorType: 'totp', friendlyName })` returns `{ id, type, totp: { qr_code, secret, uri }, friendly_name }` and creates an **unverified** factor. Show the QR code and, as a fallback, the `secret`.
- `challenge({ factorId })` returns `{ id }` (the challenge id).
- `verify({ factorId, challengeId, code })`: on success the session becomes aal2 and, per the docs, "all other sessions are logged out".
- `getAuthenticatorAssuranceLevel()` returns `{ currentLevel, nextLevel, currentAuthenticationMethods }`. `aal1` / `aal2` means "enrolled, not yet verified in this session"; `aal2` / `aal2` means done.
- `listFactors()` returns `{ all, totp, phone }`; only `verified` factors count.
- `unenroll({ factorId })`. Unenrolling a **verified** factor needs an aal2 session.
- The code is 6 digits (the authenticator app's, unrelated to the 10-digit email code).

## Rate limit
Challenge and verify share a **fixed limit of 15 per minute per IP (burst 30)**, not customizable and separate from the `/verify` email-code limit. Show a friendly "wait a minute" message (EN and ES) on 429.

## The first-factor gap, and the enrollment order (decision D10.3; not needed while D14 stands)
Supabase rules in the Auth server (`mfa.go`): enrolling a **second** factor needs an aal2 session ("AAL2 required to enroll a new factor"), but enrolling the **first** factor works at **aal1**. So anyone who holds a super_admin's password could enroll their own authenticator before the real owner does.

How CleanConnect closes it (proposed default; the lead may override):
1. The new admin signs up as an ordinary `user`, then enrolls and **verifies** TOTP **before** the lead runs `update public.profiles set role = 'super_admin' ...`.
2. The guard also requires a verified TOTP factor, so a `super_admin` with no factor cannot use the console.
3. Lock enrollment afterwards on production ("Verify Enabled", above); this is Argus's recommendation (`docs/06-security.md` §16 item 4, and `knowledge/security-expert/docs/supabase-mfa-totp.md`), as is `mfa_max_enrolled_factors = 2`. The grant statement should also test for a verified factor (`UPDATE 0` means do not grant).

## Lost authenticator (not needed while D14 stands; the runbook to use if TOTP is restored)
- The docs point to a knowledge-base article that was not read. The Auth server source has recovery-code routes under `/factors/recovery-codes`, but **no docs page was found**, so do not plan on recovery codes.
- **Both authenticators lost: one runbook, in this order** (`docs/06-security.md` §16 item 4b, finding F19). The lead runs it in the dashboard SQL editor. There is no app or API path (no secret key, D6).
  1. **Confirm identity out of band** (voice or in person), never by email alone.
  2. **Demote first:** `update public.profiles set role = 'user' where id = '<uuid>';`. While the account has no factor, anyone with the password could enroll one (the first factor needs only `aal1`); without the role it reaches nothing. `private.role_changes` records it.
  3. **Remove the factors** (dashboard Authentication > Users if it offers it, else `delete from auth.mfa_factors where user_id = '<uuid>';`).
  4. **Delete the sessions:** `delete from auth.sessions where user_id = '<uuid>';`, so no `aal2` token and no console cookie (bound to `session_id`) outlives the reset.
  5. **Open enrollment** (TOTP to "Enabled" for the minutes needed), and the person **enrolls two authenticators** on two devices.
  6. **Check:** the user has exactly two verified TOTP factors, created minutes ago (`select id, friendly_name, factor_type, status, created_at from auth.mfa_factors where user_id = '<uuid>';`).
  7. **Re-grant** with the factor-checked `update` (it changes nothing without a verified factor; `UPDATE 0` means do not grant).
  8. **Lock enrollment again** ("Verify Enabled"; never "Disabled").
  Write it in the weekly review; `private.role_changes` shows the demote and the re-grant. The dashboard's factor-removal button and whether deleting the row cleans up its challenges are not verified: test the path on the preview project first.
- With one authenticator lost and one left: sign in with the other (`aal2`), remove the lost one, and the lead opens enrollment briefly for a new backup (whether a user can unenroll while enrollment is locked is not verified; if not, use the runbook above).
- Prevention: enroll a second authenticator (another device) right after the first.
