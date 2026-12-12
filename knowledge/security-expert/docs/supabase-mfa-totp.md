# MFA with TOTP for super_admin: the security review view

**Status (D14, 2026-12-12): no TOTP for `super_admin`.** D14 in `docs/decisions.md` supersedes D10.3 (and D13.4, and the TOTP part of D8). The gate is the Supabase sign-in at `aal1`, the role read fresh and the `__Host-cc_console` cookie bound to `sub` and `session_id` (no `aal` field); the console password was also removed by D15. The lead accepted the risk: the sign-in alone reaches the console, and approves to `main` once `GITHUB_TOKEN` is set (which waits for the restore point, RG8). The reviewer's job now is the compensating controls in D15 (cookie binding, CSRF and `Origin`, kill switch, budgets, Approve gate, at most 2 `super_admin`, the lead's weekly role check). **The rest of this note is the checklist to use if TOTP is turned back on** (D14 "Turning TOTP back on later": enroll first, restore the guard step, the cookie `aal` check and the screens, rotate `CONSOLE_COOKIE_SECRET`, decide freshness again).

Former decision D10.3 (superseded): every `super_admin` uses an authenticator app (TOTP) in addition to the password; `super_admin` routes need `aal2`. This note is the reviewer's checklist. The implementation notes (field names, calls, rate limits) are in `knowledge/supabase-auth-engineer/docs/mfa-totp.md`, and the full recommendations are in `docs/06-security.md` section 16, item 4.

Sources (read 2026-12-08):
- https://supabase.com/docs/guides/auth/auth-mfa (`aal` and `amr` claims, enrolling, unenrolling)
- https://supabase.com/docs/guides/auth/auth-mfa/totp (enroll, challenge, verify)
- https://supabase.com/docs/guides/auth/jwt-fields (claims reference)
- https://supabase.com/docs/reference/api/v1-update-auth-service-config (`mfa_totp_enroll_enabled`, `mfa_totp_verify_enabled`, `mfa_max_enrolled_factors`)
- https://supabase.com/docs/guides/security/production-checklist (MFA on the Supabase account itself)
- Auth server, enrollment rules: https://raw.githubusercontent.com/supabase/auth/master/internal/api/mfa.go (`validateFactors`)

## What Supabase does and does not do
- It **reports** the level: the access token has `aal` (`aal1` or `aal2`; no claim means `aal1`) and `amr` (a list of `{ method, timestamp }`, most recent first). Quote: "This assurance level is encoded in the `aal` claim in the JWT associated with the user."
- It does **not enforce** "this role needs MFA". Our guard is the control: after the role check, require `aal === 'aal2'`, a `totp` entry in `amr`, and a verified `totp` factor on the `getUser()` answer, else `403 mfa_required`. The Pro-only "Limit duration of AAL1 sessions" is not available on Free.
- TOTP is free: "TOTP MFA API is free to use and is enabled on all Supabase projects by default."
- After a factor is unenrolled, existing tokens drop to `aal1` only at the next refresh, which is why the factor check is a separate condition.

## The first-factor gap (the main review point)
- **Enrolling the first factor works at `aal1`.** Enrolling a second factor, and unenrolling a verified one, need `aal2` ("AAL2 required to enroll a new factor"). So anyone who knows a super_admin's password could enroll their own authenticator first.
- **Enroll before grant.** The new admin signs up as an ordinary `user`, enrolls and verifies TOTP (they must see the **enroll** screen; a challenge screen means a factor already exists: stop, treat it as an incident), enrolls a second authenticator, and only then does the lead run the role grant. Argus's grant statement changes nothing when no verified factor exists:
  `update public.profiles set role = 'super_admin' where id = '<uuid>' and exists (select 1 from auth.mfa_factors f where f.user_id = '<uuid>' and f.factor_type = 'totp' and f.status = 'verified');` ("UPDATE 0" means do not grant). The `auth.mfa_factors` column names come from the Auth server schema and are checked on the preview project first.
- **Demote first** when resetting an account (a lost authenticator): while the account has no factor, anyone with the password could enroll one, but without the role it reaches nothing.

## Settings to review
| Setting | Value | Why |
|---|---|---|
| Dashboard Authentication > Multi-Factor, TOTP | **Enabled** while an admin enrolls; then **Verify Enabled** (API: `mfa_totp_enroll_enabled=false`, `mfa_totp_verify_enabled=true`) on production | Verify Enabled closes the first-factor gap against later password theft: nobody can enroll a new factor. Open it only for a new admin, then lock it again |
| **Never** | TOTP **Disabled**, or `mfa_totp_verify_enabled=false` | Blocks the code check for every admin, including the lead: the console is locked |
| `mfa_max_enrolled_factors` | 2 (Vera's suggestion; one phone plus one backup) | Server default is 10; unverified factors count. Not decided by the lead |
| Challenge and verify rate limit | fixed 15 per minute per IP (burst 30) | Not customizable; separate from the email-code `/verify` limit |

## Reviewer checks
- The guard tests (D10.3 restore path, `requireTotp: true`) cover: aal1, no `aal` claim, aal2 without `totp` in `amr`, aal2 with no verified factor (including a verified phone or recovery-code factor, which is born verified), and a non-admin at aal1 getting `forbidden` first. They are in `knowledge/supabase-auth-engineer/examples/02-function-guard.test.mjs`.
- The console cookie carries `sub` and `session_id` (`knowledge/security-expert/examples/01-console-session.mjs`; `aal` only on the restore path); a new Supabase sign-in is a new session, so the old cookie stops matching.
- The lead's own Supabase, GitHub, Netlify, Stripe and Anthropic accounts each have MFA: whoever controls the lead's Supabase dashboard can undo all of this.
- Not verified: the dashboard's factor-removal button, whether deleting a factor row also cleans its challenges, and whether a user can unenroll while enrollment is locked. Test the reset path on the preview project before launch. Do not rely on the undocumented recovery-code routes in the Auth source.
