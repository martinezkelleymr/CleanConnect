# 06 Security: sign-in, roles and the function guard

Owner: `security-expert` (Argus). Date: 2026-12-08. Scope: decisions **D6** (no Supabase secret key), **D7** (Supabase Auth) and **D8** (console password gate as a second factor), plus earlier console findings.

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
| Spoofing | Forged Stripe webhook or job trigger | Stripe signature checked in the database function (14); HMAC on internal triggers |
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

**Rule** (Auth → Providers → Email):
- **Minimum length: 12** characters. (Supabase says anything under 8 is not recommended; 12 lifts the minimum search space well above the 2^48 that Supabase lists for 8 mixed characters.)
- **Required characters: lowercase, uppercase letters and digits.** Symbols are not required; length matters more and symbol rules push people toward predictable patterns.
- **Secure password change: on** (re-authentication if the session is older than 24 hours) and **require current password when changing: on**.
- The sign-up page shows the rules up front in EN and ES and allows password managers (`autocomplete="new-password"`, paste allowed).
- Offer **Continue with Google** prominently. It moves many users off passwords entirely.
- Optional, later: a client-side check against the 10,000 most common passwords, loaded only on the sign-up and reset pages. It is a usability aid, not a control (the browser can be bypassed).
- Existing users with weaker passwords get a `WeakPasswordError` on sign-in after the rules tighten; the UI must explain it and link to reset (EN/ES).
- **Upgrade trigger:** turn on leaked-password protection when the project moves to Pro (already required before real payments, see README).

---

## 6. Email confirmation and the reset flow

**Email confirmation must be on.** With it off, Supabase treats every typed email as confirmed, which is exactly what enables the pre-account hijack in section 7.

**Custom SMTP is required before real users.** Supabase's built-in email sends **only to project team members** and at most **2 emails per hour**. Without custom SMTP, confirmation and reset are broken for real users, and the tempting "fix" (turning confirmation off) is a security hole. Set SPF, DKIM and DMARC on the sending domain. Start with an email limit of **30 per hour** and raise it on evidence.

**The server still accepts the emailed code (finding N1, High).** Reset stays a **link** in the UI and in the template, and no template shows `{{ .Token }}` except sign-up. But leaving the code out of the email does **not** switch the code off. Supabase Auth stores a one-time token for every auth email it sends, and `POST /auth/v1/verify` with `{type, email, token}` checks that token and returns a session, whatever the template shows. The control is therefore the code's **length, its lifetime and the `/verify` limit**, not its absence from the email.

What the Auth server source says (supabase/auth, `master`, read 2026-12-08 from `https://raw.githubusercontent.com/supabase/auth/master/...`; the commit id was not recorded because the GitHub API was not reachable here):
- `internal/api/verify.go` 229-285 (`verifyPost`): finds the user by email, checks the token, runs `recoverVerify` for `recovery` and `magiclink` (or `signupVerify` for `signup`), then `issueRefreshToken`. No CAPTCHA and no password are involved.
- `verify.go` 746-760: type `recovery` is checked against the stored recovery token and `signup` against the confirmation token; type `email` accepts a code from **either** column. `verify.go` 796-801 (`isOtpValid`): the stored value may carry the `pkce_` prefix and still matches, so **PKCE-flow tokens are accepted too**. There is no failed-attempt counter: a wrong guess does not burn the code.
- `internal/api/api.go` 273: `/verify` has only `limitHandler(limiterOpts.Verify)`. Unlike `/signup`, `/recover`, `/resend`, `/magiclink`, `/otp` and `/token` it has **no `verifyCaptcha`**. Turnstile does not protect it.
- `internal/conf/configuration.go` 1238-1248: there is **one** email OTP length for every email code (sign-up, recovery, magic link, email change). Allowed 6 to 10, default 6. Expiry default 86400 s (1 day).
- `internal/api/apilimiter/apilimiter.go` 202-205: the verify limiter is `RateLimitVerify / (60*5)` per second with a fixed burst of 30, so the setting is "per 5 minutes per IP" and a fresh IP gets a 30-attempt burst on top.

