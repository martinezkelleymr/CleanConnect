---
name: threat-modeling
description: "Threat-model and security-review CleanConnect features (STRIDE, OWASP Top 10) across the browser, Supabase RLS, Netlify Functions and third-party APIs. Use for every new feature, endpoint, table or dependency."
---

# Threat modeling and security review

For each feature, list the assets (personal data, addresses and access notes, payments, tokens), the entry points (pages, `/api/*`, Supabase REST, webhooks), and the trust boundaries (browser ↔ function ↔ Supabase/Stripe/Claude/GitHub).

## STRIDE quick pass
- **Spoofing:** auth on every function (token + role; documented exceptions: Stripe webhook, scheduled functions); Stripe webhook signatures; HMAC on internal job triggers.
- **Tampering:** prices and statuses computed on the server; RLS `with check`; the stale-base check on commits.
- **Repudiation:** audit log entries for logins, approvals, payouts and admin actions.
- **Information disclosure:** RLS; signed URLs; no secrets in the bundle (CI scan); safe error messages.
- **Denial of service / cost:** rate limits; `max_tokens` caps; Netlify credit budget; Anthropic spend limit.
- **Elevation of privilege:** the role comes from `profiles.role` (a single value, granted by SQL only, read fresh under RLS), never from `user_metadata`; the console deny list; no `SUPABASE_SECRET_KEY` or `service_role` exists (D6), so a leaked key cannot bypass RLS.

## Always check
- CSP and security headers are present. No `innerHTML` with untrusted data.
- Dependencies: `npm audit`; pin versions; review any new package (maintainers, downloads, install scripts).
- Personal data: collect only what is needed. Access notes and lockbox codes are visible only to the assigned pro during the job window.
- Output: a findings table (severity, issue, fix, owner). Block release on High or Critical.
