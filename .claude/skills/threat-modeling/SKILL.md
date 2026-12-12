---
name: threat-modeling
description: "Threat-model and security-review CleanConnect features (STRIDE, OWASP Top 10) across the browser, Supabase RLS, Netlify Functions and third-party APIs. Use for every new feature, endpoint, table or dependency."
---

# Threat modeling and security review

For each feature, list the assets (personal data, addresses and access notes, payments, tokens), the entry points (pages, `/api/*`, Supabase REST, webhooks), and the trust boundaries (browser ↔ function ↔ Supabase/Stripe/Claude/GitHub).

## STRIDE quick pass
- **Spoofing:** auth on every function (token + role; `super_admin` adds a cookie bound to `sub` and `session_id`, with no TOTP (D14) and no console password (D15), so its accepted risk and compensating controls are in D15 and the sign-in alone is the only factor; the restore point is before `GITHUB_TOKEN` is set, RG8; documented exceptions: Stripe webhook, scheduled functions); the Stripe webhook is verified in the Netlify Function (raw body, `constructEvent`, 300 s both ways, `livemode`, object re-fetched with a read-only key) and writes only through `apply_stripe_event`, which needs a fresh HMAC under `STRIPE_DB_SECRET` (D9, ADR 0002); HMAC on internal job triggers.
- **Tampering:** prices and statuses computed on the server; RLS `with check`; the stale-base check on commits.
- **Repudiation:** audit log entries for logins, approvals, payouts and admin actions.
- **Information disclosure:** RLS; signed URLs; no secrets in the bundle (CI scan); safe error messages.
- **Denial of service / cost:** rate limits; `max_tokens` caps; Netlify credit budget; the $50 monthly Anthropic spend limit (budget errors are never retried).
- **Elevation of privilege:** the role comes from `profiles.role` (a single value, granted by SQL only, read fresh under RLS), never from `user_metadata`; the console deny list; no Supabase secret key or `service_role` key exists (D6), so a leaked key cannot bypass RLS.

## Always check
- CSP and security headers are present. No `innerHTML` with untrusted data.
- Dependencies: `npm audit`; pin versions; review any new package (maintainers, downloads, install scripts).
- Personal data: collect only what is needed. Access notes and lockbox codes are visible only to the assigned pro during the job window.
- Output: a findings table (severity, issue, fix, owner). Block release on High or Critical.