The risk: with the defaults (6 digits, 1 day, 30 per 5 min) a few hundred proxy IPs have a real chance of guessing a victim's reset code and taking the account. The same applies to the sign-up code: an attacker who registers a victim's address with their own password and guesses the confirmation code confirms it, and automatic Google linking (section 7) then lets that password open the account that the victim reaches with Google.

**Launch requirements (dashboard or Management API; Vera lists them, the lead sets them):**

| Setting | Management API field | Value | Why |
|---|---|---|---|
| Email OTP length | `mailer_otp_length` | **10** | One setting for every email code; 10 digits is 10^10 guesses instead of 10^6 |
| Email OTP expiry | `mailer_otp_exp` | **900 s or less** | Bounds how long a code, a reset link and a confirmation can be guessed |
| `/verify` rate limit | `rate_limit_verify` | **10 per 5 min per IP or less** | The only control on `/verify`; CAPTCHA does not cover it |

The field names `mailer_otp_length` (6 to 10), `mailer_otp_exp` and `rate_limit_verify` are in the Management API schema (`apps/docs/spec/api_v1_openapi.json`, raw `master`, read 2026-12-08). **Not verified:** whether the dashboard shows the OTP length and the verify limit as form fields (if it does not, the lead sets them with `PATCH https://api.supabase.com/v1/projects/$REF/config/auth`; the access token stays with the lead, never in the repo), and whether the hosted gateway adds limits the open-source server does not have.

Worked numbers (source defaults for the burst, 300 proxy IPs, one 15-minute code life): each IP gets about 30 burst + 3 × 10 = 60 guesses, so 18,000 guesses in all. At 6 digits that is a **1.8%** chance per code; at 10 digits it is **0.00018%**. At the old defaults (1 day, 30 per 5 min) the same IPs make over 2 million guesses, more than the 1,000,000 six-digit codes. The numbers do not make the code safe on their own: keep the sign-up code to **sign-up confirmation only** (the UI never offers a code for reset), and tell the lead to watch for bursts of 403 `otp_expired` on `/verify` in the Auth logs.

Any UI that takes a code (the sign-up confirmation screen) must accept **6 to 10 digits** and never hard-code 6: the setting allows 6 to 10, and the tests cover 6, 8 and 10.

**Reset flow (rule):**
1. The user enters their email on `/auth/forgot` (with CAPTCHA). The page always says "If an account exists, we sent a link" (EN/ES), so it does not reveal who has an account.
2. `resetPasswordForEmail(email, { redirectTo: 'https://<prod>/auth/reset' })` with the client set to **`flowType: 'pkce'`**.
3. The link returns with `?code=...`. The page exchanges it for a session (`exchangeCodeForSession`) and then **immediately** removes it from the address bar with `history.replaceState`.
   - The code is **single use** and valid for **5 minutes** after it reaches the app (Supabase PKCE docs).
   - The emailed token (the link and the code behind it) lives for **Email OTP expiry**, set to **900 seconds or less** (the default is 1 day). This is the lifetime an attacker has to guess the code, so it is a launch requirement, not a nicety.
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
| Emails sent | Project | 2/hour with built-in email | Custom SMTP, start at **30/hour** |
| Sign-up, recover, resend, magic link, OTP, `PUT /user` | IP | 30 per 5 min, burst 30 | Keep |
| One user asking again for a confirmation, reset or OTP | User | 60 s wait | Keep |
| `/verify` (confirmation, reset and magic-link codes; **no CAPTCHA**) | IP | 30 per 5 min (source burst 30) | **Lower to 10 per 5 min or less** (`rate_limit_verify`), with OTP length **10** and OTP expiry **900 s or less**: launch requirements, see section 6 |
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
| `/api/stripe-webhook` | Stripe signature, checked in the database function (section 14) | Lead: accept option B |
| Scheduled: Supabase keep-alive | Calls `public.keepalive()`, a `security invoker` function that returns `1` and reads no table; `execute` granted to `anon` | None |
| Scheduled: reminders, nightly sync (later) | A narrow `security definer` RPC per job. It checks HMAC(`JOB_DB_SECRET`, timestamp), stored in Supabase Vault, and rejects timestamps older than 300 s. Build only when a job needs it | Lead: approve per job |
| Background functions | HMAC-signed internal trigger from the starter function (which ran the full guard) | None |

