# 06 Security: sign-in, roles and the function guard

Owner: `security-expert` (Argus). Date: 2026-12-08 (updated the same day for the lead's decisions **D9** and **D10**). Scope: decisions **D6** (no Supabase secret key), **D7** (Supabase Auth), **D8** (console password gate as a second factor), **D9** (Stripe webhook, [ADR 0002](adr/0002-stripe-webhook-verification.md)) and **D10** (launch settings: email codes, SMTP, TOTP, spend, passwords), plus earlier console findings.

**How to read this doc.** Each section ends with a **Rule** (what we do) and, where useful, a **Why**. Numbers are the settings to use. Section 15 lists the findings with severity, fix and owner. Section 16 states my decisions. Sources are at the end.

Severity scale used here: **Critical** = an outsider can take accounts, money or the repository today. **High** = the same, but it needs one extra mistake or condition. **Medium** = limited damage, or it weakens a control. **Low** = hygiene. Nothing in this doc is built yet, so every finding is a design requirement: it must be met before the feature ships.

---

## 1. What we protect, and where attacks come in

| Assets | Entry points | Trust boundaries |
|---|---|---|
| Accounts and sessions (access + refresh tokens) | Sign-up, sign-in, reset and Google pages | Browser ↔ Supabase Auth (direct, publishable key) |
| Personal data: addresses, access notes, lockbox codes, photos | Supabase REST, Storage, Realtime (protected only by RLS) | Browser ↔ Supabase database (RLS is the only wall) |
| The `super_admin` role | `/api/*` Netlify Functions | Browser ↔ Netlify Function ↔ Supabase (as the user) |
| The repository and production deploys (GitHub PAT) | `/api/console/*`, `/api/agent-chat` | Function ↔ GitHub, Function ↔ Claude |
| Money: Stripe holds, payouts | `/api/stripe-webhook` | Stripe ↔ Function ↔ Supabase |
| Budgets: Netlify credits (~20 deploys/month), Anthropic spend | Scheduled functions | Netlify scheduler ↔ Function ↔ Supabase |

Since D6, **no function holds a key that bypasses RLS.** Every database read and write is done either as the signed-in user under RLS, or through a narrow `security definer` function (section 13). This is a good change: a leaked function environment can no longer read every table.

---

## 2. STRIDE threat model for D6, D7 and D8

| STRIDE | Threat | Control (section) |
|---|---|---|
| **Spoofing** | Stolen or guessed password; credential stuffing (Free has no leaked-password check) | 12+ character passwords with mixed characters (5), Turnstile CAPTCHA (8), Supabase IP limits (9) |
| Spoofing | Pre-account hijack: attacker signs up first with the victim's email | Email confirmation on (6); Supabase links Google only to verified emails and drops unconfirmed identities (7) |
| Spoofing | Reset or OAuth code sent to an attacker's page | Exact redirect allow-list, no wildcards, no previews on the production project (4); PKCE (6) |
| Spoofing | Stolen `super_admin` password | TOTP required (`aal2`, D10.3); factor enrolled before the role is granted; console password on top (16) |
| Spoofing | Forged Stripe webhook or job trigger | Stripe signature checked in the Netlify Function; the database write needs a fresh HMAC under `STRIPE_DB_SECRET` (14, D9); HMAC on internal triggers |
| **Tampering** | User makes themself `super_admin` or a `pro` | No update grant on `profiles.role`; a guard trigger; roles set only in dashboard SQL (3) |
| Tampering | Agent proposes a change to sign-in code or the database | Console deny list includes `src/auth/**` and `supabase/**` (12) |
| Tampering | Cross-site request to the console | Bearer token is required anyway; plus `__Host-` cookie, Origin, `Sec-Fetch-Site` and a token (11) |
| **Repudiation** | "I did not grant that role" / "I did not approve that commit" | `private.role_changes` audit table (3); console audit log in Blobs (12) |
| **Information disclosure** | Tokens leak through XSS (they live in `localStorage`) | Strict CSP with `connect-src` pinned to our project host; no `innerHTML` (10) |
| Information disclosure | Reset code leaks through logs or the `Referer` header | Code removed from the URL at once; `Referrer-Policy: no-referrer` on auth pages (6) |
| Information disclosure | One user's identity or role leaks to another in a warm function | A new Supabase client per request; no module-level caches (11) |
| **Denial of service / cost** | Sign-up floods, email bombing, deploy or Anthropic spend burn | Supabase limits + CAPTCHA (8, 9); 2 Netlify rules + Blobs counters (9); 5 approvals/day; spend caps (12) |
| **Elevation of privilege** | A signed-out or demoted admin keeps acting with a still-valid token (up to 1 hour) | `getUser()` on admin actions; role read fresh on every request; never cached (11) |
| Elevation of privilege | A careless `security definer` RPC bypasses RLS | The RPC checklist and a catch-all pgTAP test (13) |

---

## 3. The `super_admin` role

**How it is granted.** Only the project lead grants it, in the Supabase dashboard **SQL editor**, by user id:

```sql
update public.profiles set role = 'super_admin' where id = '<user uuid>';
```

There is **no API, RPC, function or console action that changes a role.** The same goes for `pro` and `host` until Marco and Rowan design a reviewed flow for them.

**How we make sure the API can never change it** (three layers, all owned by Rowan):
1. **Grants:** `authenticated` and `anon` have no `update` privilege on `profiles.role` (column-level grants), and no insert policy on `profiles` at all. The signup trigger creates the row with `role = 'user'` and **ignores `raw_user_meta_data`** for the role (users can write their own metadata).
2. **Guard trigger:** a `before update` trigger on `profiles` raises an error if `role` changes while the request carries a JWT (`current_setting('request.jwt.claims', true)` is not empty). Requests through the API always carry claims; the SQL editor does not. This also blocks a future `security definer` function that tries to set a role by mistake.
3. **Test:** a pgTAP test proves that `authenticated` cannot change `role` by REST update, by any RPC, or on insert.

**How it is audited.**
- An `after update of role` trigger writes one row to `private.role_changes`: user id, old role, new role, `session_user`, timestamp. The `private` schema is not exposed to the API, so only the lead can read it (SQL editor).
- Every week (agent-console-ops checklist), the lead runs `select id, role from public.profiles where role = 'super_admin';`. The expected answer is **1 or 2 rows**. More than 2 is an incident.

**How it is revoked** (in this order, about 2 minutes in total):
1. SQL editor: `update public.profiles set role = 'user' where id = '<uuid>';` Every function reads the role fresh on each request, so console access stops on the **next request**.
2. SQL editor: `delete from auth.sessions where user_id = '<uuid>';` This signs the user out everywhere. `getUser()` now fails for their tokens, and their refresh tokens stop working.
3. If the person may know the console password: change `CONSOLE_PASSWORD_HASH` and `CONSOLE_SESSION_SECRET` (Production context), then redeploy. This voids every console cookie.
4. Note it in the audit log.

**Rule:** roles change only in the SQL editor; every change is in `private.role_changes`; at most 2 `super_admin` accounts.

---

## 4. OAuth and email redirect allow-list

Supabase sends Google sign-ins, confirmation links and reset links only to URLs on the **Redirect URLs** list. Supabase allows wildcards (`*`, `**`). Its own docs recommend exact URLs in production and show a `https://**--my_org.netlify.app/**` pattern for Netlify previews.

**The wildcard risk, in plain words.** With PKCE, the person who *starts* a reset holds the secret "verifier". An attacker can start a reset for the victim's email, with `redirectTo` set to a page the attacker controls. Supabase sends a genuine email to the victim. If the victim clicks, the one-time code lands on the attacker's page, which sends it back to the attacker, who has the matching verifier. The attacker now holds a session for the victim and sets a new password. **Any URL on the allow-list that someone else can publish content on is an account-takeover path.** A deploy-preview wildcard matches every preview, including previews built from branches or pull requests that we did not review.

**Rule (production Supabase project):**
- **Site URL:** `https://<production domain>`.
- **Redirect URLs, exact, no wildcards:** `https://<production domain>/auth/callback` and `https://<production domain>/auth/reset`. Nothing else.
- **No deploy previews and no `localhost`** on the production project.
- Deploy previews that need sign-in use a **separate Supabase Free project** (the Free plan allows two) with test data only, and its own exact or preview-pattern list. Its users and data are disposable.
- Google Cloud console: the authorized redirect URI is only the production Supabase callback (`https://<project-ref>.supabase.co/auth/v1/callback`).

---

## 5. Password policy on the Free plan

Supabase's leaked-password check (HaveIBeenPwned) is **Pro plan only**. Supabase stores passwords with bcrypt. Without the leaked-password check, length and character rules carry the load.

**Rule** (Auth → Sign In / Providers → Email; both projects):
- **Minimum length: 12** characters. **Decided by the lead (D10.5).** Management API `password_min_length = 12`. (Supabase says anything under 8 is not recommended; 12 lifts the minimum search space well above the 2^48 that Supabase lists for 8 mixed characters.)
- **Required characters: lowercase, uppercase letters and digits.** Dashboard option "Lowercase, uppercase letters and digits"; Management API `password_required_characters = "abcdefghijklmnopqrstuvwxyz:ABCDEFGHIJKLMNOPQRSTUVWXYZ:0123456789"` (verified 2026-12-08). Symbols are not required; length matters more and symbol rules push people toward predictable patterns.
- D10.5 plus this rule is the decided mitigation for the missing leaked-password check on Free (O5).
- **Secure password change: on** (re-authentication if the session is older than 24 hours) and **require current password when changing: on**.
- The sign-up page shows the rules up front in EN and ES and allows password managers (`autocomplete="new-password"`, paste allowed).
- Offer **Continue with Google** prominently. It moves many users off passwords entirely.
- Optional, later: a client-side check against the 10,000 most common passwords, loaded only on the sign-up and reset pages. It is a usability aid, not a control (the browser can be bypassed).
- Existing users with weaker passwords get a `WeakPasswordError` on sign-in after the rules tighten; the UI must explain it and link to reset (EN/ES).
- **Upgrade trigger:** turn on leaked-password protection when the project moves to Pro (already required before real payments, see README).

---

## 6. Email confirmation and the reset flow

**Email confirmation must be on.** With it off, Supabase treats every typed email as confirmed, which is exactly what enables the pre-account hijack in section 7.

**Custom SMTP is required before launch, on both projects (D10.2).** Supabase's built-in email sends **only to project team members** and at most **2 emails per hour**. Without custom SMTP, confirmation and reset are broken for real users, and the tempting "fix" (turning confirmation off) is a security hole. The provider is chosen during implementation.
- **Production project:** our own sending domain with **SPF, DKIM and DMARC**, separate from marketing mail. Turn **link tracking and click rewriting off**: they send every reset and confirmation link through the provider's servers. Help text and the reply address use **support@cleanconnect.com** (D10.6).
- **Preview project:** its own SMTP settings with **its own credentials** (never the production ones), a From name that says "CleanConnect (preview)", and a lower hourly limit. Without it the preview project mails only team members, so the flows cannot be tested.
- **Set `rate_limit_email_sent` explicitly.** If SMTP is set with the Management API (`PATCH /v1/projects/{ref}/config/auth`), put `rate_limit_email_sent` in the **same** PATCH body. By that path the limit **stays at 2 per hour**; only the dashboard path raises it to 30 by itself (Supabase SMTP docs, verified 2026-12-08). Start production at **30 per hour**.
- The limit is per project, so it is also a denial-of-service lever: someone who gets past CAPTCHA a few dozen times can use it up and block real confirmation and reset mail for the hour. Watch for `over_email_send_rate_limit` and raise it toward the provider's real capacity on evidence. Keep `smtp_max_frequency` at 60 s (the per-user wait).
- Read the config back with `GET` after every change.

**The server still accepts the emailed code (finding N1, High until the settings below are live).** Reset stays a **link** in the UI and in the template, and no template shows `{{ .Token }}` except sign-up. But leaving the code out of the email does **not** switch the code off. Supabase Auth stores a one-time token for every auth email it sends, and `POST /auth/v1/verify` with `{type, email, token}` checks that token and returns a session, whatever the template shows. The control is therefore the code's **length, its lifetime and the `/verify` limit**, not its absence from the email.

What the Auth server source says (supabase/auth, `master`, read 2026-12-08 from `https://raw.githubusercontent.com/supabase/auth/master/...`; the commit id was not recorded because the GitHub API was not reachable here):
- `internal/api/verify.go` 229-285 (`verifyPost`): finds the user by email, checks the token, runs `recoverVerify` for `recovery` and `magiclink` (or `signupVerify` for `signup`), then `issueRefreshToken`. No CAPTCHA and no password are involved.
- `verify.go` 746-760: type `recovery` is checked against the stored recovery token and `signup` against the confirmation token; type `email` accepts a code from **either** column. `verify.go` 796-801 (`isOtpValid`): the stored value may carry the `pkce_` prefix and still matches, so **PKCE-flow tokens are accepted too**. There is no failed-attempt counter: a wrong guess does not burn the code.
- `internal/api/api.go` 273: `/verify` has only `limitHandler(limiterOpts.Verify)`. Unlike `/signup`, `/recover`, `/resend`, `/magiclink`, `/otp` and `/token` it has **no `verifyCaptcha`**. Turnstile does not protect it.
- `internal/conf/configuration.go` 1238-1248: there is **one** email OTP length for every email code (sign-up, recovery, magic link, email change). Allowed 6 to 10, default 6. Expiry default 86400 s (1 day).
- `internal/api/apilimiter/apilimiter.go` 202-205: the verify limiter is `RateLimitVerify / (60*5)` per second with a fixed burst of 30, so the setting is "per 5 minutes per IP" and a fresh IP gets a 30-attempt burst on top. The rate-limits docs page says the same: "bursts up to 30 requests".

The risk: with the defaults (6 digits, 1 day, 30 per 5 min) a few hundred proxy IPs have a real chance of guessing a victim's reset code and taking the account. The same applies to the sign-up code: an attacker who registers a victim's address with their own password and guesses the confirmation code confirms it, and automatic Google linking (section 7) then lets that password open the account that the victim reaches with Google.

**Launch settings: approved by the lead for the production AND the preview project (D10.1), and verified in the docs on 2026-12-08.**

| Setting | Management API field | Value | Dashboard field | Why |
|---|---|---|---|---|
| Email OTP length | `mailer_otp_length` | **10** | Authentication → Sign In / Providers → Email: "Email OTP length" | One setting for every email code; 10 digits is 10^10 guesses instead of 10^6 |
| Email OTP expiry | `mailer_otp_exp` | **900** (seconds) | Same sheet: "Email OTP expiration" | Bounds how long a code, a reset link and a confirmation can be guessed |
| `/verify` rate limit | `rate_limit_verify` | **10** (per 5 min per IP; burst 30, fixed) | Authentication → Rate Limits: "Rate limit for token verifications" | The only limit on `/verify`; CAPTCHA does not cover it |

**What was verified** (Vera, from the Management API reference, the dashboard source and the Auth server source; links under Sources): all three fields exist, accept these values, and are shown in the dashboard. So the lead can set them in the dashboard; the Management API is a fallback (section 16, item 4c). Traps to avoid:
- An OTP length outside 6 to 10 (including 0 or empty) is **silently reset to 6**.
- An expiry of 0 **silently becomes 86,400 s** (1 day).
- The dashboard accepts 0 for the verify limit; the API minimum is 1. **Never send 0** for any of the three.
- So after every change, read the config back with `GET /v1/projects/{ref}/config/auth` (or reopen the dashboard) and compare. Then send one real sign-up email on the preview project and count the digits. The email-template docs still say "6-digit"; the server follows the setting.
- Not verified: whether Supabase's hosted gateway adds limits on top of the open-source server.

**The verify limit has a fixed burst of 30.** Supabase builds the limiter with a refill rate from `rate_limit_verify` and a burst of **30 that is set in code and cannot be changed**. So `rate_limit_verify = 10` means: a fresh IP can make **30 attempts at once**, then **10 per 5 minutes** (one every 30 s). It is a refill rate, not a hard cap of 10. The lead's "10 per 5 minutes per IP" is recorded as "refill 10 per 5 min, burst 30" (D10.1). There is no per-account counter, so each new IP gets a full bucket. No tighter setting exists.

**Residual risk, re-assessed with the 10-digit code** (burst 30, refill 10 per 5 min, 900 s per code):
- One IP gets at most 30 + 30 = **60 guesses per 15-minute code**.
- 300 proxy IPs: 18,000 guesses. That is a **0.00018%** chance per code (it would be 1.8% at 6 digits).
- Asking for new codes does not add much: guesses are limited per IP, not per code, and each new code needs a CAPTCHA, a real email to the victim and the 60 s per-user wait. Over a whole day one IP makes about 30 + 2,880 guesses.
- 1,000 IPs for a full day: about 2.9 million guesses, a **0.03%** chance against one account. An attacker with about 100,000 IPs for a full day reaches about **3%**, and sends the victim dozens of emails while doing it.
- **Verdict: Low residual risk** for our threat model once the three settings are live on a project. The 10-digit length does the real work; the verify limit and the 15-minute life bound it. Until they are live, N1 stays **High** and blocks launch on that project.
- Keep the code for **sign-up confirmation only** (the UI never offers a code for reset). The lead watches the Auth logs for bursts of `403 otp_expired` on `/verify`.

**The 15-minute expiry also shortens links.** `mailer_otp_exp` sets the life of every email link too: sign-up confirmation, password reset, email change and invite. After 15 minutes the user gets `otp_expired`. That is good for security: a forwarded, logged or stolen link dies sooner. The UI must make it painless: every screen that waits for an email offers "Send a new email" (EN/ES), and every email says "This link is valid for 15 minutes" (EN/ES). Owners: Vera (flows), Wren (copy).

Any UI that takes a code (the sign-up confirmation screen) must accept **6 to 10 digits** and never hard-code 6: the setting allows 6 to 10, and the tests cover 6, 8 and 10.

**Reset flow (rule):**
1. The user enters their email on `/auth/forgot` (with CAPTCHA). The page always says "If an account exists, we sent a link" (EN/ES), so it does not reveal who has an account.
2. `resetPasswordForEmail(email, { redirectTo: 'https://<prod>/auth/reset' })` with the client set to **`flowType: 'pkce'`**.
3. The link returns with `?code=...`. The page exchanges it for a session (`exchangeCodeForSession`) and then **immediately** removes it from the address bar with `history.replaceState`.
   - The code is **single use** and valid for **5 minutes** after it reaches the app (Supabase PKCE docs).
   - The emailed token (the link and the code behind it) lives for **Email OTP expiry**, set to **900 seconds** (D10.1; the default is 1 day). This is the lifetime an attacker has to guess the code, so it is a launch requirement, not a nicety.
   - PKCE stores the verifier in the browser that asked for the reset, so the link must be opened **on the same device and browser**. The page explains this in EN/ES and offers "Send a new link".
4. The user sets a new password with `updateUser({ password })`, then the app calls `signOut({ scope: 'others' })` so other devices are signed out.
5. **No tokens in logs or `Referer`:**
   - `/auth/*` pages send `Referrer-Policy: no-referrer` and load **no third-party scripts** except Turnstile.
   - No function, analytics or error reporter logs full URLs, request bodies or `Authorization` headers.
   - Never put tokens in query strings to our own `/api/*`; tokens go only in the `Authorization` header.

---

## 7. Google and email accounts with the same address

Supabase **automatically links** identities that share an email address into one user. Its docs warn that linking to an unverified email enables **pre-account takeover**, and that when it links, it **removes the other unconfirmed identities** of that user.

The attack it prevents: an attacker signs up with `victim@gmail.com` and a password but never confirms. Later the victim signs in with Google. Without the protection, the attacker's password would now open the victim's account.

**Rule:**
- Email confirmation **on** (section 6). An unconfirmed password account cannot sign in at all.
- Rely on Supabase's automatic linking only. **Manual linking: off. Anonymous sign-ins: off.**
- Our code keys everything on `auth.users.id`, **never on email**. No function or SQL looks up a user by email to grant access.
- Sign-up with an email that already exists shows the same "check your email" message as a new sign-up (no account enumeration).
- Test (Tessa): unconfirmed password sign-up, then Google sign-in with the same email, then the old password must fail.

---

## 8. CAPTCHA

Supabase supports **hCaptcha** and **Cloudflare Turnstile** on sign-up, sign-in and password reset. The CAPTCHA secret is stored in the Supabase dashboard (Attack Protection), not in Netlify.

**Rule: use Turnstile**, on sign-up, password sign-in and forgot-password. It is free, usually shows no puzzle, and its CSP needs are documented and small.

**CSP impact** (Cloudflare docs): add `https://challenges.cloudflare.com` to `script-src` and `frame-src`, on the auth pages only if we split headers by path. Nothing else is needed (`connect-src 'self'` is already there). hCaptcha would need its own hosts; I could not fetch hCaptcha's docs from this environment, so if we ever switch, verify its CSP list first.

Accessibility (Wren): check the widget with VoiceOver and TalkBack, and give it an EN/ES label.

---

## 9. Rate limits

### 9.1 Supabase Auth's own limits (Free plan defaults)

| What | Counted by | Default | Our setting |
|---|---|---|---|
| Emails sent | Project | 2/hour with built-in email (stays 2/hour if SMTP is set by API) | Custom SMTP on both projects (D10.2); set `rate_limit_email_sent` explicitly, start at **30/hour** (section 6) |
| Sign-up, recover, resend, magic link, OTP, `PUT /user` | IP | 30 per 5 min, burst 30 | Keep |
| One user asking again for a confirmation, reset or OTP | User | 60 s wait | Keep |
| `/verify` (confirmation, reset and magic-link codes; **no CAPTCHA**) | IP | 30 per 5 min, burst 30 | **`rate_limit_verify` = 10** (refill 10 per 5 min; the burst of 30 is fixed), with OTP length **10** and OTP expiry **900 s**: decided (D10.1), both projects, see section 6 |
| `/token` (password sign-in **and** refresh) | IP | 150 per 5 min, burst 30 | Keep; CAPTCHA covers guessing |

What this means: one IP can try about **150 passwords every 5 minutes**, and Supabase does not lock accounts. That is why Turnstile on sign-in is a requirement, not a nice-to-have. Supabase's "forward the real user IP" feature needs a secret key, so it is not available under D6; it is also not needed, because sign-in now goes **directly from the browser** to Supabase.

The Supabase Auth source we read lists a rate limit on `PUT /user` but none on `GET /auth/v1/user` (what `getUser()` calls). That is not yet verified against the deployed Auth version, so **treat `GET /auth/v1/user` as rate limited until verified**: call `getUser()` only on admin requests, once per request, never in a loop.

### 9.2 Netlify's two code-based rules

Sign-in no longer touches Netlify, so the rules move to what still costs money or controls the repository:

| Rule | Function and path | Limit (per IP + domain) | Why |
|---|---|---|---|
| 1 | `agent-chat` at `/api/agent-chat` | **10 requests per 60 s** | Each call spends Anthropic tokens |
| 2 | A single **console router** at `/api/console/:action` (login, agents, proposals, approve, jobs, logout) | **30 requests per 60 s** | Covers the console password form and Approve with one rule |

Netlify applies these before the function runs, so blocked requests cost no function time. Merging the console endpoints into one router is what makes this fit in two rules (owner: Linus, with Nell).

### 9.3 Blobs counters (strong consistency), keyed by verified user id after auth

| Counter | Limit |
|---|---|
| Console password failures | 5 per 15 min per user **and** per IP, then 15 min lockout |
| Chat messages | 30 per hour per user |
| Background agent jobs | 10 per day |
| **Approvals** | **5 per day** (America/New_York day) |
| Deploys | Warn at 15, block at 18 per month |
| Anthropic tokens | Daily budget (section 12) |
| Other user functions (e.g. booking create) | Per user, set per function by its owner |

All return `429` with `Retry-After`.

---

## 10. Sessions in the PWA

supabase-js keeps the session (access **and refresh** token) in `localStorage`. HTTP-only cookies are not an option for a browser app like ours (Supabase docs). So **any XSS on our origin can steal a session**, and on Free a refresh token **never expires** (session time limits and inactivity timeouts are Pro only). XSS is therefore our biggest account risk.

**Rule:**
- **Strict CSP** on every page (Nell sets it in headers; `netlify.toml` and `_headers` are on the console deny list):
  ```
  default-src 'self';
  script-src 'self' https://js.stripe.com https://challenges.cloudflare.com;
  frame-src https://js.stripe.com https://challenges.cloudflare.com;
  connect-src 'self' https://<project-ref>.supabase.co wss://<project-ref>.supabase.co https://api.stripe.com;
  img-src 'self' data: blob: https://<project-ref>.supabase.co;
  style-src 'self' 'unsafe-inline';
  object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
  ```
  - `connect-src` names **our project host only**, never `*.supabase.co`: a wildcard would let stolen tokens be sent to an attacker's own Supabase project.
  - No `'unsafe-inline'` or `'unsafe-eval'` in `script-src`. `style-src 'unsafe-inline'` is a known smaller gap to remove later.
  - `/console*` gets a tighter policy: no Stripe, no Turnstile, `frame-src 'none'`.
- No `innerHTML` with untrusted data; model output is shown as escaped text (llm-safety).
- **Refresh-token rotation and reuse detection stay on** (Supabase default; reuse interval 10 s). A reused refresh token ends the whole session.
- **Access-token lifetime: 3600 s** (Supabase default). Admin actions use `getUser()`, so a shorter lifetime is not needed for them.
- **Sign-out scope:** the "Sign out" button uses `scope: 'local'` (this device). Account settings offer "Sign out of all devices" (`scope: 'global'`). After a password reset: `scope: 'others'`. Note that supabase-js defaults to `global`, so always pass the scope.
- The service worker never caches Supabase or `/api/*` responses (pwa-core).

---

## 11. CSRF and the per-request function guard

### 11.1 CSRF
- **Bearer APIs are not CSRF-prone.** A browser never attaches the `Authorization` header on its own. Functions must read the token **only** from `Authorization: Bearer`, never from a cookie or query string, and must not send permissive CORS headers.
- **The console cookie is the one exception** and gets all four defences:
  - name `__Host-cc_console`, flags `Secure; HttpOnly; SameSite=Strict; Path=/`, no `Domain` (the `__Host-` prefix requires `Path=/`);
  - `Origin` must equal the site URL on every POST (reject if missing);
  - `Sec-Fetch-Site` must be `same-origin` when present;
  - header `X-Console-CSRF` = HMAC(`CONSOLE_SESSION_SECRET`, `"csrf." + sid`), returned at console login and kept in page memory only.
- Because every console request **also** needs the Bearer token (D8), a forged cross-site request fails even before these checks.

### 11.2 The guard, in this order, on every request

```ts
// netlify/functions/_lib/guard.ts (shape only; Linus builds it)
export async function guard(req: Request, opts: { role?: "super_admin"; admin?: boolean; limit?: Limit }) {
  if (await consoleDisabled(opts)) return json(503, "disabled");          // 1 kill switch
  const token = bearer(req);                                                // 2 auth
  if (!token) return json(401, "no_token");
  const sb = createClient(URL, PUBLISHABLE_KEY, {                           //   new client per request
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const who = opts.admin ? await sb.auth.getUser(token) : await sb.auth.getClaims(token);
  if (who.error) return json(401, "invalid_token");
  const { data: p } = await sb.from("profiles").select("role").single();    // 3 role, fresh, under RLS
  if (!p || (opts.role && p.role !== opts.role)) return json(403, "forbidden");
  if (opts.limit && !(await take(opts.limit, userId(who)))) return json(429, "rate_limited"); // 4
  return { sb, userId: userId(who), role: p.role };                         // 5 the handler validates input next
}
```

- **getClaims vs getUser:**
  - `getClaims()` checks the token's ES256 signature against the project's public keys (JWKS). It is fast and needs no Auth round trip, but it **cannot know** that the user signed out, was deleted or banned; the token stays valid until `exp` (up to 1 hour).
  - `getUser()` asks Supabase Auth. Verified in the Auth source: it rejects tokens whose session no longer exists (`session_not_found`), whose user is gone, or who is banned.
  - **Rule:** `getUser()` for every `super_admin` action (Agents page data, chat, jobs, Approve, console login). `getClaims()` for ordinary user requests. With either, also assert `aud = authenticated` and `iss = https://<project-ref>.supabase.co/auth/v1`.
- **Role read fresh under RLS** from `public.profiles` with the user's own client, on **every** request. Fail closed: no row means 403.
- **Never cache role decisions.** Netlify reuses warm function instances across different users. So **no module-level Supabase client, no module-level map of users or roles, no memoised `guard()`**. Caching the public JWKS keys is fine; caching *decisions* is not.
- **401 vs 403:**
  - **401** `{error:"no_token" | "invalid_token" | "console_session_required"}` with `WWW-Authenticate: Bearer`: we do not know who you are, or the console second factor is missing or expired. The client refreshes or signs in again.
  - **403** `{error:"forbidden"}`: we know who you are and you may not do this. The client must not retry.
- **Why this order:**
  - The kill switch goes first so a disabled console does no work at all.
  - Rate limits come after auth so they are counted per **verified user**. An attacker cannot burn someone else's budget, and unauthenticated floods are already stopped by the Netlify IP rules (9.2).
  - Input validation comes last, so unauthenticated callers learn nothing from validation errors.
- **Console routes** add one step between 3 and 4: verify the `__Host-cc_console` cookie (signature, `exp`, idle time, not revoked, and `cookie.sub === userId`) plus the CSRF checks for POSTs.

### 11.3 Documented exceptions (no user token)

| Function | Instead of the user guard | Decision needed |
|---|---|---|
| `/api/stripe-webhook` and `/api/stripe-webhook-connect` | Stripe signature checked **in the Netlify Function** (`constructEvent`, raw body ≤ 64 KB, 300 s tolerance, plus a refusal of timestamps more than 300 s in the future), each route with its own secret and allow-list, before any parsing or database work; then the object is re-fetched from Stripe and written through `public.apply_stripe_event`, which checks an HMAC under `STRIPE_DB_SECRET` instead of `auth.uid()` (section 14, [ADR 0002](adr/0002-stripe-webhook-verification.md)) | Decided (D9). Design signed off (14.1); built in phase 5 |
| Scheduled: Supabase keep-alive | Calls `public.keepalive()`, a `security invoker` function that returns `1` and reads no table; `execute` granted to `anon` | None |
| Scheduled: reminders, nightly sync (later) | A narrow `security definer` RPC per job. It checks HMAC(`JOB_DB_SECRET`, timestamp), stored in Supabase Vault, and rejects stale timestamps. Proposed (O7): the same shape as D9, that is a 60 s window, an HMAC over the job's typed fields, and a secret used for nothing else. Build only when a job needs it | Lead: approve per job (O7) |
| Background functions | HMAC-signed internal trigger from the starter function (which ran the full guard) | None |

Nell must confirm whether a deployed scheduled function can also be called by URL. Until confirmed, assume it can, which is why each job RPC checks its own secret.

---

## 12. Agent Console controls (earlier findings, folded in)

- **D8 and D10.3, the extra factors:** console routes need a `super_admin` Supabase session (`getUser()`) at **`aal2`** (TOTP verified in this session, D10.3) **and** the console password cookie. Details and my position are in section 16.
- **Console session:** `__Host-cc_console`, **30 minutes idle, 8 hours absolute**, checked on the server from the signed payload `{ sid, sub, session_id, aal, iat, last, exp }`. The cookie is re-signed with a new `last` on each request. Logout adds `sid` to a revoked list in Blobs.
- **Console password:** scrypt (`N=2^17, r=8, p=1`), compared in constant time. It must be **different** from the lead's Supabase or Google password: at least 20 random characters from a password manager.
- **Secrets in the Production context only:** `CONSOLE_PASSWORD_HASH`, `CONSOLE_SESSION_SECRET`, `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `JOB_SIGNING_SECRET`, `JOB_DB_SECRET`. Functions scope only. Deploy previews do not get them, so the console returns 503 on previews.
- **Kill switch, three layers** (fastest first):
  1. **Provider revoke** (seconds, no deploy): revoke the GitHub PAT; disable the Anthropic key.
  2. **Blobs flag** (seconds, no deploy): `console-flags` → `enabled = false`, set by the lead with the Netlify CLI. Every console function checks it first.
  3. **Env + redeploy** (minutes, costs 1 deploy): `CONSOLE_ENABLED=false`.
  - A fourth lever is always available: demote the role (section 3).
- **Spend caps:**
  - A monthly limit in the Anthropic Console: **$50, decided (D10.4)**. The lead sets it; Anthropic enforces it (04 §3.4).
  - A daily budget in Blobs: **still open (O4)**. Proposed so far: 1,000,000 tokens. My recommendation is below.
  - `max_tokens` per call: **4,000** for chat, **16,000** for proposals.
- **Daily budget: my recommendation (for the lead, O4).**
  - The problem: Linus's numbers (04 §3.4) show 1,000,000 tokens a day costs about $4 to $20 at Opus 5.5 prices, so $50 can be gone in **3 to 13 days**. That is a cost denial of service: a stolen admin session or a prompt-injected agent loop can burn the month in a day or two, and the console then stops until the 1st.
  - Count **estimated spend, not raw tokens.** Input, output and cache reads differ in price by up to 50 times, so a token count cannot predict cost.
  - **Daily limit: 150 cents of estimated spend** (America/New_York day), from `usage` × the price table that 04 §3.4 already keeps, in integer cents. 31 days × $1.50 = $46.50, so the month always fits under $50 and Anthropic's hard stop is never the first limit hit.
  - **Backstop: keep 1,000,000 tokens a day**, so a wrong price table cannot remove the limit.
  - Check the budget **before** each call. One call can overshoot by at most its `max_tokens` (16,000 output tokens, about 32 cents).
  - If the lead prefers a token-only rule: about **250,000 tokens a day** (Linus's figure). It usually lasts the month, but an output-heavy day can still cost about $5.
- **At most 5 approvals a day**, plus the deploy counter (warn 15, block 18 per month).
- **Audit log** (Blobs `audit`, 12 months): console login ok/fail, chat, job, proposal, approve/reject, commit SHA, kill-switch changes. Never secrets, tokens or personal data.
- **Canonical path policy** (deny always wins; checked when a proposal is saved **and** at commit; ≤ 20 files, ≤ 200 KB; reject `..`, absolute paths, backslashes, NUL, `%2e`/`%2f`, paths over 300 characters, non-UTF-8):
  - **Allow:** `src/**`, `public/**`, top-level `*.html`, `styles/**`, `docs/**`, `tests/**`.
  - **Deny:**
    - Repo and agent files: `.github/**`, `.claude/**`, `knowledge/**`, `CLAUDE.md`, `docs/decisions.md`, `docs/adr/**`, `.env*`.
    - Netlify and server code: `netlify.toml`, `netlify/**`, `**/_headers`, `**/_redirects`, `public/sw.js`.
    - Console and shared code: `console.html`, `src/console/**`, `shared/**`, **`src/auth/**`** (decided in section 16).
    - Build and dependencies: `vite.config.*`, every `*.config.{js,mjs,cjs,ts}`, `tsconfig*.json`, `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `scripts/**`.
    - Database: `supabase/**`.
  - Also: `docs/06-security.md` itself should be denied, because it defines the policy. I recommend adding it (needs the lead's approval).

---

## 13. Checklist for every `security definer` RPC

Prefer `security invoker` + RLS. Use `security definer` only when RLS cannot express the rule. Then every item below is required, and Argus reviews it:

1. **One business action** per function (e.g. `accept_job(booking_id)`), not a generic "update row".
2. `security definer set search_path = ''`, and **every** name is schema-qualified (`public.bookings`, `auth.uid()`).
3. Privileges: `revoke all on function ... from public, anon, authenticated;` then `grant execute ... to authenticated`. `anon` gets execute only for the named cases in 11.3: `apply_stripe_event` (the only `security definer` one), and `keepalive` and `quote_price` (both `security invoker`). Supabase grants execute to `anon` by default, so the revoke is not optional.
4. The first lines check identity and role: `if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;`, then read the role from `public.profiles`, then check that the caller **owns or is assigned to** the target row. An execute grant does not limit which rows come back.
   - **Named exception: `public.apply_stripe_event`** (D9, [ADR 0002](adr/0002-stripe-webhook-verification.md)). Its caller is the Stripe webhook, which has no user, so it cannot check `auth.uid()`. It is executable by `anon` only (not `authenticated`). Its first checks are argument formats, then |now − ts| ≤ 60 s, then an **HMAC-SHA256 under `STRIPE_DB_SECRET`** read from Vault. **That HMAC replaces the identity check.** Instead of "owns the row", it matches the booking's stored PaymentIntent id, currency and amount. Every other item on this list still applies to it.
   - Any new `anon` exception needs my sign-off and the lead's approval (O7 for scheduled data jobs).
5. Validate every argument: type, length, allowed values, cents ≥ 0. No dynamic SQL from arguments; if unavoidable, use `format('%I', ...)` / `%L`.
6. Return only the columns the caller needs. Never `returns setof public.<table>`.
7. Never set or change `profiles.role` (the guard trigger blocks it anyway).
8. Write an audit row for money, status and trust changes.
9. Error messages say what failed, never what data exists.
10. Owned by `postgres`, created by a migration (not by hand), and lives in `public` only if it must be callable through the API. Trigger-only functions go in `private` (like `private.handle_new_user()`), and `private` stays out of the exposed schemas.
11. **pgTAP:** anon denied (`42501`), stranger denied, wrong role denied, happy path. Plus one **catch-all test** that scans `pg_proc` in `public`: every `prosecdef` function has `search_path=''` in `proconfig`, and **no** function (definer or invoker) has `execute` for `anon` unless it is on the named list: `apply_stripe_event`, `keepalive`, `quote_price`. For `apply_stripe_event` the test also asserts that `authenticated` has no `execute`.
12. Supabase Security Advisor shows no warnings for the function.

---

## 14. The Stripe webhook under D6 (D9, ADR 0002)

**Decided (D9, lead decision 4).** Stripe's signature is checked **in the Netlify Function**, not in the database. The full design is [ADR 0002](adr/0002-stripe-webhook-verification.md) (final, commit `72b602f`). It replaces my earlier option B (signature checked in SQL). What is rejected, and why:
- **Signature in SQL (old option B):** the lead ruled out a database function. It also kept the Stripe secret in a second store.
- **A Supabase Edge Function:** it is another server (D1), and Supabase gives every Edge Function RLS-bypassing keys by default (D6).
- **A secret key for the webhook only (old option D):** still rejected. It brings back the key D6 removed, on the most exposed endpoint.

**The design in short:**
1. **Two routes, two secrets.** `/api/stripe-webhook` (`STRIPE_WEBHOOK_SECRET`) takes the five payment and dispute types. `/api/stripe-webhook-connect` (`STRIPE_CONNECT_WEBHOOK_SECRET`) takes only `account.updated`. Each route refuses the other's types.
2. The function reads the raw body and refuses more than 64 KB (`413`) before any HMAC work.
3. It runs `stripe.webhooks.constructEvent` with a 300 s tolerance, **and** its own check that the signature timestamp is not more than 300 s in the **future** (stripe-node does not reject future timestamps). Any failure is `400`. Nothing is parsed or written before this.
4. `event.livemode` must match the deploy context; a type off the route's allow-list gets `200` and no database call.
5. It **re-fetches** the object from Stripe with `STRIPE_RESTRICTED_KEY`: **Read** on PaymentIntents, Disputes and connected Accounts, nothing else. It uses the retrieved values, not the event body.
6. It calls `public.apply_stripe_event(...)` as `anon` with typed fields, a timestamp and an HMAC-SHA256 under `STRIPE_DB_SECRET` (a secret we make; not a Stripe secret).
7. The RPC checks formats (amount 1 to `MAX_PAYMENT_CENTS` = 500,000), then |now − ts| ≤ 60 s, then the HMAC (secret read from Vault, compared as HMACs under a random key), then the allow-list. It records each event id once, locks the booking, matches the stored PaymentIntent id, `usd` and the amount, and moves state forward only. A non-`usd` currency is recorded as `rejected_mismatch`. "Not ready yet" (no PaymentIntent stored yet, or a dispute before its capture) raises `CS409`, which rolls back and becomes `503`, so Stripe retries.
8. The function answers 2xx only after the RPC has committed. The webhook never calls a Stripe write API. A secured hold on an `expired` or `cancelled` booking (`needs_cancel`) is released by the customer's own cancel path, `release_hold` under the user's token (ADR §8.4).

**Why `anon` plus an HMAC is acceptable here.** `apply_stripe_event` is the one `security definer` function that `anon` may execute (section 13, item 4). It has no user, so it cannot check `auth.uid()`; the HMAC takes that place. Without `STRIPE_DB_SECRET`, an anonymous caller can only make Postgres run cheap format checks and one short HMAC. With the secret, an attacker can still only move a **real** booking **forward**, and only with that booking's stored PaymentIntent id, amount and currency.

### 14.1 Security review of ADR 0002 (Argus, 2026-12-08)

**What I reviewed:** ADR 0002 as finalized by Penny on 2026-12-08 (commit `72b602f`), including §8 (payments details), and D9 as updated to match.

**STRIDE pass:**

| STRIDE | Threat | Control in the ADR | Verdict |
|---|---|---|---|
| Spoofing | Forged Stripe request | `constructEvent` on the raw body, 300 s tolerance, before any parsing | OK |
| Spoofing | A captured delivery with a future timestamp, replayed later | The function's own check refuses a timestamp more than 300 s ahead (stripe-node only checks age) | OK, good catch by Penny |
| Spoofing | An event signed for one endpoint sent to the other | Separate secrets; each route has its own allow-list; `event.account` must equal the Account's id | OK |
| Spoofing | Leaked webhook secret | Object re-fetched with a different key; only an object id is taken from the event | OK |
| Spoofing | Direct anonymous call to the RPC through Supabase REST | HMAC under `STRIPE_DB_SECRET` over every field, 60 s window | OK |
| Tampering | Changed field in a signed call | The HMAC covers every field; format checks forbid `\|`, so the string is unambiguous; one shared test vector for TypeScript and SQL | OK |
| Tampering | Replay, duplicates, out-of-order events | Ledger insert per event id; 60 s window; the retrieved status decides; forward-only; `CS409` rolls back so nothing is lost | OK |
| Tampering | Wrong amount, currency or booking | Amounts are only compared, never set; a per-status amount field; `capture_cents` stored before capture; non-`usd` is a mismatch | OK |
| Tampering | A customer stores someone else's PaymentIntent id on their booking (`attach_payment` takes a client-supplied id) and gets our write key to act on it | Penny's check before the `needs_cancel` cancel | **Partial: S9** |
| Repudiation | "Which event changed this booking?" | Ledger row with outcome; audit row (section 13, item 8) | OK, but the alert path is not defined (S2) |
| Information disclosure | Secrets or personal data leak | Webhook secrets only in Netlify; the RPC returns one word; the ledger has RLS on and no grants; logs hold no body, header or secret | OK; add tests (S6) |
| Denial of service | Anonymous spam on the RPC or the routes | Format and amount checks before hashing; body cap before HMAC; short canonical string | Acceptable (like `quote_price`) |
| Elevation of privilege | Abuse of an `anon` `security definer` function; the restricted key gains rights later | Revoke from `public`, `anon`, `authenticated`; grant `anon` only; `search_path = ''`; one action. Restricted key is Read on three resources; adding any permission needs my review; a test proves it cannot cancel | OK |

**Findings:**

| # | Severity | Issue | Fix | Owner |
|---|---|---|---|---|
| S9 | Medium | `attach_payment` stores a **client-supplied** PaymentIntent id, and any signed-in customer can call it straight through REST. A customer who learns another person's `pi_` id can store it on their own booking. Every later Stripe **write** that uses the stored id then acts on the victim's PaymentIntent with our write key. Penny's check covers the `release_hold` cancel. It does not yet cover the other write paths that read the stored id: the "prevention" cancels in `bookings-create` (stale rows) and `bookings-cancel` (`requested` booking), and the captures in `complete_job` and `cancel_booking`. The worst case is cancelling a stranger's card hold. Money cannot move to the attacker, because the destination and amounts are fixed on the PaymentIntent | **Confirmed, and extended:** before **every** Stripe write on a stored id (cancel, capture, refund), the function retrieves the PaymentIntent and requires `metadata.booking_id` = this booking, `currency = 'usd'`, and the amount the action expects. On a mismatch: no Stripe call, `409`, and an alert (it is a sign of abuse). One helper in `_lib`, so no path can skip it. Better still, Penny's alternative in 03 §5.3: the function writes the id it just created, and the client never supplies it | Penny (design), Linus (helper), Tessa (one test per write path) |
| S2 | Medium | "Logged and alerted" has no defined alert path. Netlify Free keeps function logs for 1 day, so `stripe_object_not_found` (a sign of a leaked webhook secret), `rejected_mismatch`, `needs_cancel`, `stripe_hold_lost`, repeated `CS401` and `CS409` over 1 hour could go unseen | The webhook writes one entry per alert to the `audit` Blobs store, and the console shows unread alerts. Stripe's failure emails go to the lead. The weekly review reads `public.stripe_events` for any outcome other than `applied`, `stale` or `duplicate` (SQL editor) | Linus (audit and console), Nell (Blobs), Penny (Stripe settings) |
| S3 | Low | Deploy previews and branch deploys build code from branches. Any live Stripe value in those contexts is exposed to that code. ADR §8.3 also points the test-mode endpoints at one stable branch-deploy URL | Every live Stripe value (`STRIPE_SECRET_KEY`, `STRIPE_RESTRICTED_KEY`, both `whsec_` secrets) and the production `STRIPE_DB_SECRET` are set in the **Production context only**. The branch deploy gets test-mode values tied to the preview Supabase project. The `livemode` check must fail closed if the key prefix is neither `rk_live_` nor `rk_test_` | Nell, Penny |
| S4 | Low | The ADR says `STRIPE_DB_SECRET` is "32 random bytes as hex", but not whether the HMAC key is the hex text or the decoded bytes. TypeScript and SQL could differ and every call would fail | Fix the encoding in the ADR (I suggest the hex text as UTF-8 bytes on both sides); the shared test vector pins it | Rowan, Linus |
| S5 | Low | A real event over 64 KB gets `413` on every retry and is lost | Keep the alert on `413`. If one ever appears, raise the cap for that route or switch to Stripe's thin events. The re-fetch means the body is only needed for its id and type | Penny, Linus |
| S6 | Low | Missing negative tests around secrets | pgTAP: `anon` and `authenticated` cannot read `vault.decrypted_secrets` or `public.stripe_events`. No RPC error message contains the secret or the computed HMAC. The function is `volatile`, so PostgREST serves it only by POST and its arguments never sit in a URL | Tessa, Rowan |
| S8 | Low | `public.max_payment_cents()` is a new function in `public`. Supabase grants `execute` to `anon` by default, and the catch-all test (section 13, item 11) fails on any `anon`-executable function that is not on the named list | `revoke execute ... from public, anon, authenticated`; the `security definer` RPCs that call it run as the owner, so they still can. Do not add it to the exception list | Rowan |

**Closed by the final ADR:**
- **S1** (no typed fields for `account.updated`): closed. The function derives one word, `enabled`, `restricted` or `pending` (ADR §4.2), which fits `p_status`. Order is kept by the signed `p_ts` against `pros.stripe_synced_at`.
- **S7** (partial captures): closed. `capture_cents` is stored by a user-token RPC before capture, and `amount_received` must equal it.

**Penny's new items, each checked:**
- The second endpoint and secret: needed (Connect events have their own scope) and correctly isolated. OK.
- The future-timestamp refusal: correct, needed and tested. OK.
- `CS409` → `503`: it is raised only after the HMAC, so an anonymous caller cannot trigger it. The rollback keeps the ledger clean for the retry. OK, with the 1-hour alert (S2).
- Non-`usd` → `rejected_mismatch`: right; a retry cannot change a real Stripe object. OK.
- Restricted key, Read on three resources only: right; `payment_intent_write` stays None, and a test-mode check proves cancel fails. OK.
- `MAX_PAYMENT_CENTS` = 500,000: fine as a security bound. One SQL source and a test that it equals the TypeScript constant. See S8 for its grant.
- `needs_cancel` released through `release_hold` under the user's token: right; the webhook stays read-only toward Stripe. The `metadata.booking_id` check: **confirmed as mandatory**, and extended to every write path (S9).

**Verdict: SIGN-OFF** on the design in ADR 0002 (commit `72b602f`). There is no Critical or High finding.
- Conditions: **S9 and S2** are fixed in the design **before the phase 5 build starts**. S9 is a payments-path change that Penny owns (ADR §8.4 and 03 §5.3); S2 is a small console and Blobs addition. S3 to S6 and S8 go into the phase 5 build and its tests.
- This signs off the **design**. I review the SQL migration, the two webhook routes, the write-path helper and the pgTAP and Vitest suites again before payments go live.
- Payments still need the Supabase Pro upgrade first (section 5 and the README), which also turns on leaked-password protection (O5).

**Round 3: Penny's fixes (ADR commit `5d63cb7`, 03 §5.3 and §5.5, Argus, 2026-12-08).**

| # | Status | What the ADR now says | Left over |
|---|---|---|---|
| S9 | **Addressed** | Two layers (ADR §8.7). Layer 1: the browser never sends a PaymentIntent id; the function stores the id Stripe just returned, through `attach_payment` with an HMAC proof. Layer 2: every Stripe write on a stored id goes through one helper (`_lib/stripe-writes.ts`) that re-reads the PaymentIntent with the read-only key and checks `metadata.booking_id`, `usd`, the amount and, for a capture, `capture_cents`. A failed check makes no Stripe write, answers `409 payment_mismatch` and raises `stripe_write_mismatch`. A source-scan test keeps `STRIPE_SECRET_KEY` and the write calls in that one file | 05 does not list the §8.7 tests yet (S11) |
| S2 | **Addressed** | Three channels (ADR §8.8): alerts in the `audit` Blobs store shown in the console, Stripe's failure emails, and a weekly SQL check with two queries | **[A]** The lead confirms in the Stripe Dashboard that failure emails exist for all four endpoints |
| S3 | **Addressed** | ADR §6.1: live Stripe values only in the Production context. `stripeMode()` accepts only `rk_live_` or `rk_test_`, refuses a live key outside Production, and fails closed (`500 misconfigured` plus an alert) | **[A]** Nell confirms the run-time context property. Nell checks once in the Netlify UI that no live value is visible to previews or branch deploys |
| S4 | **Addressed** | 64 lowercase hex characters, decoded to 32 bytes on both sides, with a pattern check before use (an empty key is impossible), and one fixture file shared by Vitest and pgTAP | None |
| S5 | **Addressed** | `413` raises the `payload_too_large` alert; the fix is a higher cap or thin events | None |
| S6 | **Partly** | 05 X7 covers `anon` and `authenticated` on `stripe_events` | Still to add (phase 5): no read of `vault.decrypted_secrets` for either role, no secret or computed HMAC in any error, and the RPC is `volatile` (Tessa, Rowan) |
| S8 | **Addressed** | `max_payment_cents()` has `execute` revoked from `public`, `anon` and `authenticated`. It is not on the exception list, and pgTAP proves `42501` | None |

**The `attach_payment` HMAC proof is acceptable.**
- It is `authenticated`-only, so the named `anon` exception list does not change. It still checks `auth.uid()` first, so it follows section 13 item 4 **and** adds the proof.
- The proof covers the booking, the PaymentIntent id, `auth.uid()` and a timestamp within 60 s. A browser has no `STRIPE_DB_SECRET`, so a direct REST call fails with `CS401`. A proof cannot be moved to another booking or another user.
- The id is stored once. The client secret goes to the browser only after the attach succeeds. On failure the function cancels only the PaymentIntent it created in the same request, using the id from Stripe's response.
- The proof uses the same `STRIPE_DB_SECRET` as `apply_stripe_event`, kept apart by a different prefix (`cc-attach-v1` against `cc-stripe-v1`) and a different field layout. I accept one key for both: they live in the same place, so a leak of one is a leak of the other anyway. Layer 2 still protects every Stripe write if that key leaks.

**Two other changes in `5d63cb7`, both acceptable:**
- A PaymentIntent without our `metadata.booking_id` (for example a Stripe Billing invoice) is ignored with `200`. A dispute on one still alerts. We always write the metadata ourselves, so this cannot hide a booking payment.
- `event.account` that does not match the Account gets `200` and the `account_mismatch` alert. That is better than a `500`, which Stripe would retry for 3 days without ever succeeding.

**New Low items:**
- **S10:** the 03 §3 env table and `.env.example` still describe `STRIPE_DB_SECRET` as used by the webhook only. `bookings-create` now holds it too, to sign `attach_payment`. Owners: Lloyd (03), Nell (`.env.example`).
- **S11:** ADR §8.7 lists the `attach_payment` and `stripe-writes` tests, but 05 does not include them yet. Owner: Tessa.

**Pending (Ada, in progress when I reviewed):** the committed webhook example (`knowledge/payments-engineer/examples/02-webhook.mjs`) does not match the final ADR yet. Ada's uncommitted changes, seen on 2026-12-08, fix all three points below; they count once they are committed and `knowledge/run-all.sh` passes. The three points:
- it answers an `event.account` mismatch with `500 bad_shape` instead of `200` plus `account_mismatch`;
- it has a stale "Not in ADR 0002 yet" comment;
- its mode check does not yet refuse a live key outside the Production context.
Using `500 bad_shape` for a retrieved object with the wrong shape (for example a dispute whose PaymentIntent was not expanded) is fine: that is our bug, and Stripe's retries give time to fix it.

**Verdict after round 3: SIGN-OFF stands. Conditions S9 and S2 are met.** S3 and S2 each keep one fact for Nell or the lead to confirm. S6, S10, S11 and the example alignment go into phase 5. I still review the SQL, the routes, the write helper and the tests before payments go live.

This blocks **payments go-live**, not the sign-in work.

---

## 15. Findings

| # | Severity | Issue | Fix | Owner |
|---|---|---|---|---|
| F1 | **High** | Wildcard or deploy-preview redirect URLs on the production project allow account takeover through reset and sign-in codes (section 4) | Exact URLs only; previews use a second Supabase project | Rowan (config), lead (dashboard) |
| F2 | **High** | Tokens in `localStorage` + refresh tokens that never expire on Free: any XSS is a lasting account takeover | Strict CSP with `connect-src` pinned to the project host; no `innerHTML`; `src/auth/**` denied to the console | Nell (headers), Piper (front end) |
| F3 | **High** | Built-in email reaches only team members (2/hour), so confirmation and reset fail for real users; turning confirmation off would enable pre-hijack | **Decided (D10.2):** custom SMTP before launch on **both** projects, SPF/DKIM/DMARC, link tracking off, `rate_limit_email_sent` set explicitly (section 6); Confirm Email stays on | Lead (provider account, dashboard), Vera (settings list) |
| F4 | **High** | Warm function instances are shared across users; a module-level client or role cache would leak identity or keep a revoked role | New client per request; no module caches; a unit test calls the guard twice with two users | Linus |
| F5 | **High** | No way for the Stripe webhook to write status under D6 | **Decided (D9):** [ADR 0002](adr/0002-stripe-webhook-verification.md), design signed off in 14.1 with conditions S9 and S2. Stays High until built and re-reviewed | Penny, Rowan, Linus |
| F6 | Medium | No leaked-password check on Free; 150 password tries per 5 min per IP | 12 characters (decided, D10.5) + mixed case + digits; Turnstile on sign-in; Google sign-in prominent; turn on the check at Pro (O5) | Vera, Piper |
| F7 | Medium | Role escalation through a future grant or RPC mistake | Column grants + guard trigger + `private.role_changes` + catch-all pgTAP test | Rowan, Tessa |
| F8 | Medium | `getClaims()` accepts signed-out or banned users for up to 1 hour | `getUser()` on all admin routes; role read fresh everywhere | Linus |
| F9 | Medium | Reset code in the URL can leak through history, logs or `Referer` | `replaceState`; `no-referrer` on `/auth/*`; no URL or body logging | Piper, Linus |
| F10 | Medium | The two Netlify rules are earmarked for `/api/console/login`, which is now one route among many | Rule 1 agent-chat (10/60 s), rule 2 console router `/api/console/:action` (30/60 s) | Nell, Linus |
| F11 | Medium | Path policy drift: `docs/04-agent-console.md` and the `llm-safety` skill still allowed `supabase/migrations/**` and denied only some function files; approvals were listed as 20/day | Canonical list (12) and 5/day. **Fixed** (re-checked 2026-12-08 after commit `0cde75d`): 04 §3.6, `llm-safety`, `secrets-sessions-rate-limits` and `netlify-functions` all match; approvals are 5/day and no rule sits on `/api/console/login` alone | Linus (doc 04), agent-builder (skills) |
| F12 | Medium | The `secrets-sessions-rate-limits` skill set the console cookie `Path=/api` and `Max-Age=28800` with no idle limit; `__Host-` requires `Path=/` | **Fixed** (re-checked 2026-12-08 after `0cde75d`): `__Host-cc_console`, `Path=/`, payload `{ sid, sub, session_id, aal, iat, last, exp }`, 30 min idle and 8 h absolute checked on the server, bound to `sub` and `session_id`; my example `01-console-session.mjs` matches and its tests pass | agent-builder |
| F13 | Medium | Scheduled jobs have no user token | Keep-alive via a no-data `security invoker` RPC; data jobs via a per-job HMAC RPC (11.3) | Nell, Rowan |
| F14 | Medium | The console password is "something you know", like the Supabase password; if both are the same, D8 adds nothing | Different, ≥ 20-character password; bind the cookie to `sub` and `session_id`. **TOTP is now required (D10.3)**, which gives a true second factor | Lead, Linus |
| F15 | Low | Supabase sign-out defaults to all devices, which surprises users | Always pass `scope` (10) | Piper, Wren |
| F16 | Low | Sign-up and reset messages could reveal who has an account | One neutral message in EN/ES | Wren |
| F17 | Low | `style-src 'unsafe-inline'` | Move inline styles to files, then drop it | Sable, Piper |
| N1 | **High** until applied; **Low** after | `POST /auth/v1/verify` accepts any emailed code (sign-up, recovery, magic link, PKCE-flow tokens) with no CAPTCHA and no attempt counter, whatever the template shows (section 6) | **Decided (D10.1)** on both projects: OTP length 10, expiry 900 s, `rate_limit_verify` 10 (burst 30, fixed). Read back with `GET`; count the digits in a real preview email | Lead (settings), Vera (list and tests) |
| F18 | Medium | Supabase lets an `aal1` session enroll the **first** TOTP factor. Someone who has an admin's password could plant their own authenticator before the real owner | Enroll and verify TOTP **before** the role is granted; the grant SQL refuses without a verified factor; the guard requires `aal2`, a verified factor and `totp` in `amr`; lock enrollment ("Verify Enabled") afterwards (16, item 4a) | Lead, Vera (guard), Rowan (SQL check) |
| F19 | Medium | A lost-authenticator reset leaves the account with no factor for a while; anyone with the password could enroll one in that window. **Runbooks aligned 2026-12-10** (specs, 03, 04, 05, 07, the `auth-roles-rls` and `agent-console-ops` skills, `mfa-totp.md`): all now demote first. Still a console go-live gate until the preview-project test (05 §3.15) has run | One runbook everywhere, as in 16 item 4b: **demote first**, then remove the factors, delete the sessions, open enrollment, enroll two authenticators, check, re-grant with the factor-checked SQL, lock enrollment again. Blocks console go-live | Lead; Vera (spec and runbook), Linus (04), Lloyd (03), agent-builder (skill and knowledge) |
| F20 | Medium | The Supabase Management API token is an account-level credential. A classic token can read the project's API keys (`GET /v1/projects/{ref}/api-keys?reveal=true`), including the RLS-bypassing secret key D6 forbids | Dashboard first; if a token is needed, a scoped, short-lived token without key-reading permissions, on the lead's machine only, revoked after use; add the `sbp_` shape to the CI secret scan (16, item 4c) | Lead; Tessa and Nell (CI scan); agent-builder (skills) |
| F21 | Low | A 1,000,000-token daily budget lets one bad day (stolen admin session, injected agent loop) spend $4 to $20 and drain the $50 month in 3 to 13 days | Daily limit of 150 cents of estimated spend, 1,000,000 tokens as a backstop (section 12; lead decides O4) | Lead, Linus |
| S2–S11 | Low (all Medium ones addressed) | ADR 0002 review findings. S1, S7 closed; S2, S3, S4, S5, S8, S9 addressed; S6 partly; S10, S11 new | See 14.1 | See 14.1 |

**Release gate:** F1 to F4 and N1 block the launch of sign-in. F18 and F19 block console go-live. F5 blocks payments go-live (the ADR 0002 design conditions S9 and S2 are met, 14.1 round 3; the build and its tests still need my review). Medium items must be done or have a dated owner before launch.

---

## 16. Decisions

**1. `src/auth/**` joins the console deny list: yes.**
- Sign-in code handles passwords, tokens and redirect URLs. A small, plausible-looking change there could do serious harm: a different `redirectTo`, `flowType: 'implicit'`, or a password sent somewhere new.
- Auth code changes rarely, so routing it through normal Git plus my review costs little.
- To make the rule mean something, the Supabase client factory (where `flowType` and storage are set) **must live in `src/auth/`**.
- Limits: any code under `src/**` runs on the same origin and can still read `localStorage`. So the real defences stay the pinned CSP and the human reading the diff. The console diff view should flag new `localStorage`, `fetch(`, `sb-` key access and new external URLs outside `src/auth/` (Linus).

**2. D8: keep it, with three conditions. The addition is now decided: TOTP (D10.3).**
- Keep it because the Free plan cannot time-limit Supabase sessions; the console cookie is what gives the admin a **30-minute idle and 8-hour absolute** limit. It also stops a stolen Supabase token, by itself, from reaching Approve.
- Condition 1: the console password is different from every other password the lead uses (≥ 20 random characters).
- Condition 2: the cookie carries the user id (`sub`) and the Supabase `session_id`, and both must match the verified token on every request (04 §3.2), so neither the cookie alone nor the session alone is enough.
- Condition 3: the console login route itself needs a valid `super_admin` session at `aal2`, so the password form is never exposed to the open internet.
- **TOTP is required for every `super_admin` (D10.3).** The guard refuses anything below `aal2` with `403 mfa_required` (03 §5.2). TOTP is free on every Supabase plan. It is a true second factor (something you have), which the console password is not. Supabase does **not** enforce it for us: it only reports `aal`, so the guard is the control. My recommendations for the gaps are in item 4.

**3. Stripe webhook under D6: ADR 0002 (D9).** The signature is checked in the Netlify Function (two routes, two secrets); the database write goes through the HMAC-checked `apply_stripe_event`. I sign off the final design (14.1); its conditions S9 and S2 are met (round 3). Option D (a secret key just for the webhook) and a Supabase Edge Function stay rejected.

**4. TOTP for `super_admin` (D10.3): my recommendations.**

**(a) The first-factor gap.** Supabase lets an `aal1` session enroll the **first** factor (a second factor needs `aal2`). So anyone who knows an admin's password could enroll their own authenticator before the real owner does. I recommend the proposed default, done in this order:
1. The new admin signs up as a normal `user` and confirms their email.
2. With the lead on a call, they enroll TOTP and verify one code. They must see the **enroll** screen. If the app shows a code challenge instead, a factor already exists: stop, and treat it as an incident.
3. Right away they enroll a **second** authenticator as a backup, on another device (this needs `aal2`, which they now have).
4. The lead checks in the SQL editor that the user has exactly the expected verified factors, created minutes ago:
   `select id, friendly_name, factor_type, status, created_at from auth.mfa_factors where user_id = '<uuid>';`
5. Only then the lead grants the role, with a statement that changes nothing if no verified factor exists:
   ```sql
   update public.profiles set role = 'super_admin'
   where id = '<uuid>'
     and exists (select 1 from auth.mfa_factors f
                 where f.user_id = '<uuid>' and f.factor_type = 'totp' and f.status = 'verified');
   ```
   "UPDATE 0" means no verified factor: do not grant.
6. The guard requires **all three** on every `super_admin` request: the token's `aal` is `aal2`; the `getUser()` response lists at least one verified TOTP factor; and, as defence in depth, the token's `amr` list contains `totp`. Any miss is `403 mfa_required`.
7. **Lock enrollment afterwards: yes**, on the production project. Set TOTP to **"Verify Enabled"** (Management API `mfa_totp_enroll_enabled = false`, `mfa_totp_verify_enabled = true`). Then nobody can enroll a new factor, so the gap stays closed against later password theft too. Open enrollment only while a new admin enrolls, then lock it again.
   - **Never** set TOTP to "Disabled" or `mfa_totp_verify_enabled = false`: that blocks the code check for every admin.
   - Side effect: an admin cannot add a replacement authenticator alone. That is intended; the lead does it (b).
   - Also set `mfa_max_enrolled_factors = 2` (Vera's suggestion): one phone plus one backup.
   - The preview project has no console (its console secrets are not set), so the lock is needed on production only.
- Not verified: the `auth.mfa_factors` column names (`factor_type`, `status`) come from the Auth server schema, not from our project. Vera or Rowan runs both statements on the preview project first.

**(b) Lost authenticator: the break-glass path.**
- **Prevent it:** every admin has two verified authenticators from day one (a, step 3), on different devices. Losing one is then not an emergency: sign in with the other (`aal2`), remove the lost one, and the lead opens enrollment briefly to add a new backup. (Whether a user can unenroll while enrollment is locked is not verified; if not, use the steps below.)
- **Both lost.** The lead runs this in the dashboard SQL editor, in this order:
  1. Confirm who is asking, out of band (voice or in person). Never on the strength of an email alone.
  2. **Demote first:** `update public.profiles set role = 'user' where id = '<uuid>';`. This closes the window: while the account has no factor, anyone with the password could enroll one, but without the role it reaches nothing. `private.role_changes` records it.
  3. Remove the factors: use the dashboard (Authentication → Users) if it offers it; otherwise `delete from auth.mfa_factors where user_id = '<uuid>';`.
  4. Sign the user out everywhere: `delete from auth.sessions where user_id = '<uuid>';`. No `aal2` token and no console cookie (it is bound to the `session_id`) then outlives the reset.
  5. Re-enroll and re-grant exactly as in (a), steps 2 to 7: open enrollment, enroll two authenticators, check, grant, lock enrollment again.
  6. Write it down in the weekly review. The console audit log cannot see SQL changes; `private.role_changes` shows the demote and the re-grant.
- **The real root of trust is the lead's own accounts.** Whoever controls the lead's Supabase dashboard login can do all of the above. So the lead's Supabase, GitHub, Netlify, Stripe and Anthropic accounts each need their own MFA (Supabase production checklist).
- Not verified: the dashboard's factor-removal button, and that deleting a factor row also cleans up its challenges. Test the whole path on the preview project before launch (Vera, Rowan). Do not rely on the undocumented recovery-code routes in the Auth source.

**(c) The Management API token (for the lead).**
- **Use the dashboard first.** Every D10.1 setting, the password rules, MFA and SMTP are dashboard fields (verified 2026-12-08). A token is only a fallback, or a quick way to read the config back.
- **Why it matters.** It is an **account-level** credential, stronger than anything we keep in Netlify. A classic token has the whole account's rights. For example, it can read the project's API keys with `GET /v1/projects/{ref}/api-keys?reveal=true`, including the RLS-bypassing secret key that D6 keeps out of our system. A leaked classic token would undo D6.
- **Rules:**
  - A **scoped (fine-grained) token**, never a classic one. Only the two projects. Only `auth_config_read` and `auth_config_write`, plus `project_admin_write` only if the PATCH refuses without it. **No `api_gateway_keys_*` permission.** The shortest expiry offered, at most one day.
  - Created and used **only on the lead's own machine**. Never in the repo, an `.env*` file, `netlify.toml`, Netlify env vars, CI, the Agent Console, a function, a chat, an issue or an agent session.
  - Enter it without shell history (`read -rs SUPABASE_ACCESS_TOKEN && export SUPABASE_ACCESS_TOKEN`), and `unset` it after. Put `smtp_pass` in a `chmod 600` file sent with `curl -d @file`, then delete the file.
  - Filter `GET` output with `jq` to the keys being checked. The full response holds secrets (`smtp_pass`, the Google client secret, the CAPTCHA secret). Never paste it anywhere.
  - **Revoke it** on the account tokens page right after use, even though it would expire. Note the date in the weekly review.
  - If it may have leaked: revoke it, read the auth config back and compare, and rotate anything it could read.
- **CI:** add the Supabase token shape `sbp_` to the secret-scan value shapes (F20).

---

## 17. Review of the 2026-12-08 change set (`9dd5343..HEAD`)

Scope: decisions D9 and D10, docs 03, 04, 05 and 07, ADR 0001 and 0002, the auth specs, `.env.example`, `.claude/skills` and `knowledge/**`. Everything is design and examples; no app code exists yet.

**What I checked:**
- A secret-value scan of every added line in the range (`sb_secret_`, `sk-ant-`, `github_pat_`, `ghp_`, Stripe `sk_`, `rk_` and `whsec_`, `sbp_`, PEM keys, JWT-like strings): **no matches**. Every mention of `SUPABASE_SECRET_KEY` or `service_role` is a prohibition (D6 holds).
- `knowledge/run-all.sh`: **all runnable examples pass**.
- The guard example (`knowledge/supabase-auth-engineer/examples/02-function-guard.mjs`):
  - It answers `401` when the token has no `session_id` or a malformed one, so the console cookie can always be bound to a session. It fails closed. Good.
  - It checks the role **before** MFA, then requires all three: `aal` exactly `"aal2"`, `totp` in `amr`, and a verified `totp` factor on the `getUser()` answer. It checks them on every request with no cache. Unenrolled, aal1, no claim and a phone-only factor are all tested. Good.
  - It reads the claims without verifying the signature, but only after `getUser()` has had the Auth server verify the token. That is acceptable for this admin path only.
- Skills: F11 and F12 fixed; the TOTP, N1 and SMTP settings match section 6 and section 16.

**Findings in the change set:**

| # | Severity | Issue | Owner |
|---|---|---|---|
| F19 | Medium | The break-glass runbooks do not demote first (see 15) | Vera, Linus, Lloyd, agent-builder; the lead |
| S6, S10, S11 | Low | Missing secret-path tests; `STRIPE_DB_SECRET` described as webhook-only; §8.7 tests not in 05 (14.1) | Tessa, Rowan, Lloyd, Nell |
| R1 | Low | O4 in `docs/decisions.md` does not mention my recommendation (150 cents a day of estimated spend, 1,000,000 tokens as a backstop, section 12) | Orchestrator |
| R2 | Low | The `secrets-sessions-rate-limits` and `netlify-functions` gate order says "`aal2` plus a verified TOTP factor" but not "`totp` in `amr`", which the guard example and 04 require | agent-builder |
| R3 | Low (pending) | The committed webhook example is not aligned with the final ADR yet. Ada's uncommitted changes fix it; it counts once committed with `run-all.sh` passing (14.1, "Pending") | agent-builder (in progress) |

**Verdict: SIGN-OFF on this change set.** There is no Critical or High finding.
- F19 must be fixed before **console go-live** (it is already a gate in section 15). The Low items go into the build phases that own them.
- The webhook example alignment was in progress when I reviewed; I have not seen it yet.
- This signs off designs, docs, skills and examples. It does not sign off app code: each build phase still needs my review of its code and tests.

---

## 18. Review of the first app build (`566c0d6..db8ff0f`, 2026-12-10)

Scope: commits e894c1d, 64630e1 and b901d9a (the build brief), and db8ff0f, which landed on the branch during the review and goes out with the same push. This covers the build config, `src/auth/**`, the pages and HTML, the phase 1 migrations, and `tests/secret-scan.mjs`. The target is a deploy to cleanconnectsf.netlify.app with visitor access protection **on** and Supabase **not configured**. Functions, payments and the console are not in this wave.

**What I ran, on a clean export of the committed tree:**
- `npm run build`: passes. `dist/` holds only the 11 pages, hashed assets, icons, the manifest, `robots.txt` and `_headers`. It has no source maps and no inline scripts or `style=` attributes.
- `node tests/secret-scan.mjs dist .`: clean. `npm audit --omit=dev`: 0 vulnerabilities.
- Vitest: 268 tests pass. `tsc --noEmit` is clean.
- `supabase/tests/run-local.sh`: 6 files, 222 tests, all pass.
- CSP generator: an empty `SUPABASE_URL` gives `connect-src 'self'`. A good project URL gives exactly that host, plus its `wss:` form. The build fails (exit 1) on all of these: `*.supabase.co`, `http:`, a path, a bare `supabase.co`, a trailing dot, and a quote-injection attempt.
- Probe: a temporary page that reads `import.meta.env`, built with `VITE_PROBE_SECRET` set, **inlined the value** (see B1). The same build with a sentinel `envPrefix` and `envDir: false` did not.

**What holds:**
- **Build:** exactly four `define` values, nothing else from `process.env`.
- **CSP:** names one Supabase host or none. `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`.
- **Ignore rule:** uses the exclusion form, as in 03 §3.
- **Supabase client and PKCE:** there is one `createClient` (PKCE, `detectSessionInUrl: false`).
- **Callback and reset:**
  - Both pages strip the query and fragment before any network call.
  - `/auth/callback` refuses a recovery code and drops its session. `/auth/reset` accepts only a recovery code. `redirectType` comes from the same-browser verifier.
  - A second exchange of the same code is deduplicated.
- **`next` guard:** `next` is validated on save **and** on read, and the callback ignores `?next=`. It rejects `//`, `/\`, control characters and tabs, and anything that does not resolve to the same origin.
- **Login errors and MFA routing:**
  - Login errors are generic, with no account hints.
  - The MFA flags come from `profiles.role` read under RLS, never from metadata.
  - Enrollment never removes a verified factor.
  - The secret is never logged and is cleared after verification.
- **Pages:**
  - No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or `new Function` anywhere in `src/` or the HTML.
  - All copy goes through `textContent`.
  - The QR is an `<img>` with an SVG data URL, so script in it cannot run.
  - The authenticator link is set only after an `otpauth://` prefix check, so a `javascript:` value can never become an `href`.
- **Database:**
  - RLS and `revoke all` on every table, then only the listed grants.
  - The four definer RPCs follow 13:
    - `search_path = ''` and schema-qualified names;
    - `auth.uid()` is checked first;
    - for `accept_job` and `start_job`: the role and the assigned pro;
    - row locks and status transitions;
    - one `not_found` answer for "missing" and "not yours";
    - execute only for `authenticated`.
  - `quote_price` is security invoker and filters on `active` itself, so it stays correct inside `create_booking`. `keepalive` is executable by `anon` only and reads no table.
  - The signup trigger ignores any role in metadata. The role guard blocks a role change carried by any API request, as a second layer behind the missing column grant.
  - The catch-all tests pin the exceptions (`anon` executes only `keepalive` and `quote_price`; exactly four definer functions).
- **Secret scan:** value shapes have no allow-list. The D6 name allow-list matches the skill (`.env.example` on comment lines only), and the scan is tested both ways.

**Findings:**

| # | Severity | Issue | Location | Fix | Owner |
|---|---|---|---|---|---|
| B1 | Medium | Vite still exposes every `VITE_*` variable from the build environment through `import.meta.env`, in our code and in any dependency. Proven with a probe. Nothing reads it today, but one wrongly named Netlify variable would ship to every browser. | `vite.config.ts` | Set `envPrefix: '__CC_NO_CLIENT_ENV__'` (Vite refuses `''`) and `envDir: false`. Add a test: build with a planted `VITE_PROBE=x` and assert `x` is not in `dist/`, and fail on any `import.meta.env` in `src/`. **Answer to Nell: yes.** | Nell, test by Tessa |
| B2 | Medium | Nothing runs the secret scan automatically. There is no CI workflow, and the Netlify build does not call it. | `package.json` `build` | Make the build `vite build && node scripts/build-headers.mjs && node tests/secret-scan.mjs dist`, so a value shape in the bundle fails the deploy. Add the repo-wide scan to CI when the lead adds a workflow through Git (the console PAT has no Workflows scope). | Nell, Tessa |
| B3 | Medium | The dev dependency `vitest` 3.x has advisories that npm rates critical (`tinypool` prototype pollution leading to RCE; `@vitest/mocker` path traversal and mock injection). They are not shipped and not reachable as we use Vitest, so the risk to us is Medium. | `package.json` devDependencies | Upgrade to a fixed Vitest (≥ 4.1.12, or 5.x), re-run the 268 tests, and keep `npm audit` clean. | Nell, Tessa |
| B4 | Low | Two rules set `Referrer-Policy` for `/auth/*` (`/*` and `/auth/*`). Netlify does not document how overlapping rules combine. The impact is small: the code is stripped before any cross-origin request, and the fallback policy sends only the origin. | `netlify.toml` | Set `Referrer-Policy = "no-referrer"` once, in `/*` only (nothing we load needs a Referer), or in disjoint rules. Add `<meta name="referrer" content="no-referrer">` to the `auth/**` pages. Check the response headers on the deploy. | Nell, Piper |
| B5 | Low | Page discovery is a skip-list, so any `index.html` in a folder it does not skip ships. That includes local `coverage/`, `playwright-report/` and `test-results/` on a local build. | `vite.config.ts` | Add those folders to the skip set, or switch to an allow-list of page roots (`/`, `auth/`, `account/`, later `console/`). Add a test that lists the expected `dist/` pages. | Nell |
| B6 | Low | Sign-out does not clear `cc.pendingEmail` (sessionStorage) or `cc.pendingReset` (localStorage, installed app, 24 h), so the last address stays prefilled on a shared device. | `src/auth/flows.ts`, `src/pages/_ui.ts` | Clear both on `SIGNED_OUT` and in `logOut`. | Vera, Piper |
| B7 | Low | The secret scan lacks some shapes: GitHub `gho_`, `ghu_`, `ghs_`, `ghr_` and Stripe `rk_test_`. | `tests/secret-scan.mjs` | Add them, with tests both ways. | Tessa |
| B8 | Low | `accept_job` and `start_job` do not check `pros.active` or `background_check_status = 'passed'`. They cannot be reached today: there is no path that assigns a pro. | `20261210100200_booking_rpcs.sql` | Add the checks in the migration that adds pro assignment, with pgTAP tests. | Rowan |
| B9 | Low | `properties.beds` and `baths` are owner-editable and drive the price, so an owner can under-report a home's size. | `create_booking` / `quote_price` | Business control: the pro reports a size mismatch, and Penny designs the adjustment or dispute flow before launch. | Marco, Penny |
| B10 | Info | `signUp` sends `display_name` in metadata, but the trigger reads `full_name` or `name`, so a name typed at sign-up is dropped. This is functional, not a security issue: the field is length-capped either way. | `flows.ts`, `20261210100000_profiles_roles.sql` | Agree on one key in a new migration. | Vera, Rowan |
| B11 | Info | HSTS `includeSubDomains; preload` is fine on `netlify.app`. On a custom apex domain, preload is close to permanent. | `netlify.toml` | Re-review before a custom domain is attached. | Nell |

**Vera's two questions:**
1. **The email cooldown counts as success on sign-up and forgot: accepted.**
   - The per-user cooldown fires only for an address that has an account, so a different message would reveal that the account exists.
   - This is consistency in our UI, not the enumeration control: anyone can call the Auth API directly and see the 429.
   - The cost: I believe the project-wide send limit answers with the same `over_email_send_rate_limit` code (Vera to confirm against the Auth source on the preview project). When that limit is hit, people see "check your email" and nothing arrives.
   - Conditions:
     - Custom SMTP (D10.2) before real sign-ups: the built-in mailer allows 2 emails an hour.
     - The "send again" action and support@cleanconnect.com stay on both screens.
     - The IP limit (`over_request_rate_limit`) stays a visible error, as it is now.
2. **`getMfaRequirement` failing toward "no flags": accepted.**
   - It only decides which screen comes next. The authorization is the server guard (aal2, `totp` in `amr`, a verified factor) on every super_admin request.
   - Failing closed would send ordinary users to the MFA screens on a network blip.
   - Condition: no client page may treat "no flags" as permission. The console page must call the server and handle `403 mfa_required` with the retry-once flow. I re-review this when the console lands.
   - `/auth/mfa/enroll` stays open to every signed-in user, because enroll-before-grant needs it (16, item 4).

**Verdict: SIGN-OFF** for pushing `566c0d6..db8ff0f` to `main` and deploying to cleanconnectsf.netlify.app with visitor access protection on. There is no Critical or High finding.
- **Fix in the next commit,** before the lead sets `SUPABASE_URL` or any other build variable on Netlify: **B1** and **B2**. **B3** goes in the same commit or the next one.
- **Before Supabase is configured on this site:**
  - the URL and publishable key are set per context (production project in Production; the preview project in deploy-preview, branch-deploy and dev);
  - the production redirect allow-list is exact (4);
  - the D10.1 email-code settings are made and read back (6);
  - TOTP stays Enabled;
  - the migrations run first on the preview project: confirm that a real sign-up fires `private.handle_new_user`, and that Security Advisor is clean.
- **Before visitor protection comes off (public launch):**
  - Turnstile on sign-up, sign-in, resend and recover (8), which needs its site key approved for the build allow-list;
  - custom SMTP;
  - Maria's Spanish review;
  - CI running the secret scan and the test suites;
  - real prices replacing the `is_test_value` rows.

---

## Sources

Supabase (canonical page, then the raw source actually fetched on 2026-12-08):
- Password security: https://supabase.com/docs/guides/auth/password-security (raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/password-security.mdx)
- Rate limits: https://supabase.com/docs/guides/auth/rate-limits (raw: .../guides/auth/rate-limits.mdx, .../content/_partials/auth_rate_limits.mdx, values from https://raw.githubusercontent.com/supabase/supabase/master/packages/shared-data/config.ts)
- Redirect URLs: https://supabase.com/docs/guides/auth/redirect-urls (raw: .../guides/auth/redirect-urls.mdx)
- Identity linking: https://supabase.com/docs/guides/auth/auth-identity-linking and https://supabase.com/docs/guides/auth/identities (raw: .../guides/auth/auth-identity-linking.mdx, .../guides/auth/identities.mdx)
- CAPTCHA: https://supabase.com/docs/guides/auth/auth-captcha (raw: .../guides/auth/auth-captcha.mdx)
- Sessions and refresh tokens: https://supabase.com/docs/guides/auth/sessions (raw: .../guides/auth/sessions.mdx)
- PKCE flow: https://supabase.com/docs/guides/auth/sessions/pkce-flow (raw: .../guides/auth/sessions/pkce-flow.mdx)
- Sign out and scopes: https://supabase.com/docs/guides/auth/signout (raw: .../guides/auth/signout.mdx)
- General configuration (Confirm Email, manual linking): https://supabase.com/docs/guides/auth/general-configuration (raw: .../guides/auth/general-configuration.mdx)
- Custom SMTP: https://supabase.com/docs/guides/auth/auth-smtp (raw: .../guides/auth/auth-smtp.mdx)
- MFA and TOTP: https://supabase.com/docs/guides/auth/auth-mfa and https://supabase.com/docs/guides/auth/auth-mfa/totp (raw: .../guides/auth/auth-mfa.mdx, .../guides/auth/auth-mfa/totp.mdx)
- JWTs and signing keys (getClaims): https://supabase.com/docs/guides/auth/jwts and https://supabase.com/docs/guides/auth/signing-keys (raw: .../guides/auth/jwts.mdx, .../guides/auth/signing-keys.mdx)
- Database functions (security definer): https://supabase.com/docs/guides/database/functions (raw: .../guides/database/functions.mdx)
- Vault: https://supabase.com/docs/guides/database/vault (raw: .../guides/database/vault.mdx)
- Supabase Auth source, routes and session check: https://github.com/supabase/auth (raw: https://raw.githubusercontent.com/supabase/auth/master/internal/api/api.go and .../internal/api/auth.go)

Added for D9 and D10 (verified 2026-12-08; Vera's verification notes, plus my own check of the API-keys endpoint):
- Management API, update and read auth config (field names, ranges, token permissions `auth_config_read`, `auth_config_write`, `project_admin_write`): https://supabase.com/docs/reference/api/v1-update-auth-service-config and https://supabase.com/docs/reference/api/v1-get-auth-service-config
- Management API, project API keys (`reveal`, permission `api_gateway_keys_secret_read`; read by me on 2026-12-08): https://supabase.com/docs/reference/api/v1-get-project-api-keys
- Changing rate limits ("bursts up to 30 requests"; a PATCH with `rate_limit_verify`): https://supabase.com/docs/guides/auth/rate-limits and https://supabase.com/docs/guides/auth/rate-limits/change
- Verify limiter burst and OTP defaults in the Auth source: https://raw.githubusercontent.com/supabase/auth/master/internal/api/apilimiter/apilimiter.go and https://raw.githubusercontent.com/supabase/auth/master/internal/conf/configuration.go
- Dashboard forms (OTP length and expiry, rate limits, TOTP "Verify Enabled", SMTP): https://raw.githubusercontent.com/supabase/supabase/master/apps/studio/components/interfaces/Auth/AuthProvidersFormValidation.tsx , .../Auth/RateLimits/RateLimits.tsx , .../Auth/MfaAuthSettingsForm/TotpMfaForm.tsx , .../Auth/SmtpForm/SmtpForm.tsx
- Email OTP expiry also sets link lifetime: https://supabase.com/docs/guides/auth/auth-email-passwordless
- Custom SMTP (API path keeps 2 per hour until `rate_limit_email_sent` is set): https://supabase.com/docs/guides/auth/auth-smtp
- MFA, `aal` and `amr`, first-factor enrollment at `aal1`: https://supabase.com/docs/guides/auth/auth-mfa , https://supabase.com/docs/guides/auth/jwt-fields , https://raw.githubusercontent.com/supabase/auth/master/internal/api/mfa.go
- Production checklist (MFA on the Supabase account, OTP expiry ≤ 1 hour): https://supabase.com/docs/guides/security/production-checklist
- Stripe webhooks (signature, 300 s tolerance, retries, ordering): https://docs.stripe.com/webhooks ; ADR 0002 and its sources

Others:
- Cloudflare Turnstile CSP: https://developers.cloudflare.com/turnstile/reference/content-security-policy/ (raw: https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/docs/turnstile/reference/content-security-policy.mdx)
- Netlify rate limiting (2 code-based rules on Free): https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/ (via `knowledge/netlify-engineer/docs/functions-types-and-limits.md`)
- OWASP Session Management, CSRF and Password Storage cheat sheets: see `knowledge/security-expert/docs/owasp-sessions-csrf-passwords.md`

Gaps (not verified from this environment): hCaptcha's CSP host list (docs.hcaptcha.com returned 403); whether a deployed Netlify scheduled function can be called by URL; whether Netlify builds deploy previews for pull requests from forks with this site's settings; whether Supabase's hosted gateway adds limits on `/verify`; the `auth.mfa_factors` column names and the dashboard's factor-removal button on our projects (section 16, item 4); whether a user can unenroll a factor while enrollment is locked.