Nell must confirm whether a deployed scheduled function can also be called by URL. Until confirmed, assume it can, which is why each job RPC checks its own secret.

---

## 12. Agent Console controls (earlier findings, folded in)

- **D8, the second factor:** console routes need a `super_admin` Supabase session (`getUser()`) **and** the console password cookie. Details and my position are in section 16.
- **Console session:** `__Host-cc_console`, **30 minutes idle, 8 hours absolute**, checked on the server from the signed payload `{sid, sub, iat, last, exp}`. The cookie is re-signed with a new `last` on each request. Logout adds `sid` to a revoked list in Blobs.
- **Console password:** scrypt (`N=2^17, r=8, p=1`), compared in constant time. It must be **different** from the lead's Supabase or Google password: at least 20 random characters from a password manager.
- **Secrets in the Production context only:** `CONSOLE_PASSWORD_HASH`, `CONSOLE_SESSION_SECRET`, `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `JOB_SIGNING_SECRET`, `JOB_DB_SECRET`. Functions scope only. Deploy previews do not get them, so the console returns 503 on previews.
- **Kill switch, three layers** (fastest first):
  1. **Provider revoke** (seconds, no deploy): revoke the GitHub PAT; disable the Anthropic key.
  2. **Blobs flag** (seconds, no deploy): `console-flags` → `enabled = false`, set by the lead with the Netlify CLI. Every console function checks it first.
  3. **Env + redeploy** (minutes, costs 1 deploy): `CONSOLE_ENABLED=false`.
  - A fourth lever is always available: demote the role (section 3).
- **Spend caps:**
  - A monthly limit in the Anthropic Console (proposed **$50**; the lead sets it).
  - A daily token budget in Blobs (proposed **1,000,000 tokens**).
  - `max_tokens` per call: **4,000** for chat, **16,000** for proposals.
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
3. Privileges: `revoke all on function ... from public, anon, authenticated;` then `grant execute ... to authenticated` (or to `anon` only for the webhook and keep-alive cases in 11.3). Supabase grants execute to `anon` by default, so the revoke is not optional.
4. The first lines check identity and role: `if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;`, then read the role from `public.profiles`, then check that the caller **owns or is assigned to** the target row. An execute grant does not limit which rows come back.
5. Validate every argument: type, length, allowed values, cents ≥ 0. No dynamic SQL from arguments; if unavoidable, use `format('%I', ...)` / `%L`.
6. Return only the columns the caller needs. Never `returns setof public.<table>`.
7. Never set or change `profiles.role` (the guard trigger blocks it anyway).
8. Write an audit row for money, status and trust changes.
9. Error messages say what failed, never what data exists.
10. Owned by `postgres`, created by a migration (not by hand), and lives in `public` only if it must be callable through the API. Trigger-only functions go in `private` (like `private.handle_new_user()`), and `private` stays out of the exposed schemas.
11. **pgTAP:** anon denied (`42501`), stranger denied, wrong role denied, happy path. Plus one **catch-all test** that scans `pg_proc`: every `prosecdef` function in `public` has `search_path=''` in `proconfig` and no `execute` for `anon` unless it is on a short named exception list.
12. Supabase Security Advisor shows no warnings for the function.

---

## 14. The Stripe webhook under D6

Without a secret key, the webhook function cannot write `bookings.status` or payout rows by itself. The options:

| Option | How it works | Risk | Verdict |
|---|---|---|---|
| **A. Shared secret in Vault** | The function verifies Stripe's signature, then calls an RPC with a static secret; the RPC compares it to a Vault secret | The RPC is callable by `anon` through public REST. Anyone who learns the static secret can apply **any** event, forever, until rotated | Acceptable but weaker |
| **B. Stripe signature checked in the database** (recommended) | The function passes the **raw body** and the `Stripe-Signature` header to `public.apply_stripe_event(raw text, sig text)`. The RPC reads the webhook secret from Vault and recomputes HMAC-SHA256 with `pgcrypto`. It accepts any matching `v1` signature, rejects timestamps older than **300 s**, and stores the event id so each event runs **once**. Then it applies only the allowed state change for the matching `payment_intent` id | There is no static bearer secret: every call needs a fresh, Stripe-signed message. The webhook secret lives in 2 places (Netlify for early rejection, Vault for the real check); rotation must update both | **Recommended** |
| C. Defer | Payments are not live yet (README: Supabase Pro first). Leave the webhook unbuilt and let `payments-engineer` decide later | None now; the design gap stays open | Fallback |
| D. Exception to D6 | Give only the webhook function a secret key | Brings back the RLS-bypassing key that D6 removed | Rejected |

**Recommendation: B**, designed with Penny (business transitions) and Rowan (SQL, Vault, `pgcrypto`). Requirements:
- The RPC never trusts amounts from the payload. It only moves a status forward for the booking that already stores that `payment_intent` id.
- Signature comparison: compare HMACs of both values under a random per-call key, so timing does not leak; SQL has no constant-time compare.
- pgTAP tests: bad signature, old timestamp, replayed event id, unknown intent, and a disallowed status jump.
- Rowan must confirm `pgcrypto` is enabled in the `extensions` schema of our project.

This blocks **payments go-live**, not the sign-in work.

---

## 15. Findings

| # | Severity | Issue | Fix | Owner |
|---|---|---|---|---|
| F1 | **High** | Wildcard or deploy-preview redirect URLs on the production project allow account takeover through reset and sign-in codes (section 4) | Exact URLs only; previews use a second Supabase project | Rowan (config), lead (dashboard) |
| F2 | **High** | Tokens in `localStorage` + refresh tokens that never expire on Free: any XSS is a lasting account takeover | Strict CSP with `connect-src` pinned to the project host; no `innerHTML`; `src/auth/**` denied to the console | Nell (headers), Piper (front end) |
| F3 | **High** | Built-in email reaches only team members (2/hour), so confirmation and reset fail for real users; turning confirmation off would enable pre-hijack | Custom SMTP with SPF/DKIM/DMARC before launch; Confirm Email stays on | Rowan, lead (email provider account) |
| F4 | **High** | Warm function instances are shared across users; a module-level client or role cache would leak identity or keep a revoked role | New client per request; no module caches; a unit test calls the guard twice with two users | Linus |
| F5 | **High** | No way for the Stripe webhook to write status under D6 | Option B (section 14) | Penny, Rowan; lead decides |
| F6 | Medium | No leaked-password check on Free; 150 password tries per 5 min per IP | 12 characters + mixed case + digits; Turnstile on sign-in; Google sign-in prominent; turn on the check at Pro | Rowan, Piper |
| F7 | Medium | Role escalation through a future grant or RPC mistake | Column grants + guard trigger + `private.role_changes` + catch-all pgTAP test | Rowan, Tessa |
| F8 | Medium | `getClaims()` accepts signed-out or banned users for up to 1 hour | `getUser()` on all admin routes; role read fresh everywhere | Linus |
| F9 | Medium | Reset code in the URL can leak through history, logs or `Referer` | `replaceState`; `no-referrer` on `/auth/*`; no URL or body logging | Piper, Linus |
| F10 | Medium | The two Netlify rules are earmarked for `/api/console/login`, which is now one route among many | Rule 1 agent-chat (10/60 s), rule 2 console router `/api/console/:action` (30/60 s) | Nell, Linus |
| F11 | Medium | Path policy drift: `docs/04-agent-console.md` and the `llm-safety` skill still allow `supabase/migrations/**` and deny only some function files; approvals are listed as 20/day | Replace with the canonical list (12) and 5/day | Linus (doc 04), agent-builder (skills) |
| F12 | Medium | The `secrets-sessions-rate-limits` skill sets the console cookie `Path=/api` and `Max-Age=28800` with no idle limit; `__Host-` requires `Path=/` | `__Host-cc_console`, `Path=/`, 30 min idle / 8 h absolute in the signed payload | agent-builder |
| F13 | Medium | Scheduled jobs have no user token | Keep-alive via a no-data `security invoker` RPC; data jobs via a per-job HMAC RPC (11.3) | Nell, Rowan |
| F14 | Medium | The console password is "something you know", like the Supabase password; if both are the same, D8 adds nothing | Different, ≥ 20-character password; bind the cookie to `sub`; add TOTP (section 16) | Lead, Linus |
| F15 | Low | Supabase sign-out defaults to all devices, which surprises users | Always pass `scope` (10) | Piper, Wren |
| F16 | Low | Sign-up and reset messages could reveal who has an account | One neutral message in EN/ES | Wren |
| F17 | Low | `style-src 'unsafe-inline'` | Move inline styles to files, then drop it | Sable, Piper |

**Release gate:** F1 to F4 block the launch of sign-in. F5 blocks payments go-live. Medium items must be done or have a dated owner before launch.

---

## 16. Decisions

**1. `src/auth/**` joins the console deny list: yes.**
- Sign-in code handles passwords, tokens and redirect URLs. A small, plausible-looking change there could do serious harm: a different `redirectTo`, `flowType: 'implicit'`, or a password sent somewhere new.
- Auth code changes rarely, so routing it through normal Git plus my review costs little.
- To make the rule mean something, the Supabase client factory (where `flowType` and storage are set) **must live in `src/auth/`**.
- Limits: any code under `src/**` runs on the same origin and can still read `localStorage`. So the real defences stay the pinned CSP and the human reading the diff. The console diff view should flag new `localStorage`, `fetch(`, `sb-` key access and new external URLs outside `src/auth/` (Linus).

**2. D8: keep it, with three conditions and one addition.**
- Keep it because the Free plan cannot time-limit Supabase sessions; the console cookie is what gives the admin a **30-minute idle and 8-hour absolute** limit. It also stops a stolen Supabase token, by itself, from reaching Approve.
- Condition 1: the console password is different from every other password the lead uses (≥ 20 random characters).
- Condition 2: the cookie carries the user id (`sub`) and must match the `getUser()` result on every request, so neither the cookie alone nor the session alone is enough.
- Condition 3: the console login route itself needs a valid `super_admin` session, so the password form is never exposed to the open internet.
- **Addition (needs the lead's approval):** require **Supabase TOTP MFA** for `super_admin` (the guard checks the token's `aal` claim is `aal2`). TOTP is free and on by default in every Supabase project. It is a true second factor (something you have), which the console password is not.

**3. Stripe webhook under D6: option B** (Stripe signature verified inside a `security definer` RPC with the secret in Vault), designed jointly by Penny and Rowan, before payments go live. If the lead prefers to wait, option C (defer) is acceptable. Option D (a secret key just for the webhook) is not.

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

Others:
- Cloudflare Turnstile CSP: https://developers.cloudflare.com/turnstile/reference/content-security-policy/ (raw: https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/docs/turnstile/reference/content-security-policy.mdx)
- Netlify rate limiting (2 code-based rules on Free): https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/ (via `knowledge/netlify-engineer/docs/functions-types-and-limits.md`)
- OWASP Session Management, CSRF and Password Storage cheat sheets: see `knowledge/security-expert/docs/owasp-sessions-csrf-passwords.md`

Gaps (not verified from this environment): hCaptcha's CSP host list (docs.hcaptcha.com returned 403); whether a deployed Netlify scheduled function can be called by URL; whether Netlify builds deploy previews for pull requests from forks with this site's settings.
