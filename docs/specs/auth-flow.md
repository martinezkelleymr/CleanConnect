# Auth flow: screens, states, accessibility and EN/ES strings

> Owner: ux-designer-apple-hig (Wren). Date: 2026-12-08. Status: draft for the project lead. Revised after Argus's security review (H3: no recovery code; sign-up code approved with conditions), then revised again for the lead's decisions of 2026-12-08 (12-character password, support address, TOTP for super_admin, 10-digit email codes with 15-minute expiry, Maria's Spanish review).
> Inputs: `docs/specs/auth-requirements.md` (Marco, stories S1 to S8), `docs/06-security.md` (Argus), decisions D6, D7, D8 (wave context), the lead's decisions of 2026-12-08, `knowledge/ux-designer-apple-hig/`.
> **Spanish status: every ES string in this file is pending Maria's approval (release gate, section 9.0).**
> Visual styling is Sable's. Build is Piper's (front end) and Vera's (`supabase-auth-engineer`, Supabase settings, templates and role checks). Strings below become `src/i18n/en.json` and `src/i18n/es.json` with these exact keys.

## 0. Decisions in this spec (read first)

1. **Password rule is 12 characters, with a lowercase letter, an uppercase letter and a digit.** **RESOLVED by the lead (decision 6: minimum 12 characters).** Argus's composition rule (`docs/06-security.md` section 5) stays, because the Free plan has no leaked-password check. My earlier note asking Marco to settle "8 or 12" is closed. Marco still has to update S1 and S4 in `docs/specs/auth-requirements.md` (they say "8 characters" and "no composition rules"); that is Marco's file, not this one. Every EN and ES string, hint, checklist item and validation message below says 12.
2. **One password field, with show/hide, on sign-up and reset** (no "type it twice"). Marco's S4 says "twice". The show/hide toggle and password managers cover typos, and a second field adds effort (WCAG 3.3.8 spirit). Needs Marco's and Argus's OK.
3. **"Log out" ends this device only. "Log out of all devices" is a separate row in Account** with a confirmation. No choice dialog on the normal log-out path (Argus section 10: `scope: 'local'` for the button, `scope: 'global'` in settings, `scope: 'others'` after a reset).
4. **Sign-up confirmation has a code as well as a link. Password reset is link-only.** The confirm-email message carries a code (`{{ .Token }}`) next to the button, so a person on an installed iPhone app can finish sign-up without leaving the app (section 6). The reset email has **no code** and the reset screen has no code field. This is a UI choice only: the server still accepts a recovery code at `POST /auth/v1/verify` and returns a session even when no template shows it (Argus N1), and CAPTCHA does not cover `/verify`. The real controls are server settings (4.5, docs/06-security.md section 6), **approved by the lead as N1 on 2026-12-08 for live and preview**: email OTP length 10 (`mailer_otp_length=10`), expiry 15 minutes (`mailer_otp_exp=900`), `/verify` limited to 10 per 5 minutes per IP (`rate_limit_verify`). Argus's conditions for the sign-up code: the code form calls only `verifyOtp({ email, token, type: 'signup' })`; the copy never states a digit count, and the field accepts exactly the configured length, which is **10 by default** with 6 and 8 tolerated (4.2); the code expires in 15 minutes; Turnstile protects resend; after 10 failed attempts the screen shows the rate-limited state.
5. **"Usted" everywhere in auth copy** (bilingual-content skill). Marco's examples use "tu" ("Revisa tu correo"); this spec uses "Revise su correo". **Maria personally reviews and approves every Spanish sign-in string before launch (lead decision 8). This is a release gate**, not a nice-to-have. Until she signs off, every ES string here is marked "pending Maria's approval" (section 9.0).
6. **Google is a secondary-styled button placed first; the filled primary button is "Create account" / "Log in".** One primary action per screen, and Google stays prominent (Marco: highest mobile conversion; Argus: moves users off passwords).
7. **No account names, roles or "you already have an account" hints anywhere** (Argus F16). Customers never see the words "user" or "pro" as a role.
8. **Reset is a PKCE link to the exact page `/auth/reset`.** It works only as a recovery session, the page sends no referrer, and after the new password is saved the app calls `signOut({ scope: 'others' })`. A person who opens the link on another device or browser is told to use the same device, and can ask for a new link. On iPhone the person may reset in Safari and then log in inside the installed app with the new password (section 4.6 and 6.4).
9. **The only editable profile fields are `display_name` and `locale`.** No `full_name`, `phone` or `preferred_lang` (section 4.10).
10. **Every `super_admin` must use an authenticator app (TOTP) in addition to the password** (lead decision 3; O1 is now required, not recommended). Enrollment is one screen (QR code, manual key, 6-digit code, recovery note); the challenge is one screen with one field, shown right after Log in and before the Agents page (sections 4.11 and 4.12). A `super_admin` at aal1 is refused by the server (403, "verify your authenticator"); one with no enrolled factor cannot use the console until they enroll. A lost authenticator is recovered by the lead with an SQL unenroll, never by the app.
11. **Email codes are 10 digits, valid for 15 minutes** (N1). The code field accepts exactly the configured length (default 10; 6 and 8 tolerated if the setting ever changes). Copy never prints the digit count, but it does state the 15 minutes.
12. **Support address: support@cleanconnect.com** (lead decision 7; the mailbox is to be created and configured before launch). It appears in the email templates and in the help and error strings, EN and ES, from the single key `auth.help.contact` where possible.

## 1. Routes and the redirect allow-list

| Route | Screen | Notes |
|---|---|---|
| `/auth/signup` | Sign up | Turnstile |
| `/auth/check-email` | Check your email (sign-up confirm variant, also "unconfirmed" variant) | Sign-up code entry here (the only code screen) |
| `/auth/login` | Log in | Turnstile |
| `/auth/forgot` | Forgot password, then "check your email" (reset variant, link only, no code) | Turnstile |
| `/auth/callback` | Google return, email-confirm return, loading and result states | In the allow-list |
| `/auth/reset` | New password (recovery link only) | In the allow-list, exact page |
| Account > Security | Log out, Log out of all devices | Signed in only |
| `/auth/mfa/enroll` | Set up your authenticator (super_admin, first time) | Signed in at aal1, no verified factor. Section 4.11 |
| `/auth/mfa` | Enter your authenticator code (super_admin, every sign-in) | Signed in at aal1 with an enrolled factor. Section 4.12 |
| Console entry | "Not authorized" state | Section 8 |

- The production redirect allow-list is exactly `/auth/callback` and `/auth/reset` (Argus section 4). **Never put the booking draft, a "next" path or any data in a redirect URL query**, because an exact allow-list may reject extra query strings and URLs leak into logs and history.
- Where to go after sign-in ("next") is kept in `sessionStorage` (and app memory), never in the URL, and never in any `redirectTo` or `emailRedirectTo`. It accepts **only internal paths** that start with `/` and not `//` (open-redirect guard). Default: the booking draft if one exists, else the role's home.
- `/auth/*` pages: `Referrer-Policy: no-referrer`, the PKCE `code` parameter is removed from the address bar with `history.replaceState` right after the exchange (Argus section 6). `/auth/reset` also sets `no-referrer`, so the page leaks nothing to links or scripts it loads.

## 2. Flow diagrams

### 2.1 Overview

```mermaid
flowchart TD
  A[Booking: price and time chosen] --> G{Signed in?}
  G -- yes --> P[Review and pay]
  G -- no --> S[Sign up]
  S -->|Google| GO[Google] --> CB[Callback loading] -->|ok| P
  S -->|email and password| CE[Check your email]
  CE -->|types the code| OK[Confirmed and signed in] --> P
  CE -->|taps link, same browser| CB
  CE -->|taps link, other browser| SF[Almost done page] -.->|open app, log in| L[Log in]
  S --> L
  L -->|ok| P
  L -->|unconfirmed| CE
  L -->|forgot| F[Forgot password] --> FE[Check your email, link only] --> R[New password, same device] --> P
  R -->|reset done in Safari| RS[Password updated, log in in the app] -.-> L
  CB -->|cancelled or failed| S
```

### 2.2 Errors and special states

```mermaid
flowchart LR
  subgraph any form
    E1[Offline] --> E1a[Inline notice, submit disabled, entries kept]
    E2[Rate limited] --> E2a[Calm wait message, no codes]
    E3[CAPTCHA failed] --> E3a[Retry message, widget reset]
  end
  subgraph links
    X1[Link expired or already used] --> X1a[Send a new link]
    X2[Reset link on another browser] --> X2a[Same-device notice, ask for a new link]
    X3[10 wrong sign-up codes] --> X3a[Rate-limited state, code field off]
  end
  subgraph login
    W1[Wrong email or password, same message] --> W1a[Clear password, focus it]
    W2[Right password, email unconfirmed] --> W2a[Confirm your email, resend and code]
    W3[Old password below new rules] --> W3a[Explain, link to reset]
  end
```

### 2.3 Console access

```mermaid
flowchart TD
  C0[Open Agents page] --> C1{Session?}
  C1 -- none or 401 --> C2[Log in, then back here]
  C1 -- signed in --> C3{Server: getUser and role fresh}
  C3 -- not super_admin, 403 --> C4[Not authorized screen]
  C3 -- super_admin --> M1{Authenticator level}
  M1 -- no verified factor --> ME[4.11 Set up authenticator] -->|code ok, now aal2| C5
  M1 -- factor, aal1 --> MC[4.12 Enter authenticator code] -->|code ok, now aal2| C5
  M1 -- aal2 --> C5[Console password gate, D8]
  MC -- lost authenticator --> ML[Contact the lead: demote, reset, re-enroll on 4.11, re-grant]
  C5 --> C6[Agents]
  C6 -- 401 or 403 on any call --> C4
```

The same authenticator step appears right after Log in for a `super_admin` (the app checks the assurance level at sign-in), so the person meets it once per sign-in, not as a surprise on the Agents page.

## 3. Cross-screen rules

**Layout.** One column, labels above fields, one `h1` per screen, one primary action (a full-width filled button, 44 px high or more). Sheets are not used for auth; each step is a full screen with a Back link in the top bar. Spanish runs 20 to 30 percent longer: buttons wrap to two lines instead of truncating, and no fixed widths.

**Validation.** Check on blur and on submit, never while typing (HIG entering data). The password rule checklist is an exception: it updates as the person types, but it is silent for screen readers until blur or submit.

**Where the user goes after sign-in.** Booking draft first, then the role's home (customer Home, pro Today). A super_admin lands on Home; the Agents entry appears only for super_admin.

**Standing "Help" link.** Same place on every auth screen (top bar, right), WCAG 3.2.6. It opens the help page; no new window.

## 4. Screen specs

Template per screen: route, purpose, primary action, content, states, accessibility, string keys.

### 4.1 Sign up (`/auth/signup`)

- **Purpose.** Create an account just before paying. Reached from the pay step ("Create an account to confirm and pay. Your price and time are saved.") or from Account.
- **Primary action.** "Create account".
- **Content, top to bottom.** Top bar (Back, Help). `h1`. One line of context (booking variant or default). **Continue with Google** button (neutral, follows Google's button branding rules; Sable and the lead check them, see gaps). Divider "or". Email field. Password field with show/hide and the rule hint under it (also the live checklist). Turnstile region (managed mode, shows nothing unless Cloudflare needs a check). Primary button. Legal line ("By creating an account you agree to..."). "Already have an account? Log in".
- **Not asked here.** Name, phone, address, customer type. Sign-up stays at two fields. The profile has only two editable fields, `display_name` and `locale` (section 4.10); `locale` is set from the app language at sign-up and `display_name` is optional. Phone and address belong to bookings, not to the profile.
- **States.**
  - Default: button enabled. We do not disable the button for an empty form; we explain on submit.
  - Validating (on blur): field-level message under the field.
  - Submitting: button shows "Creating your account..." with `aria-busy="true"`, fields stay readable, a second tap does nothing.
  - Success: go to Check your email (4.2). Same result for a new and an already-registered email (F16).
  - Weak password: field message with the rule, password kept in the field (the person can fix it); focus on the password field.
  - Offline, rate limited, CAPTCHA failed: section 5.
  - Google tapped: button shows "Taking you to Google..." then the page leaves (4.8).
- **Accessibility.**
  - Email: `type="email"`, `autocomplete="email"` (sign-up) and `inputmode="email"`, `autocapitalize="none"`, `spellcheck="false"`.
  - Password: `type="password"`, `autocomplete="new-password"`, paste allowed, no `onpaste` handlers, no maximum length below 72.
  - Show/hide is a real `<button type="button">` right after the field in the tab order, `aria-pressed`, name changes with state ("Show password"/"Hide password"), 44 x 44 target. It never hides on a timer.
  - Hint linked with `aria-describedby`. Rule checklist items are text plus an icon ("met"/"not yet"), never color only.
  - Focus order: Back, Help, Google, Email, Password, Show/hide, (Turnstile if interactive), Create account, Log in link, legal links.
  - On submit with field errors, focus goes to the first invalid field and each field has `aria-invalid="true"` plus the message in `aria-describedby`.
  - Keys: `auth.signup.*`, `auth.password.*`, `auth.error.email.*`, `auth.error.password.*`.

### 4.2 Check your email (`/auth/check-email`)

- **Purpose.** Tell the person where the email went, and let them finish sign-up by link or by code. This is the **only** screen with a code field; password reset has none.
- **Primary action.** "Confirm email" (submits the code). If the person taps the link in the email instead, they never press it; that is fine.
- **Content.** `h1` "Check your email". Body with the address typed (so a typo is visible). Code field. Primary button. Secondary "Send again" with a 60 second cooldown. "Wrong address? Use a different email" (back to sign-up with the email kept). "No email yet?" help line. On installed apps only (`display-mode: standalone`): the tip about typing the code.
- **Variants.**
  - Confirm (after sign-up).
  - Unconfirmed login (S6): the title is "Please confirm your email first", same controls. Reached only when the password was right (Vera to confirm that the server returns `email_not_confirmed` only after a correct password; if it can be seen with a wrong one, show the generic wrong-credentials message instead and drop this variant).
- **States.**
  - Waiting: nothing blocks the screen. We do not poll.
  - Code wrong or expired: message under the code field, field kept, focus stays on it.
  - **Rate-limited after 10 failed attempts.** The app counts wrong codes for this email on this device (the counter survives a reload, resend does not reset it, and it resets after 5 minutes to match the server window of 10 per 5 minutes per IP). On the 10th failure the code field and "Confirm email" are disabled and a calm message replaces the error (`auth.checkEmail.code.locked`): wait 5 minutes, or continue with Google. It never says "locked" or "blocked". The same state shows if the server answers 429 earlier. The counter is a courtesy; the real limit is on the server (Vera and Argus). Note: the code itself stays valid for 15 minutes; only the attempts are limited.
  - Resend: needs Turnstile (managed mode, same region and labels as sign-up). Button disabled for 60 s. It shows "Send again in 45 s" visually; the countdown text is `aria-hidden` so it does not read every second. One polite announcement at the start ("You can ask for another email in 60 seconds") and one when it is ready again.
  - Resend sent: polite status "We sent a new email to {email}".
  - Rate limited, offline: section 5.
  - Returning to the app after the link opened in Safari (iOS): section 6 (the app shows Log in with a banner).
- **Accessibility.**
  - Code field: a single input, `autocomplete="one-time-code"`, `inputmode="numeric"`, `pattern="[0-9]*"`, paste allowed (not separate boxes; they break paste, autofill and screen readers). **Code length: the UI accepts exactly the configured digit count, and the documented default is 10** (lead decision N1: `mailer_otp_length=10`). The count lives in one front-end constant, `AUTH_EMAIL_CODE_LENGTH` (default 10, not a secret, set in the build config, never typed into copy), and must match the server setting. The tolerated values are **6, 8 and 10** (the server allows 6 to 10 for all email codes); any other value fails the build or logs a config warning at startup. The field has `maxlength="12"` (room for pasted spaces and one dash). Spaces and dashes are stripped on input; "Confirm email" is enabled once the stripped value has exactly `AUTH_EMAIL_CODE_LENGTH` digits, and a shorter or longer entry shows `auth.checkEmail.code.invalid` on blur or submit without calling the server. The label and help text say "the code from the email" and never print the digit count, so a change from 10 to 8 or 6 needs no copy edit. The server still decides if the code is right.
  - The code form calls **only** `verifyOtp({ email, token, type: 'signup' })`. It never offers `recovery`, `magiclink` or `email` types.
  - iOS offers the code from the Mail notification above the keyboard through `one-time-code`.
  - The h1 gets focus on arrival (route change) and `document.title` is updated.
  - Keys: `auth.checkEmail.*`, `auth.error.unconfirmed.*`.
- **Expiry.** The code and the link expire in **15 minutes** (`mailer_otp_exp=900`, approved N1; Vera confirms). The help line under the field states it in words ("It works for 15 minutes", `auth.checkEmail.codeHelp`). The screen shows no countdown (WCAG 2.2.1: nothing on this screen is timed by us).

### 4.3 Confirm success (`/auth/callback`, success)

- **Purpose.** Confirm the result and move on. Reached by the email link in the same browser, or by the code (no page change in that case; the code path goes straight to the destination with a polite "Email confirmed" status).
- **Primary action.** "Continue booking" (if a draft exists) or "Go to Home".
- **Content.** `h1` "Email confirmed", one line ("You're signed in."), the button. No auto-redirect timer (WCAG 2.2.1); the person decides.
- **States.** Success only. Failure is 4.9 (expired link) or 6.3 (other browser).
- **Accessibility.** Focus on the h1; the text is a `role="status"` region so the result is read once.
- **Keys:** `auth.confirmed.*`.

### 4.4 Log in (`/auth/login`)

- **Purpose.** Return to bookings or jobs quickly. Password managers should fill both fields in one step.
- **Primary action.** "Log in".
- **Content.** `h1`. Google button first, "or", Email, Password (show/hide), "Forgot password?" link directly under the password field, Turnstile region, Log in button, "New to CleanConnect? Create account".
- **States.**
  - Wrong email or password: **one message for both** ("That email and password do not match..."). The email stays, the password is cleared, focus goes to the password field. The same screen shows the Forgot link and the Google button (S7).
  - Unconfirmed (right password): go to 4.2, unconfirmed variant.
  - Old password below the new rules (`weak_password`): "Your password no longer meets our rules. Please reset it to continue." with a link to Forgot, email carried over.
  - Repeated failures / rate limited, offline, CAPTCHA failed: section 5.
  - Signed in: go to "next" or the role home.
- **Accessibility.**
  - Email `autocomplete="username"` (so managers pair it with the password), password `autocomplete="current-password"`. Paste and manager fill allowed. No security question, no puzzle, no timed step (3.3.8).
  - Form-level errors (wrong credentials) are one `role="alert"` block above the fields. It is announced once, focus is not stolen; focus goes to the password field (cleared) so the person can retype. The alert text is also referenced from the password field by `aria-describedby`.
  - Keys: `auth.login.*`, `auth.error.credentials`.

### 4.5 Forgot password (`/auth/forgot`)

- **Purpose.** Ask for a reset link without revealing who has an account.
- **Primary action.** "Send reset link".
- **Content.** `h1`, one line, Email field (prefilled if the person came from Log in), Turnstile region, button, "Back to log in".
- **After submit (always the same screen):** "Check your email". Text: "If that email has an account, we sent a link to {email}." Then the **same-device notice**: "Open the link on this same device and browser where you asked for it. It works once and expires in 15 minutes." In the installed app only, one more line (`auth.forgot.iosNote`): "On iPhone the link opens in Safari. That's fine. Choose your new password there, then come back to this app and log in." Then "Send again" (60 s cooldown, Turnstile) and "Back to log in". **There is no code field on this screen.**
- **Reset is link-only in the UI, but the server still accepts a code (Argus N1).** The link is a PKCE link: the secret stays in the browser that asked for the reset, so a stolen or forwarded link is useless elsewhere. We show no code field and the reset email has no `{{ .Token }}`. That alone does **not** stop brute force: Supabase Auth still accepts the emailed recovery code at `POST /auth/v1/verify` and returns a session, even when no template shows the code, and CAPTCHA does not cover `/verify`. A guessed recovery code is an account takeover, so the control is the server settings, not the template:
  - **Email OTP length 10** (`mailer_otp_length=10`; one setting for all email codes; allowed range 6 to 10).
  - **Expiry 900 s (15 minutes)** (`mailer_otp_exp=900`).
  - **`/verify` limited to 10 requests per 5 minutes per IP** (`rate_limit_verify`).
  All three are **approved by the lead (N1) for the live and the preview projects.** Vera sets and confirms them; they are specified in docs/06-security.md section 6. The UI never calls `verifyOtp` with `type: 'recovery'`.
- **App flag.** When the reset request is submitted from the installed app, the app sets `pendingReset = { email, at }` (email only, 24 hours, cleared at sign-in or log out). See 6.4.
- **States.** Same neutral result for: existing account, no account, Google-only account, unconfirmed account. Rate limited: calm wait message. Offline: section 5.
- **Accessibility.** The neutral message is a `role="status"` region, focus moves to the h1.
- **Keys:** `auth.forgot.*`.

### 4.6 Reset password (`/auth/reset`)

- **Purpose.** Set a new password after the person opens the reset link on the device that asked for it.
- **Primary action.** "Save new password".
- **How the page is reached.** The email link goes to **exactly `/auth/reset`** (the one allow-listed page; no query string from us). The page exchanges the PKCE code for a **recovery session**, then calls `history.replaceState` to clear the address bar. The page is served with `Referrer-Policy: no-referrer`. It works **only** with a recovery session; a normal signed-in session is not enough.
- **Content.** `h1`. New password field with show/hide and the rule hint and checklist. Turnstile is not shown here (the CAPTCHA covers sign-up, sign-in and the reset request; the reset itself needs the single-use link).
- **Guard.** With no recovery session (typed URL, link already used, expired, or opened on another device or browser) show 4.9 instead of an empty form. For the other-device case the 4.9 variant says to open the link where it was requested, or to ask for a new one.
- **After save.**
  1. `updateUser({ password })`.
  2. `signOut({ scope: 'others' })` (every other device is signed out; this one stays signed in).
  3. Success screen, chosen by display mode:
     - **Installed app (standalone):** "Password updated" and "Continue" (to "next" or home), plus "We signed you out of your other devices." only if step 2 succeeded.
     - **Browser tab, including Safari on iPhone (4.6a):** the screen below.
- **States.** Weak password (field message); same password as before (`same_password`); offline; link used or expired (4.9); rate limited.
- **Accessibility.** `autocomplete="new-password"` so managers offer to save the new one. Focus on the h1 at load, then the field. Success is a `role="status"` region with focus on its h1.
- **Keys:** `auth.reset.*`.

#### 4.6a Password updated in the browser (iPhone installed-app case)

- **When.** The reset finished in a normal browser tab (we cannot know from Safari whether the person also has the app installed).
- **Purpose.** Tell the person their new password works now, and what to do in the installed app: log in there with it. Their old session in the app was ended by `signOut({ scope: 'others' })`, so the app will ask for a login.
- **Primary action.** "Continue in this browser". The three steps are plain text, not buttons, so there is still one primary action.
- **Content.** `h1` "Password updated". Line: "You're signed in on this browser." Then "Using the CleanConnect app on your Home Screen? Log in there with your new password:" followed by the steps: 1. Open CleanConnect from your Home Screen. 2. Log in with your new password. The saved booking is in the app, not in this browser (`auth.reset.browser.draftNote`).
- **In the app afterwards.** If `pendingReset` is set (4.5), when the app returns to the foreground (`visibilitychange` to visible) it routes to **Log in with the email prefilled and the banner** "Did you change your password? Log in with your new password." The password manager offers the new password because the reset field used `new-password`. The flag is cleared at sign-in.
- **Accessibility.** Focus on the h1; the steps are an ordered list; the status line is `role="status"`. No auto-redirect, no timer.
- **Keys:** `auth.reset.browser.*`, `auth.resume.reset.banner`.

### 4.7 Google redirect and callback (`/auth/callback`, loading)

- **Purpose.** Cover the seconds between the Google page and a finished session, including the code exchange.
- **No primary action** while loading (it is a wait state). On failure, "Try again" is the primary action.
- **Before leaving.** The Google button shows "Taking you to Google..." with `aria-busy`. We do not open a pop-up window (blocked on iOS standalone and by many content blockers); this is a full-page redirect.
- **Loading.** Centered progress indicator and `h1` "Signing you in..." plus a status line ("Finishing sign-in. This takes a few seconds."). If it takes more than 8 seconds, add "This is taking longer than usual." and show "Try again". It never loops on its own. No back-and-forth redirects: if the exchange fails once, stop.
- **Results.**
  - Success: go to "next" or the role home. New Google accounts get no extra step (no email confirmation, S5).
  - Cancelled or denied on Google (`access_denied`): back to Sign up/Log in with "You cancelled. You can try again or use your email." No error codes.
  - Any other failure: "We couldn't sign you in with Google. Try again or use your email."
  - Expired or used link or code: 4.9.
- **Reduced motion.** The progress indicator is a static icon with the text; nothing spins or fades (section 7).
- **Accessibility.** `h1` receives focus on load; the status line is `role="status"` (polite), updated at most twice (start and the slow message) so VoiceOver is not flooded. `document.title` is "Signing you in".
- **Keys:** `auth.callback.*`, `auth.google.*`.

### 4.8 Log out (Account)

- **Log out (this device).** Row "Log out" in Account, destructive text style but no confirmation (it is easy to undo by logging in). After it: the public home page, a polite "You're logged out." and Back does not show private pages (the app clears private state and navigates with `replace`; Piper to also make private pages `no-store`).
- **Offline.** Local session data is cleared at once. Message: "Logged out on this device. We'll finish ending your session when you're back online." Vera confirms how the pending server-side revoke is retried.
- **What is cleared at log out.** Everything tied to the account (bookings cache, saved addresses, profile). **The anonymous quote draft stays** (ZIP, size, service, time only; no personal data).
- **Log out of all devices.** A separate row under Account > Security. It opens an **alert** (not a sheet), with the safe choice as default: title "Log out everywhere?", body "You'll need to log in again on every device, including this one.", buttons "Cancel" (default) and "Log out everywhere" (destructive). Offline: the row is disabled with "Connect to the internet to log out of all devices."
- **Accessibility.** Alert is a `role="alertdialog"` with focus on Cancel, Escape closes, focus returns to the row. Targets 44 px high.
- **Keys:** `auth.logout.*`, `auth.logoutAll.*`.

### 4.9 Expired or used link (`/auth/callback` or `/auth/reset`, error)

- **Purpose.** Recover without blame. Email links work once and for 15 minutes; some mail systems open links early to scan them, which uses them up (Supabase notes this). For a reset the fix is a new link. For sign-up confirmation the code in the email is the workaround.
- **Primary action.** "Send a new link". It goes to Forgot (for a reset link) or to the resend on Check your email (for a confirmation link), with the email prefilled when we know it.
- **Variant: reset link opened on another device or browser** (no stored PKCE verifier). Title "Open this link where you asked for it" (`auth.error.sameDevice.title`), body `auth.error.sameDevice`, same primary action "Send a new link".
- **Content.** `h1` "This link has expired", one short reason line, the button, and "Back to log in".
- **Detection.** The callback reads the error from the URL (`error=access_denied`, `error_code=otp_expired`) or a failed exchange. It then removes the query from the address bar. It never shows the raw error text.
- **Accessibility.** Focus on the h1, plain words, no countdown.
- **Keys:** `auth.error.linkExpired.*`.

### 4.10 Account > Profile (fields only)

- **Purpose.** The only two things a person can edit on their profile. Role is never shown and never editable (D7).
- **Fields.**
  - `display_name`: optional text, how we greet the person. `autocomplete="nickname"`, no minimum, up to 60 characters. Empty is allowed.
  - `locale`: a radio group in a `fieldset` + `legend` with English and Español. Changing it switches the app language at once (`lang` on `<html>` follows).
- **Primary action.** "Save". Saved status is a polite `role="status"` line. Offline: Save is `aria-disabled` with `auth.error.offline`.
- **Not here.** Phone, address, full name, preferred language as a separate setting. Booking contact details are asked in the booking flow.
- **Keys:** `auth.profile.*`.

### 4.11 Set up your authenticator (`/auth/mfa/enroll`, super_admin, first time)

- **Purpose.** Connect an authenticator app so the account has a second factor (lead decision 3). Shown once per account, to a signed-in `super_admin` (aal1) with no verified factor, whether they arrive from Log in or from the Agents address.
- **Primary action.** "Turn on and continue". The screen is one page, three short parts, so the person never loses their place.
- **Content, top to bottom.**
  1. Top bar (Back = Log out of this account, Help). `h1` "Set up your authenticator". One line: "The console needs a code from an authenticator app, as well as your password."
  2. **Step 1, add the account.** The QR code (white tile with a quiet zone, 200 px or more, in light and dark mode). Under it, "Can't scan the code? Enter this key in your app:" and the **manual key** in groups of four (monospace, selectable) with a "Copy key" button. On a phone, a secondary text button "Open in your authenticator app" (the `otpauth:` link from the enroll response) so a person using one device does not have to scan a screen they are holding.
  3. **Step 2, enter the code.** Label "6-digit code from your app", one field, hint "The code changes every 30 seconds."
  4. **Recovery note**, plain text above the button, no checkbox: "If you lose your authenticator, there is no automatic reset. Contact the project lead, who can remove it so you can set up a new one." (A checkbox would add a step and an extra target; the note is read as part of the form.)
  5. Primary button "Turn on and continue".
- **Steps count.** Log in, then this one screen, then (if D8 applies) the console password gate. Enrollment is a single submit. No "name this device" field: the factor gets a fixed friendly name (`CleanConnect`).
- **Flow.** On arrival the app calls `mfa.enroll({ factorType: 'totp', friendlyName: 'CleanConnect' })` once and keeps the factor id in memory. On submit it creates a challenge and verifies the code (`challenge` then `verify`; see Supabase "Multi-Factor Authentication (TOTP)", gap 11). On success the session becomes aal2, a polite "Authenticator is on." status is announced and the person continues to the console gate. If the person leaves and comes back, the app unenrolls the **unverified** factor it created before starting a new one, so abandoned attempts do not pile up (Supabase limits the number of factors: `too_many_enrolled_mfa_factors`).
- **States.**
  - Loading the QR: skeleton box with the text "Preparing your code..." and `aria-busy`; no spinner under reduced motion.
  - Wrong code (`mfa_verification_failed`): `auth.mfa.error.invalid` under the field; the field keeps focus and its text is selected so retyping replaces it. The QR and key stay the same (the secret does not change on a retry).
  - Expired code or challenge (`mfa_challenge_expired`, or a code from a past 30-second window): `auth.mfa.error.expired`. The app creates a fresh challenge at every submit, so the person just enters the new code.
  - Rate limited (`over_request_rate_limit`, HTTP 429): `auth.mfa.error.rateLimited`; the field and button are disabled; no "locked" wording; a calm line says to wait a few minutes. Entries kept.
  - Enroll call failed (offline or 5xx): `auth.mfa.error.setupFailed` with "Try again"; offline uses `auth.error.offline`.
  - Already has a verified factor (arrived by mistake): go to 4.12.
- **Accessibility.**
  - The QR image has `alt` "QR code for your authenticator app. If you can't scan it, use the key below." The alt never contains the secret. The manual key is real text, so a screen reader user and a keyboard user have the full alternative and never need the image (1.1.1).
  - "Copy key" is a `<button type="button">`; its result is a polite status "Key copied." The key is not hidden and not on a timer.
  - Code field: `type="text"`, `inputmode="numeric"`, `pattern="[0-9]*"`, `autocomplete="one-time-code"`, `maxlength="7"` (six digits plus one space), paste allowed, no `onpaste` handler. Spaces are stripped. The button enables at exactly 6 digits. No auto-submit on the sixth digit: it would surprise a screen reader user and a person who is still checking, and it costs one tap.
  - 3.3.8: the person copies the code from another app, or an authenticator that fills it (iCloud Keychain, 1Password and similar) does it for them; nothing has to be remembered or transcribed from an image, and there is an alternative to the QR (the key, or the `otpauth:` link).
  - The screen shows the secret, so the page is `Cache-Control: no-store` and `Referrer-Policy: no-referrer`; the secret is never logged, never put in the URL or storage, and is dropped from memory after success.
  - Errors: `aria-invalid="true"` plus the message in `aria-describedby`; focus stays on the field. Form-level problems use one `role="alert"`. Focus on the `h1` at load, then the page flows in order: Back, Help, QR, key, Copy key, Open in app, code field, button.
  - Works at 200 percent text and at 320 px: the QR sits above the key, never beside it.
- **Keys:** `auth.mfa.enroll.*`, `auth.mfa.error.*`, `auth.mfa.common.*`.

### 4.12 Enter your authenticator code (`/auth/mfa`, super_admin, every sign-in)

- **Purpose.** Prove the second factor after the password is right and before the person sees the Agents page.
- **When.** After Log in (or Google sign-in) the app checks the assurance level. If `currentLevel` is `aal1` and `nextLevel` is `aal2`, it shows this screen. A `super_admin` who opens the Agents address with an aal1 session lands here too, and returns to Agents after success ("next" is kept in `sessionStorage`, never in the URL). The server enforces the same rule on every console call; the screen is the courtesy.
- **Primary action.** "Verify".
- **Content.** Top bar (Help). `h1` "Enter your authenticator code". One line: "Open your authenticator app and enter the 6-digit code for CleanConnect." One field. The primary button. Under it, plain text: "Lost your authenticator? Contact the project lead." and a text button "Log out". Nothing else, so a second visit takes about five seconds.
- **No "remember this device".** Every sign-in asks once. (Fewer steps would weaken the control; one field is already minimal.)
- **Flow.** At each submit the app lists the person's TOTP factor, creates a fresh challenge and verifies the code. On success the session is refreshed at aal2 and the person goes to "next", or to the console gate (D8) and then Agents. The app never offers a way to skip the step.
- **Lost authenticator.** The screen has no self-service reset, by design (a self-service reset would be a way around the second factor). The line tells the person to contact the project lead. **Recovery runbook (for the lead, not for users):** after confirming who is asking out of band, the lead, in the Supabase SQL editor as the database owner (never `service_role`, D6), runs the break-glass path: **demote first** (role back to `user`), then remove the factors, delete the user's sessions, open enrollment, enroll two authenticators, check, re-grant `super_admin` with the factor-checked SQL, and lock enrollment again (06 §16 item 4b). The person is never a `super_admin` without a factor: while they re-enroll on 4.11 they are a plain `user`. Vera writes and tests the exact statement and puts it in the runbook; it is not written here.
- **States.**
  - Wrong code (`mfa_verification_failed`): `auth.mfa.error.invalid`; the field keeps focus with its text selected; it is not cleared by the screen reader's announcement. After three wrong tries in a row the same message gains one extra line: "Check that your phone's date and time are set automatically." (`auth.mfa.error.clock`), because a drifting clock is the usual cause.
  - Expired (a code from an old 30-second window, or `mfa_challenge_expired`): `auth.mfa.error.expired`: "That code has expired. Enter the new code from your app."
  - Rate limited (`over_request_rate_limit`, 429, or `mfa_verification_rejected`): `auth.mfa.error.rateLimited`; field and button disabled; calm wording, no "locked"; entries kept; the "Contact the project lead" line stays.
  - No enrolled factor found (race or removed by the lead): go to 4.11.
  - Offline: `auth.error.offline`, button `aria-disabled`.
  - Session ended (401): Log in with `auth.error.sessionEnded`.
- **Accessibility.**
  - Same code field as 4.11: `autocomplete="one-time-code"`, `inputmode="numeric"`, `pattern="[0-9]*"`, `maxlength="7"`, paste allowed, spaces stripped, no puzzle, no timed UI of ours (3.3.8). The Verify button enables at exactly 6 digits; no auto-submit.
  - Focus goes to the `h1` on arrival, then the field is the first tab stop. Errors are `aria-invalid` plus `aria-describedby`, and the message is also in one polite `role="status"` region, so it is announced once. Targets 44 px high or more. The "Log out" button is a real button; the "Contact the project lead" line is plain text (no link; the lead is reached outside the app).
  - Works at 200 percent and 320 px, in ES.
- **Keys:** `auth.mfa.challenge.*`, `auth.mfa.error.*`, `auth.mfa.common.*`.

## 5. Error, offline, empty and rate-limit states (all forms)

Every message is in the person's language, has no codes, never blames, and says what to do next. The server error code is for logs and tests only, never shown (no emails or passwords in logs either, S7).

| Situation | Where it shows | Message key | Behavior |
|---|---|---|---|
| Wrong email or password (`invalid_credentials`, also unknown email) | Above the form, `role="alert"` | `auth.error.credentials` | Same text either way. Email kept, password cleared, focus on password. Forgot and Google stay visible |
| Email not confirmed, password correct (`email_not_confirmed`) | Check your email, unconfirmed variant | `auth.error.unconfirmed.title/body` | No session. Resend (60 s) and code entry |
| Password below the current rules at sign-in (`weak_password`) | Above the form | `auth.error.weakPassword` | Link to Forgot |
| Too many sign-in attempts (`over_request_rate_limit`, HTTP 429) | Above the form | `auth.error.rateLimitedLogin` | Submit stays enabled but a second error appears if still limited. No "your account is locked" wording |
| Too many emails (`over_email_send_rate_limit`) | Under the Send button | `auth.error.rateLimitedEmail` | Resend disabled. On the sign-up screen the person can still type a code they already have |
| 10 wrong sign-up codes (or 429 on code verification) | Check your email, under the code field | `auth.checkEmail.code.locked` | Code field and Confirm disabled for 5 minutes (the server window), resend still needs Turnstile and cooldown, no "locked" wording |
| CAPTCHA failed, expired or did not load | Above the form | `auth.error.captcha`, `auth.error.captcha.blocked` | Widget is reset, form entries kept, the person can press the button again. Never a puzzle fallback that blocks pasting |
| Offline (`navigator.onLine` false or fetch fails) | Inline notice at the top of the form | `auth.error.offline` (+ `auth.error.offline.draft` when a draft exists) | Submit is `aria-disabled` and explained, entries kept, nothing is lost. Reconnecting clears the notice and announces "You're back online" (polite) |
| Server unreachable or 5xx | Above the form | `auth.error.network` / `auth.error.generic` | Retry; `generic` also shows the support address (`auth.help.contact`) |
| Link expired or used (`otp_expired`), confirm or reset | 4.9 | `auth.error.linkExpired.*` | Send a new link |
| Sign-up code wrong, wrong length or expired (15 minutes) | Under the code field | `auth.checkEmail.code.invalid` | Field kept, focus stays; send a new code |
| Authenticator code wrong (`mfa_verification_failed`) | Under the code field, 4.11 and 4.12 | `auth.mfa.error.invalid` (+ `auth.mfa.error.clock` after 3 in a row) | Field kept and selected, focus stays |
| Authenticator code expired (`mfa_challenge_expired`, or an old 30-second code) | Under the code field | `auth.mfa.error.expired` | A fresh challenge is made at each submit; enter the new code |
| Authenticator rate limited (`over_request_rate_limit`, 429, `mfa_verification_rejected`) | Under the code field | `auth.mfa.error.rateLimited` | Field and button disabled, entries kept, no "locked" wording |
| Authenticator setup could not start (enroll failed) | Above the form, 4.11 | `auth.mfa.error.setupFailed` | Try again; the unverified factor from a failed attempt is removed first |
| `super_admin` at aal1 calls a console route (`insufficient_aal` or the guard's 403 with a "verify your authenticator" code) | Redirect to 4.12 (or 4.11 with no factor) | none (the screen explains) | "next" kept; no console data shown |
| Reset link opened on another browser (`flow_state_not_found`, no stored verifier) | 4.9 variant | `auth.error.sameDevice.title`, `auth.error.sameDevice` | Explains, "Send a new link". No code alternative |
| Google cancelled | Sign up or Log in | `auth.error.googleCancelled` | Back to the form, entries kept |
| Google failed | Sign up or Log in | `auth.error.googleFailed` | Retry or use email |
| New password equals the old (`same_password`) | Field | `auth.error.samePassword` | Stay on the field |
| Session ended while using the app (401) | Log in, banner | `auth.error.sessionEnded` | "next" is kept, so the person returns where they were |

Notes for Vera: the Supabase error codes above are written from memory of the Auth error-code list and must be checked against the official list before the UI maps them (see gaps).

**Empty states.** Auth has no empty lists. The only "empty" case is arriving at `/auth/reset` or `/auth/check-email` with no context (no email known, no recovery session): show the matching screen with a field for the email, or 4.9. Never a blank page.

**Offline detail.** The service worker never caches Supabase or `/api/*` (pwa-core), so no auth request can be replayed offline. Auth screens themselves are in the app shell and load offline.

## 6. The iOS installed-app problem, and the proposal

### 6.1 What happens

On iPhone, a link in an email opens in Safari, not in the installed Home Screen app (expected behavior; Piper to verify on a real iPhone, current iOS). The installed app and Safari have **separate storage**. For email sign-up this causes two problems:

1. The **booking draft** lives in the installed app's storage. Safari cannot see it. A person who finishes sign-up in Safari lands with no draft (Marco's risk).
2. With PKCE, the sign-in secret (the verifier) is stored in the browser that started sign-up or the reset. Safari does not have it, so the code exchange fails there. For **sign-up** we work around this with the email code (6.2 A). For **reset** we do not: we do not offer a recovery code in the UI (Argus H3; the server still accepts one, so the controls in 4.5 apply), so the person finishes the reset in the browser that opens the link and then logs in inside the app (6.4).

### 6.2 Sign-up: keep the person in the app (primary), recover gracefully (fallback)

**A. Primary: finish with the email code, inside the installed app (sign-up only).** The confirm-email message contains the code. After sign-up the app shows Check your email with a code field. The person copies or autofills the code and presses "Confirm email". The app calls **only** `verifyOtp({ email, token, type: 'signup' })`, gets the session **in the installed app**, and goes on with the draft untouched. The person never needs the link. On installed apps, the screen shows the tip "If you tap the link, it may open in your browser. Typing the code keeps you in this app." This also fixes email scanners that burn links. Conditions (Argus, updated for N1): the copy never states a digit count and the field accepts exactly the configured length (default 10; 6 and 8 tolerated, 4.2), expiry 15 minutes, Turnstile on resend, rate-limited state after 10 failed attempts (4.2). **There is no equivalent for reset.**

**B. Fallback: the person taps the link anyway.**
1. Safari opens `/auth/callback`. The email is confirmed on the server when the link is opened (to be verified by Vera). Safari cannot finish the exchange, so it shows the **"Almost done"** page (`auth.confirmed.otherBrowser.*`): "If you just confirmed your email, you can now log in. For your saved booking, open CleanConnect from your Home Screen and log in there." Steps in plain numbered text, and a secondary "Log in here instead" for people who would rather continue in Safari (the draft will not be there; the app says so on that path).
2. In the installed app, a flag `pendingConfirmation = { email, at }` was set when sign-up was submitted (email only, no password). On the next `visibilitychange` to visible, the app routes to **Log in with the email prefilled and a banner**: "Did you confirm your email? Log in to continue your booking." The password manager fills the password, one tap. The draft is still there.
3. The flag expires after 24 hours and is cleared at sign-in or log out.

**C. Where the draft lives.**
- While anonymous: in the installed app's storage (IndexedDB or localStorage), key `cc.draft.v1`, with the quote fields only (ZIP, bedrooms, bathrooms, service, chosen slot, the quote id and when it was priced). **No address, no name, no phone.** The price is recomputed by the quote function on return, so an old price is never trusted.
- Piper asks the browser for persistent storage (`navigator.storage.persist()`) where available. Installed apps are the most durable place, but it is still a cache, never the source of truth (mobile-web skill).
- **As soon as the person is signed in on any device**, the draft is saved to the server (a `booking_drafts` row owned by the user under RLS, expires after 7 days, removed at payment). After that the draft follows the account, so a person who confirmed and logged in on Safari or a laptop still sees "Continue where you left off" in the app. Vera and Rowan design the table.
- Never in the redirect URL, never in cookies, never in `emailRedirectTo` (section 1).

**D. Why not the alternatives.**
- *Putting the draft in the link:* breaks the exact redirect allow-list (a security requirement) and leaks into history.
- *Saving the draft to the server before sign-in:* anonymous users have no write access (D6, RLS), and a public write endpoint invites abuse.
- *Turning email confirmation off:* rejected by Argus (pre-account takeover).
- *Google:* avoids the email round trip entirely. On a first sign-up on iPhone, Google stays the first button. The full-page redirect should come back to the same installed app and keep storage; **needs a real-device test** (Piper).

### 6.3 What the user sees, by screen (iPhone, installed app)

| Step | Where | The person sees |
|---|---|---|
| 1 | App | Sign up form, "Create account" |
| 2 | App | Check your email: address, code field, tip about the code |
| 3a | App | Types the code from the email, "Confirm email", then "Email confirmed", "Continue booking", draft intact |
| 3b | Mail then Safari | Taps the link, Safari shows "Almost done" with the 3 steps |
| 4b | App (returns to foreground) | Log in with the email prefilled and the banner "Did you confirm your email?" |
| 5b | App | Logs in, lands on the booking draft |

Android Chrome often opens links inside the installed app. Do not rely on it; the sign-up code path works everywhere.

### 6.4 Password reset on iPhone with the installed app (link only)

The reset email has a link and no code. On iPhone the link opens in Safari, where the PKCE verifier may not exist if the reset was requested in the installed app. The design therefore treats **Safari as the place to finish a reset** and the **app as the place to log in afterwards**.

| Step | Where | The person sees |
|---|---|---|
| 1 | App | Forgot password: types the email, "Send reset link" |
| 2 | App | "Check your email", the same-device notice, and the iPhone note ("the link opens in Safari, choose your password there, then come back and log in") |
| 3 | Mail, then Safari | Taps "Choose a new password" and lands on `/auth/reset` |
| 4a | Safari (the reset was requested in Safari, or the verifier is there) | New password form, then 4.6a "Password updated" with the two steps for the app |
| 4b | Safari (the verifier is not there) | 4.9 variant "Open this link where you asked for it" with "Send a new link". Asking again from Safari (Forgot, in Safari) gives a link that works in Safari |
| 5 | App (back in the foreground) | Log in with the email prefilled and the banner "Did you change your password?", the password manager offers the new password |

Open for Vera and Piper (see hand-off): whether a link requested in the installed app can finish in Safari at all. If it cannot, step 4b is the common case on iPhone, and the iPhone note on Forgot should say "Open the link in Safari and ask for the reset there" instead. We do not add a recovery code to fix this.

## 7. Accessibility (WCAG 2.2 AA)

- **3.3.8 Accessible Authentication.** Paste is allowed in every field, including the password and the code. Password managers work (correct `autocomplete`, real `<form>` with `<button type="submit">`, stable field names). No puzzles, no transcribing characters, no "pick the pictures". Turnstile runs in **managed mode** (it decides whether a check is needed, usually invisible). If it shows an interactive check, that check is Cloudflare's accessible one; we need to confirm it with VoiceOver and TalkBack (Argus asked for this) and keep a labeled region ("Security check") around it. The sign-up email code is something the person receives and pastes, not a cognitive test. Reset has no code at all. The authenticator code (4.11, 4.12) follows the same rule: the person copies it from another app or has it filled in (`one-time-code`), paste is allowed, there is no puzzle and no timer of ours, and enrollment offers a text key and an `otpauth:` link as alternatives to the QR image.
- **3.3.7 Redundant Entry.** The email typed at sign-up is reused on Check your email, and on Log in after the iOS fallback. The email typed on Log in is carried to Forgot. Nothing is asked twice.
- **autocomplete tokens.**

  | Field | `type` | `autocomplete` | Other |
  |---|---|---|---|
  | Sign-up email | email | `email` | `inputmode="email"`, `autocapitalize="none"` |
  | Sign-up password | password | `new-password` | `minlength` not set (we validate ourselves for the message) |
  | Log-in email | email | `username` | |
  | Log-in password | password | `current-password` | |
  | Forgot email | email | `email` | |
  | New password (reset) | password | `new-password` | |
  | Sign-up email code (only) | text | `one-time-code` | `inputmode="numeric"`, `pattern="[0-9]*"`, exactly `AUTH_EMAIL_CODE_LENGTH` digits (default 10; 6 and 8 tolerated), `maxlength="12"`, spaces and dashes stripped |
  | Authenticator code (enroll and challenge) | text | `one-time-code` | `inputmode="numeric"`, `pattern="[0-9]*"`, exactly 6 digits, `maxlength="7"`, spaces stripped, no auto-submit |

- **Password show/hide.** Button after the field, `aria-pressed`, name toggles ("Show password" / "Hide password"). Changing the type must not move the cursor or lose the text. A polite status says "Password shown" or "Password hidden". The state is not remembered between screens. Under `prefers-reduced-motion` nothing animates.
- **Targets.** Every control 44 x 44 px or more, including show/hide, links in the form ("Forgot password?" gets padding to 44 px), and the legal links. Never below 24 x 24 (2.5.8).
- **Focus order.** Follows reading order: top bar, Google, fields, field helpers (show/hide), Turnstile, primary button, secondary links. On a route change, focus moves to the new `h1` (tabindex -1) and the title updates; focus goes back to the trigger when a dialog closes. Sticky bars never cover the focused field (2.4.11): the form has `scroll-padding-bottom` for the keyboard and the safe-area inset.
- **Errors and status (4.1.3).**
  - Field errors: text under the field, linked by `aria-describedby`, `aria-invalid="true"`, focus to the first invalid field on submit. Not color alone: an icon and the words "Error:" are included for screen readers.
  - Form-level errors: one `role="alert"` block per submit (announced once; replaced, never stacked).
  - Statuses (email sent, resend ready, back online, password shown, logged out): `role="status"` / `aria-live="polite"`. The resend countdown is not announced every second.
  - Live regions exist in the page before they get text, so they are announced reliably on iOS.
- **Reduced motion.** `prefers-reduced-motion: reduce` turns off spring transitions, the shake on errors (there is none by default), the progress indicator rotation and page cross-fades. Replace them with static states and text.
- **Transparency and contrast.** Auth screens use solid surfaces for form fields. Glass is only for the top bar and button highlights, with the `prefers-reduced-transparency` and increased-contrast fallbacks. Text 4.5:1, field borders and focus ring 3:1, in light and dark.
- **Text size.** Works at 200 percent text and at 320 px width without horizontal scroll (1.4.4, 1.4.10). Check Spanish at 200 percent.
- **Language.** `lang` on `<html>` follows the app language. The email address and the code are `lang`-neutral and not read letter by letter.
- **Screen readers.** The Google button reads "Continue with Google". The `h1` is the first thing read after a route change. Test on VoiceOver (iPhone), TalkBack (Android) and keyboard only (desktop).

## 8. Console "not authorized" state (S8)

Two different situations, two different outcomes.

| Situation | What the person sees |
|---|---|
| Signed out, or the server says 401 | The normal Log in screen, with a plain line "Log in to continue." After logging in, back to where they were. The Agents page has no content before that. |
| Signed in but not `super_admin` (server says 403) | A full screen: `h1` "You don't have access to this page". One line: "If you think this is a mistake, write to support@cleanconnect.com." Primary action "Go to Home". |
| `super_admin` whose role was removed, or the session was revoked, while the page is open | The next console call fails (401 or 403). The page replaces its content with the matching screen above and drops what was on screen. No cached agent data is shown. |

Rules:
- The page **never says what it contains** (no "Agent Console", no list of agents) and **never names the role**. The same words work for a stranger and for a pro.
- Non-admins do not see an Agents entry anywhere (tab bar, Account). The screen is only for people who typed the address or followed a link.
- The decision is made by the server on every call. The screen is a courtesy, not the security control: a hidden screen proves nothing.
- Order for a real `super_admin`: Log in, then the authenticator step (4.11 the first time, 4.12 every time after; **required**, lead decision 3), then the console password gate (D8), then Agents. The authenticator screens are specified here; the D8 gate is Linus's and uses the same layout and rules.
- A `super_admin` at aal1 who calls the console is **not** shown the "not authorized" screen: they are sent to 4.12 (or 4.11 with no factor). The not-authorized screen is only for people who are not `super_admin`. Linus and Vera agree the guard's error code so the client can tell the two cases apart without showing the code.
- Accessibility: same as every error screen (focus on the `h1`, 44 px button, no auto-redirect).
- Keys: `auth.console.*`.

## 9. EN/ES string table

Conventions: placeholders in braces (`{email}`, `{seconds}`); the legal line uses `{terms}` and `{privacy}` as links. Sentence case. "Usted" for everyone. Spanish: neutral Latin American, with the vocabulary common in South Florida ("correo electrónico", "contraseña", "iniciar sesión"). Typographic quotes are not used in keys. The support address `support@cleanconnect.com` is written the same in both languages and is never translated. **Every ES string in this section and in section 10 is pending Maria's approval** (the ES column headers say so).

### 9.0 Spanish review gate (Maria)

**Maria personally reviews and approves every Spanish sign-in string before launch** (lead decision 8). No Spanish auth, email-template or help string ships until she has signed off on it. This is a release gate for the auth feature: Tessa's go/no-go lists it, and Piper does not merge `es.json` auth keys as final until the sign-off table below is filled. Machine translation and my own drafts are starting points only.

**What Maria reviews.** Section 9 (all subsections, including 9.12 authenticator strings), section 10 (email subjects and bodies, including 10.5 and 10.6), and any ES string added later under `auth.*`.

**Review checklist (Maria ticks each item per section).**
1. Meaning matches the English exactly. Nothing added, nothing softened (especially security and recovery wording).
2. Register is "usted" everywhere, with no "tú" or "vos" left over, and verbs agree.
3. Natural to a South Florida reader (Cuban, Colombian, Venezuelan, Puerto Rican, Mexican and other readers). No term that sounds foreign or Spain-only (for example "ordenador", "móvil", "vale"). Words used in the product are consistent: correo electrónico or correo, contraseña, iniciar sesión, cerrar sesión, enlace, código, aplicación de autenticación (authenticator app).
4. Tone is warm, calm and never blames the person. Errors say what to do next.
5. Accents, ¿ ¡, capitals and punctuation are correct. Buttons are verbs in the infinitive ("Crear cuenta", "Enviar enlace").
6. Numbers and units are right: 12 caracteres, 15 minutos, 5 minutos, 30 segundos, and the 6-digit authenticator code. (The email code length is never printed.)
7. Placeholders `{email}`, `{seconds}`, `{terms}`, `{privacy}` and template variables `{{ ... }}` are untouched and in a grammatical position.
8. Length fits: buttons wrap to two lines, nothing truncates at 200 percent text and 320 px. Maria flags any string that must be shortened.
9. Reads well aloud: a screen reader says it clearly, with no ambiguous abbreviations. The email address and the code are not translated.
10. Email templates: subject lines are clear in a crowded inbox, and the "not you" and security sentences are as firm as the English.

**Sign-off record** (to be filled by Maria; the lead keeps the final record in the release checklist).

| Block | ES strings | Status | Approved by | Date |
|---|---|---|---|---|
| 9.1 to 9.9 (sign-up, check email, log in, forgot and reset, Google, errors) | all | pending Maria's approval | | |
| 9.10 and 9.11 (log out, console, profile) | all | pending Maria's approval | | |
| 9.12 (authenticator, support address) | all | pending Maria's approval | | |
| 10.1 to 10.6 (email templates) | all | pending Maria's approval | | |

### 9.1 Common

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.common.email.label` | Email | Correo electrónico |
| `auth.common.password.label` | Password | Contraseña |
| `auth.common.password.show` | Show password | Mostrar contraseña |
| `auth.common.password.hide` | Hide password | Ocultar contraseña |
| `auth.common.password.shown` | Password shown | Contraseña visible |
| `auth.common.password.hidden` | Password hidden | Contraseña oculta |
| `auth.common.or` | or | o |
| `auth.common.back` | Back | Atrás |
| `auth.common.help` | Help | Ayuda |
| `auth.common.tryAgain` | Try again | Intentar de nuevo |
| `auth.common.continue` | Continue | Continuar |
| `auth.common.cancel` | Cancel | Cancelar |
| `auth.common.google` | Continue with Google | Continuar con Google |
| `auth.common.captcha.label` | Security check | Verificación de seguridad |
| `auth.common.backOnline` | You're back online. | Volvió la conexión. |

### 9.2 Sign up

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.signup.title` | Create your account | Cree su cuenta |
| `auth.signup.subtitle.booking` | Create an account to confirm and pay. Your price and time are saved. | Cree una cuenta para confirmar y pagar. Guardamos su precio y su horario. |
| `auth.signup.subtitle.default` | Book vetted cleaning pros in South Florida. | Reserve profesionales de limpieza verificados en el sur de Florida. |
| `auth.signup.submit` | Create account | Crear cuenta |
| `auth.signup.submitting` | Creating your account... | Creando su cuenta... |
| `auth.signup.hasAccount` | Already have an account? | ¿Ya tiene una cuenta? |
| `auth.signup.loginLink` | Log in | Iniciar sesión |
| `auth.signup.terms` | By creating an account, you agree to the {terms} and the {privacy}. | Al crear una cuenta, acepta los {terms} y la {privacy}. |
| `auth.signup.termsLink` | Terms of Service | Términos del servicio |
| `auth.signup.privacyLink` | Privacy Policy | Política de privacidad |

### 9.3 Password rules and field errors

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.password.hint` | At least 12 characters, with a lowercase letter, an uppercase letter and a number. | Mínimo 12 caracteres, con una minúscula, una mayúscula y un número. |
| `auth.password.rule.length` | 12 or more characters | 12 caracteres o más |
| `auth.password.rule.lower` | A lowercase letter | Una letra minúscula |
| `auth.password.rule.upper` | An uppercase letter | Una letra mayúscula |
| `auth.password.rule.digit` | A number | Un número |
| `auth.password.rule.met` | met | cumplido |
| `auth.password.rule.unmet` | not yet | falta |
| `auth.error.email.required` | Enter your email. | Escriba su correo electrónico. |
| `auth.error.email.invalid` | Enter a valid email, like name@example.com. | Escriba un correo válido, como nombre@ejemplo.com. |
| `auth.error.password.required` | Enter your password. | Escriba su contraseña. |
| `auth.error.password.rules` | Your password needs at least 12 characters, with a lowercase letter, an uppercase letter and a number. | Su contraseña necesita al menos 12 caracteres, con una minúscula, una mayúscula y un número. |
| `auth.error.samePassword` | Choose a password that is different from your current one. | Elija una contraseña distinta de la actual. |

### 9.4 Check your email

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.checkEmail.title` | Check your email | Revise su correo |
| `auth.checkEmail.body` | We sent a message to {email}. Open it and tap "Confirm email". | Enviamos un mensaje a {email}. Ábralo y toque «Confirmar correo». |
| `auth.checkEmail.codeHelp` | Or enter the code from the email. It works for 15 minutes. | O escriba el código que viene en el correo. Sirve por 15 minutos. |
| `auth.checkEmail.tip.standalone` | If you tap the link, it may open in your browser. Typing the code keeps you in this app and keeps your booking. | Si toca el enlace, puede abrirse en su navegador. Escribir el código le mantiene en esta app y conserva su reserva. |
| `auth.checkEmail.code.label` | Code from the email | Código del correo |
| `auth.checkEmail.code.invalid` | That code is not right or has expired. Codes work for 15 minutes. Check it or send a new one. | Ese código no es correcto o ya caducó. Los códigos sirven por 15 minutos. Revíselo o envíe uno nuevo. |
| `auth.checkEmail.code.locked` | Too many tries. Wait 5 minutes, then try again, or continue with Google. | Demasiados intentos. Espere 5 minutos e intente de nuevo, o continúe con Google. |
| `auth.checkEmail.submit` | Confirm email | Confirmar correo |
| `auth.checkEmail.resend` | Send again | Enviar de nuevo |
| `auth.checkEmail.resendWait` | Send again in {seconds} s | Enviar de nuevo en {seconds} s |
| `auth.checkEmail.resendAnnounce` | You can ask for another email in {seconds} seconds. | Podrá pedir otro correo en {seconds} segundos. |
| `auth.checkEmail.resendReady` | You can send the email again now. | Ya puede enviar el correo de nuevo. |
| `auth.checkEmail.sent` | We sent a new email to {email}. | Enviamos un correo nuevo a {email}. |
| `auth.checkEmail.noEmail` | No email yet? Check your spam folder. If you already have an account, log in or reset your password. Still stuck? Write to support@cleanconnect.com. | ¿No llegó? Revise la carpeta de correo no deseado. Si ya tiene una cuenta, inicie sesión o restablezca su contraseña. ¿Sigue sin poder? Escriba a support@cleanconnect.com. |
| `auth.checkEmail.wrongAddress` | Wrong address? Use a different email | ¿Correo equivocado? Use otro correo |
| `auth.resume.banner` | Did you confirm your email? Log in to continue your booking. | ¿Ya confirmó su correo? Inicie sesión para continuar con su reserva. |
| `auth.error.unconfirmed.title` | Please confirm your email first | Primero confirme su correo |
| `auth.error.unconfirmed.body` | We sent a message to {email}. | Enviamos un mensaje a {email}. |
| `auth.error.unconfirmed.resend` | Send the confirmation again | Enviar la confirmación de nuevo |

### 9.5 Confirmed, and the other-browser page

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.confirmed.title` | Email confirmed | Correo confirmado |
| `auth.confirmed.body` | You're signed in. | Ya inició sesión. |
| `auth.confirmed.continueBooking` | Continue booking | Continuar con la reserva |
| `auth.confirmed.goHome` | Go to Home | Ir al inicio |
| `auth.confirmed.otherBrowser.title` | Almost done | Casi listo |
| `auth.confirmed.otherBrowser.body` | If you just confirmed your email, you can now log in. To finish your saved booking: | Si acaba de confirmar su correo, ya puede iniciar sesión. Para terminar su reserva guardada: |
| `auth.confirmed.otherBrowser.step1` | Close this tab. | Cierre esta pestaña. |
| `auth.confirmed.otherBrowser.step2` | Open CleanConnect from your Home Screen. | Abra CleanConnect desde su pantalla de inicio. |
| `auth.confirmed.otherBrowser.step3` | Log in. | Inicie sesión. |
| `auth.confirmed.otherBrowser.loginHere` | Log in here instead | Iniciar sesión aquí |
| `auth.confirmed.otherBrowser.loginHereNote` | Your saved booking is in the app, not in this browser. | Su reserva guardada está en la app, no en este navegador. |

### 9.6 Log in

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.login.title` | Log in | Iniciar sesión |
| `auth.login.subtitle` | Welcome back. | Le damos la bienvenida. |
| `auth.login.submit` | Log in | Iniciar sesión |
| `auth.login.submitting` | Logging in... | Iniciando sesión... |
| `auth.login.forgot` | Forgot password? | ¿Olvidó su contraseña? |
| `auth.login.noAccount` | New to CleanConnect? | ¿Es su primera vez en CleanConnect? |
| `auth.login.signupLink` | Create account | Crear cuenta |
| `auth.error.credentials` | That email and password do not match. Check them or reset your password. | Ese correo y esa contraseña no coinciden. Revíselos o restablezca su contraseña. |
| `auth.error.weakPassword` | Your password no longer meets our rules. Please reset it to continue. | Su contraseña ya no cumple nuestras reglas. Restablézcala para continuar. |
| `auth.error.sessionEnded` | Your session ended. Log in again. | Su sesión terminó. Inicie sesión de nuevo. |

### 9.7 Forgot and reset

Removed with the reset code (Argus H3): the code field, its label and its button on Forgot. `auth.forgot.code.submit` is deleted. "Send again" on Forgot reuses `auth.checkEmail.resend`, `resendWait`, `resendAnnounce`, `resendReady` and `sent`.

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.forgot.title` | Forgot your password? | ¿Olvidó su contraseña? |
| `auth.forgot.body` | Enter your email and we'll send you a link to choose a new one. | Escriba su correo y le enviaremos un enlace para elegir una nueva. |
| `auth.forgot.submit` | Send reset link | Enviar enlace |
| `auth.forgot.sent.title` | Check your email | Revise su correo |
| `auth.forgot.sent.body` | If that email has an account, we sent a link to {email}. | Si ese correo tiene una cuenta, enviamos un enlace a {email}. |
| `auth.forgot.sameDevice` | Open the link on this same device and browser where you asked for it. It works once and expires in 15 minutes. | Abra el enlace en este mismo dispositivo y navegador donde lo pidió. Funciona una sola vez y caduca en 15 minutos. |
| `auth.forgot.iosNote` | On iPhone the link opens in Safari. That's fine. Choose your new password there, then come back to this app and log in. | En iPhone el enlace se abre en Safari. No hay problema. Elija allí su contraseña nueva, vuelva a esta app e inicie sesión. |
| `auth.forgot.back` | Back to log in | Volver a iniciar sesión |
| `auth.reset.title` | Choose a new password | Elija una contraseña nueva |
| `auth.reset.label` | New password | Contraseña nueva |
| `auth.reset.submit` | Save new password | Guardar contraseña nueva |
| `auth.reset.success.title` | Password updated | Contraseña actualizada |
| `auth.reset.success.body` | Your new password is saved. You're signed in. | Su contraseña nueva está guardada. Ya inició sesión. |
| `auth.reset.success.others` | We signed you out of your other devices. | Cerramos su sesión en sus otros dispositivos. |
| `auth.reset.browser.title` | Password updated | Contraseña actualizada |
| `auth.reset.browser.signedIn` | You're signed in on this browser. | Tiene la sesión iniciada en este navegador. |
| `auth.reset.browser.appIntro` | Using the CleanConnect app on your Home Screen? Log in there with your new password: | ¿Usa la app de CleanConnect en su pantalla de inicio? Inicie sesión allí con su contraseña nueva: |
| `auth.reset.browser.step1` | Open CleanConnect from your Home Screen. | Abra CleanConnect desde su pantalla de inicio. |
| `auth.reset.browser.step2` | Log in with your new password. | Inicie sesión con su contraseña nueva. |
| `auth.reset.browser.draftNote` | Your saved booking is in the app, not in this browser. | Su reserva guardada está en la app, no en este navegador. |
| `auth.reset.browser.continue` | Continue in this browser | Continuar en este navegador |
| `auth.resume.reset.banner` | Did you change your password? Log in with your new password. | ¿Ya cambió su contraseña? Inicie sesión con la contraseña nueva. |

### 9.8 Google, callback and links

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.google.redirecting` | Taking you to Google... | Lo llevamos a Google... |
| `auth.callback.title` | Signing you in... | Iniciando su sesión... |
| `auth.callback.status` | Finishing sign-in. This takes a few seconds. | Terminando el inicio de sesión. Toma unos segundos. |
| `auth.callback.slow` | This is taking longer than usual. | Está tardando más de lo normal. |
| `auth.error.googleCancelled` | You cancelled. You can try again or use your email. | Canceló el proceso. Puede intentar de nuevo o usar su correo. |
| `auth.error.googleFailed` | We couldn't sign you in with Google. Try again or use your email. | No pudimos iniciar su sesión con Google. Intente de nuevo o use su correo. |
| `auth.error.linkExpired.title` | This link has expired | Este enlace ha caducado |
| `auth.error.linkExpired.body` | Links work once and only for a short time. Some email apps open them early by mistake. Ask for a new one. | Los enlaces sirven una sola vez y por poco tiempo. Algunas apps de correo los abren antes por error. Pida uno nuevo. |
| `auth.error.linkExpired.action` | Send a new link | Enviar un enlace nuevo |
| `auth.error.sameDevice.title` | Open this link where you asked for it | Abra este enlace donde lo pidió |
| `auth.error.sameDevice` | This link only works on the device and browser where you asked for it. Open it there, or ask for a new link. | Este enlace solo funciona en el dispositivo y el navegador donde lo pidió. Ábralo allí o pida un enlace nuevo. |

### 9.9 Other errors and states

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.error.rateLimitedLogin` | Too many tries. Wait a few minutes, or reset your password. | Demasiados intentos. Espere unos minutos o restablezca su contraseña. |
| `auth.error.rateLimitedEmail` | We sent several emails already. Please wait a few minutes and try again. | Ya enviamos varios correos. Espere unos minutos e intente de nuevo. |
| `auth.error.captcha` | We couldn't complete the security check. Try again. | No pudimos completar la verificación de seguridad. Intente de nuevo. |
| `auth.error.captcha.blocked` | The security check didn't load. Check your connection or turn off content blockers for this page, then try again. Still stuck? Write to support@cleanconnect.com. | La verificación de seguridad no cargó. Revise su conexión o desactive los bloqueadores de contenido en esta página e intente de nuevo. ¿Sigue sin poder? Escriba a support@cleanconnect.com. |
| `auth.error.offline` | You're offline. Connect to the internet and try again. | Sin conexión. Conéctese a internet e intente de nuevo. |
| `auth.error.offline.draft` | Your booking details are saved. | Los datos de su reserva están guardados. |
| `auth.error.network` | We couldn't reach the server. Try again in a moment. | No pudimos conectar con el servidor. Intente de nuevo en un momento. |
| `auth.error.generic` | Something went wrong on our side. Try again. If it keeps happening, write to support@cleanconnect.com. | Algo salió mal de nuestro lado. Intente de nuevo. Si sigue pasando, escriba a support@cleanconnect.com. |
| `auth.help.contact` | Need help? Write to support@cleanconnect.com. | ¿Necesita ayuda? Escriba a support@cleanconnect.com. |

### 9.10 Log out and console

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.logout.action` | Log out | Cerrar sesión |
| `auth.logout.done` | You're logged out. | Cerró sesión. |
| `auth.logout.offline` | Logged out on this device. We'll finish ending your session when you're back online. | Cerró sesión en este dispositivo. Terminaremos de cerrarla cuando vuelva a tener conexión. |
| `auth.logoutAll.action` | Log out of all devices | Cerrar sesión en todos los dispositivos |
| `auth.logoutAll.title` | Log out everywhere? | ¿Cerrar sesión en todos lados? |
| `auth.logoutAll.body` | You'll need to log in again on every device, including this one. | Tendrá que iniciar sesión de nuevo en cada dispositivo, incluido este. |
| `auth.logoutAll.confirm` | Log out everywhere | Cerrar sesión en todos lados |
| `auth.logoutAll.offline` | Connect to the internet to log out of all devices. | Conéctese a internet para cerrar sesión en todos los dispositivos. |
| `auth.logoutAll.done` | You're logged out of all devices. | Cerró sesión en todos los dispositivos. |
| `auth.console.signin` | Log in to continue. | Inicie sesión para continuar. |
| `auth.console.denied.title` | You don't have access to this page | No tiene acceso a esta página |
| `auth.console.denied.body` | If you think this is a mistake, write to support@cleanconnect.com. | Si cree que es un error, escriba a support@cleanconnect.com. |
| `auth.console.denied.action` | Go to Home | Ir al inicio |

### 9.11 Profile (editable fields)

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.profile.title` | Your profile | Su perfil |
| `auth.profile.displayName.label` | Display name | Nombre para mostrar |
| `auth.profile.displayName.hint` | How we greet you. You can leave it empty. | Cómo le saludamos. Puede dejarlo vacío. |
| `auth.profile.locale.legend` | Language | Idioma |
| `auth.profile.locale.en` | English | English |
| `auth.profile.locale.es` | Español | Español |
| `auth.profile.save` | Save | Guardar |
| `auth.profile.saved` | Saved. | Guardado. |

Removed: any key for full name, phone or preferred language. None existed in the first draft.

### 9.12 Authenticator (super_admin) and help

The authenticator app is called "authenticator app" in EN and "app de autenticación" in ES. "Project lead" is "responsable del proyecto" in ES (Maria to confirm the term, checklist item 3). Strings stay in the first-person-free, calm register of the rest of the file.

| Key | EN | ES (pending Maria's approval) |
|---|---|---|
| `auth.mfa.common.codeLabel` | 6-digit code from your app | Código de 6 dígitos de su app |
| `auth.mfa.common.codeHint` | The code changes every 30 seconds. | El código cambia cada 30 segundos. |
| `auth.mfa.common.lost` | Lost your authenticator? Contact the project lead. | ¿Perdió su autenticador? Comuníquese con el responsable del proyecto. |
| `auth.mfa.enroll.title` | Set up your authenticator | Configure su autenticador |
| `auth.mfa.enroll.intro` | The console needs a code from an authenticator app, as well as your password. | La consola necesita un código de una app de autenticación, además de su contraseña. |
| `auth.mfa.enroll.loading` | Preparing your code... | Preparando su código... |
| `auth.mfa.enroll.step1.title` | Step 1. Add CleanConnect to your app | Paso 1. Agregue CleanConnect a su app |
| `auth.mfa.enroll.step1.body` | Scan this code with your authenticator app. | Escanee este código con su app de autenticación. |
| `auth.mfa.enroll.qr.alt` | QR code for your authenticator app. If you can't scan it, use the key below. | Código QR para su app de autenticación. Si no puede escanearlo, use la clave de abajo. |
| `auth.mfa.enroll.key.intro` | Can't scan the code? Enter this key in your app: | ¿No puede escanear el código? Escriba esta clave en su app: |
| `auth.mfa.enroll.key.copy` | Copy key | Copiar clave |
| `auth.mfa.enroll.key.copied` | Key copied. | Clave copiada. |
| `auth.mfa.enroll.openApp` | Open in your authenticator app | Abrir en su app de autenticación |
| `auth.mfa.enroll.step2.title` | Step 2. Enter the code | Paso 2. Escriba el código |
| `auth.mfa.enroll.recovery` | If you lose your authenticator, there is no automatic reset. Contact the project lead, who can remove it so you can set up a new one. | Si pierde su autenticador, no hay un restablecimiento automático. Comuníquese con el responsable del proyecto, quien puede quitarlo para que usted configure uno nuevo. |
| `auth.mfa.enroll.submit` | Turn on and continue | Activar y continuar |
| `auth.mfa.enroll.done` | Authenticator is on. | El autenticador está activado. |
| `auth.mfa.challenge.title` | Enter your authenticator code | Escriba el código de su autenticador |
| `auth.mfa.challenge.body` | Open your authenticator app and enter the 6-digit code for CleanConnect. | Abra su app de autenticación y escriba el código de 6 dígitos de CleanConnect. |
| `auth.mfa.challenge.submit` | Verify | Verificar |
| `auth.mfa.challenge.submitting` | Verifying... | Verificando... |
| `auth.mfa.error.invalid` | That code isn't right. Codes change every 30 seconds. Wait for a new one and try again. | Ese código no es correcto. Los códigos cambian cada 30 segundos. Espere uno nuevo e intente de nuevo. |
| `auth.mfa.error.clock` | Still not working? Check that your phone's date and time are set automatically. | ¿Sigue sin funcionar? Revise que la fecha y la hora de su teléfono estén en modo automático. |
| `auth.mfa.error.expired` | That code has expired. Enter the new code from your app. | Ese código ya caducó. Escriba el código nuevo de su app. |
| `auth.mfa.error.rateLimited` | Too many tries. Wait a few minutes, then try again. | Demasiados intentos. Espere unos minutos e intente de nuevo. |
| `auth.mfa.error.setupFailed` | We couldn't start the setup. Try again. | No pudimos iniciar la configuración. Intente de nuevo. |

`auth.mfa.challenge` reuses `auth.logout.action` ("Log out") for its text button, `auth.common.help` and `auth.error.offline`. The "Contact the project lead" line deliberately has no email address: the lead is reached outside the app (decision 3), and the support mailbox is for customers.

## 10. Email templates (for Vera to wire in Supabase)

These are **not** in `src/i18n`; they are pasted into Supabase Authentication > Email Templates. They need custom SMTP before real users (Argus F3).

**Language.** Supabase has one template per email type for the whole project, not one per language. The app passes the language when the person signs up (`options.data.locale` = `en` or `es`, stored in the user's metadata, copied to `profiles.locale` by the signup trigger if Vera agrees, used only to choose a language and never for access). Vera should test whether the Go template can switch on `{{ .Data.lang }}`. If it can: show the person's language first. If it cannot, or the value is missing, **send both languages in one email, Spanish below English**, with the bilingual subject. Both fallbacks are written out below so Vera can choose without asking.

**Variables.** `{{ .ConfirmationURL }}` is the link (the button and the plain link). `{{ .Token }}` is the sign-up code and is used **only in the confirm-email template** (the length is set on the server, `mailer_otp_length=10`, so the code is 10 digits; the copy never says how many digits). Both expire in **15 minutes** (`mailer_otp_exp=900`, N1). Every template ends with the support line `support@cleanconnect.com` (the address is plain text and also a `mailto:` link, the same in EN and ES). **The reset template contains no `{{ .Token }}`** (it hides the code from the UI; the server controls in 4.5 are what stop guessing, Argus N1). The two notification emails use `{{ .Email }}`, `{{ .SiteURL }}` and, for the linked method, `{{ .Provider }}`.

**Layout (both emails).** Short heading, one sentence, one button, (confirm email only) the code on its own line in large text, the plain link under the button, one sentence about expiry, one sentence "if you didn't ask". Plain table layout, system font, button 44 px high or more, contrast 4.5:1 or better, `lang` attribute on each language block. Always include a plain-text version.

### 10.1 Confirm your email

| Part | EN | ES (pending Maria's approval) |
|---|---|---|
| Subject | Confirm your email for CleanConnect | Confirme su correo para CleanConnect |
| Subject, bilingual fallback | Confirm your email · Confirme su correo | (same) |
| Heading | Confirm your email | Confirme su correo |
| Body | Hi! Tap the button to confirm your email and finish creating your CleanConnect account. | ¡Hola! Toque el botón para confirmar su correo y terminar de crear su cuenta de CleanConnect. |
| Button | Confirm email | Confirmar correo |
| Code line | Or enter this code in the app: | O escriba este código en la app: |
| Code | `{{ .Token }}` | `{{ .Token }}` |
| Expiry | The button and the code work once and expire in 15 minutes. | El botón y el código funcionan una sola vez y caducan en 15 minutos. |
| Link fallback | If the button doesn't work, copy this link into your browser: `{{ .ConfirmationURL }}` | Si el botón no funciona, copie este enlace en su navegador: `{{ .ConfirmationURL }}` |
| Not you | If you didn't ask for this, you can ignore this email. Nothing will happen. | Si usted no lo pidió, puede ignorar este correo. No pasará nada. |
| Help | Need help? Write to support@cleanconnect.com. | ¿Necesita ayuda? Escriba a support@cleanconnect.com. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

### 10.2 Reset your password

| Part | EN | ES (pending Maria's approval) |
|---|---|---|
| Subject | Reset your CleanConnect password | Restablezca su contraseña de CleanConnect |
| Subject, bilingual fallback | Reset your password · Restablezca su contraseña | (same) |
| Heading | Reset your password | Restablezca su contraseña |
| Body | We got a request to reset your password. Tap the button to choose a new one. | Recibimos una solicitud para restablecer su contraseña. Toque el botón para elegir una nueva. |
| Button | Choose a new password | Elegir una contraseña nueva |
| Same device | Open the button on the same phone or computer, and the same browser, where you asked for the reset. | Abra el botón en el mismo teléfono o computadora, y en el mismo navegador, donde pidió el cambio. |
| iPhone note | On iPhone the link opens in Safari. Choose your new password there, then log in again in the CleanConnect app. | En iPhone el enlace se abre en Safari. Elija allí su contraseña nueva y luego inicie sesión de nuevo en la app de CleanConnect. |
| Expiry | The button works once and expires in 15 minutes. | El botón funciona una sola vez y caduca en 15 minutos. |
| Link fallback | If the button doesn't work, copy this link into your browser: `{{ .ConfirmationURL }}` | Si el botón no funciona, copie este enlace en su navegador: `{{ .ConfirmationURL }}` |
| Not you | If you didn't ask for this, ignore this email. Your password stays the same. | Si usted no lo pidió, ignore este correo. Su contraseña seguirá igual. |
| Help | Need help? Write to support@cleanconnect.com. | ¿Necesita ayuda? Escriba a support@cleanconnect.com. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

**This email has no code.** Do not add `{{ .Token }}` back (the code is still accepted by the server, so keep it out of the email and rely on the server controls in 4.5, Argus N1).

Notes:
- The reset email is also sent for a Google-only account if Supabase sends one; the app screen says the same neutral thing either way (4.5). For an address with no account nothing is sent, and the screen is identical.
- Never put the person's name, address or booking in an email subject or body (no data to leak).

### 10.3 Password changed (security notification, turned on)

Sent by Supabase after any password change, including a reset. Template type: "Password changed". No link to click (a link in a security email trains people to click), no code. It points to the Forgot page as plain text for the "not me" case.

| Part | EN | ES (pending Maria's approval) |
|---|---|---|
| Subject | Your CleanConnect password was changed | Se cambió su contraseña de CleanConnect |
| Subject, bilingual fallback | Your password was changed · Se cambió su contraseña | (same) |
| Heading | Your password was changed | Se cambió su contraseña |
| Body | The password for {{ .Email }} was just changed. If you did this, you don't need to do anything. | La contraseña de {{ .Email }} se acaba de cambiar. Si fue usted, no necesita hacer nada. |
| Not you | If you didn't do this, reset your password now at {{ .SiteURL }}/auth/forgot, then write to support@cleanconnect.com. | Si no fue usted, restablezca su contraseña ahora en {{ .SiteURL }}/auth/forgot y luego escriba a support@cleanconnect.com. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

### 10.4 New sign-in method linked (security notification, turned on)

Sent when Google (or another method) is linked to an existing account, for example when someone signs in with Google using the same email as a password account. Template type: "Sign-in method linked". `{{ .Provider }}` is the raw provider name (probably `google`); Vera checks how it renders and, if needed, writes the template so it shows "Google".

| Part | EN | ES (pending Maria's approval) |
|---|---|---|
| Subject | A new way to sign in was added to your CleanConnect account | Se agregó una forma nueva de iniciar sesión en su cuenta de CleanConnect |
| Subject, bilingual fallback | New sign-in method added · Nueva forma de iniciar sesión | (same) |
| Heading | A new sign-in method was added | Se agregó una forma nueva de iniciar sesión |
| Body | Your {{ .Provider }} account can now be used to sign in to CleanConnect with {{ .Email }}. If you did this, you don't need to do anything. | Ahora puede usar su cuenta de {{ .Provider }} para iniciar sesión en CleanConnect con {{ .Email }}. Si fue usted, no necesita hacer nada. |
| Not you | If you didn't do this, reset your password now at {{ .SiteURL }}/auth/forgot, then write to support@cleanconnect.com. | Si no fue usted, restablezca su contraseña ahora en {{ .SiteURL }}/auth/forgot y luego escriba a support@cleanconnect.com. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

Both notifications: plain-text version included, `lang` attribute on each language block, no names, addresses or bookings. The support address is `support@cleanconnect.com` (lead decision 7; the mailbox is created and configured before launch, gap 8). Both are enabled in the dashboard (`mailer_notifications_password_changed_enabled`, `mailer_notifications_identity_linked_enabled`); Vera confirms.

### 10.5 Change of email address

Supabase sends this when an address on an account is changed. The app has no "change email" screen today (the profile edits only `display_name` and `locale`, 4.10), but the template must still be correct in case the project turns the feature on or the lead changes an address, so no default Supabase English text goes out. Template type: "Change email address". It is sent to the address that must confirm; `{{ .NewEmail }}` is the new address. Vera confirms the variable names and whether "secure email change" sends one message to each address; if it does, the same template is used for both.

| Part | EN | ES (pending Maria's approval) |
|---|---|---|
| Subject | Confirm your new email for CleanConnect | Confirme su nuevo correo para CleanConnect |
| Subject, bilingual fallback | Confirm your new email · Confirme su nuevo correo | (same) |
| Heading | Confirm your new email | Confirme su nuevo correo |
| Body | We got a request to change your CleanConnect email from {{ .Email }} to {{ .NewEmail }}. Tap the button to confirm the change. | Recibimos una solicitud para cambiar su correo de CleanConnect de {{ .Email }} a {{ .NewEmail }}. Toque el botón para confirmar el cambio. |
| Button | Confirm the change | Confirmar el cambio |
| Expiry | The button works once and expires in 15 minutes. | El botón funciona una sola vez y caduca en 15 minutos. |
| Link fallback | If the button doesn't work, copy this link into your browser: `{{ .ConfirmationURL }}` | Si el botón no funciona, copie este enlace en su navegador: `{{ .ConfirmationURL }}` |
| Not you | If you didn't ask for this, don't tap the button. Your email stays the same. Write to support@cleanconnect.com so we can check your account. | Si usted no lo pidió, no toque el botón. Su correo seguirá igual. Escriba a support@cleanconnect.com para que revisemos su cuenta. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

This email has no `{{ .Token }}` (no code, same reasoning as reset).

### 10.6 Authenticator added or removed (security notification, super_admin)

When a `super_admin` turns on or removes an authenticator, the account owner should hear about it, because a silent change is how a takeover hides. Supabase has security notifications for MFA factor changes; **Vera confirms the exact template types and variable names in the official docs and whether they are on the Free plan** (gap 12). If they are not available, the app does not send this email and the lead reviews factor changes in the audit log instead. No link, no code.

| Part | EN | ES (pending Maria's approval) |
|---|---|---|
| Subject (added) | An authenticator was added to your CleanConnect account | Se agregó un autenticador a su cuenta de CleanConnect |
| Subject (removed) | An authenticator was removed from your CleanConnect account | Se quitó un autenticador de su cuenta de CleanConnect |
| Subject, bilingual fallback | Authenticator change · Cambio de autenticador | (same) |
| Heading (added) | An authenticator was added | Se agregó un autenticador |
| Heading (removed) | An authenticator was removed | Se quitó un autenticador |
| Body (added) | An authenticator app was just added to the account for {{ .Email }}. If you did this, you don't need to do anything. | Se acaba de agregar una app de autenticación a la cuenta de {{ .Email }}. Si fue usted, no necesita hacer nada. |
| Body (removed) | An authenticator app was just removed from the account for {{ .Email }}. If the project lead did this at your request, you don't need to do anything. | Se acaba de quitar una app de autenticación de la cuenta de {{ .Email }}. Si el responsable del proyecto lo hizo a petición suya, no necesita hacer nada. |
| Not you | If you didn't expect this, contact the project lead right away and reset your password at {{ .SiteURL }}/auth/forgot. | Si no lo esperaba, comuníquese de inmediato con el responsable del proyecto y restablezca su contraseña en {{ .SiteURL }}/auth/forgot. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

## 11. Test notes for qa-engineer (Playwright, iPhone, Pixel, desktop; EN and ES; axe)

Every screen in section 4 gets an axe run (fail on serious or critical) and a keyboard-only pass. Mock Supabase and Turnstile; no real calls in CI.

- Neutral messages: sign-up with a new and an existing email show the same screen and the same text; forgot-password shows the same text for an existing, a missing and a Google-only email.
- Wrong password and unknown email show the same text; password cleared, email kept, focus on the password field.
- `email_not_confirmed` with the right password shows the confirm screen; with the wrong password shows the generic message.
- Resend: disabled for 60 s, one polite announcement at start and at the end (not every second).
- Sign-up code entry: paste works; `autocomplete="one-time-code"` present; wrong code keeps the field and shows the message; the field accepts exactly `AUTH_EMAIL_CODE_LENGTH` digits, default 10 (`maxlength="12"`; a pasted 10-digit code with spaces and dashes is accepted; 9 and 11 digits show `auth.checkEmail.code.invalid` without a server call; run the 6 and 8 settings once to prove the tolerance, and assert that an unsupported setting such as 7 is rejected at build or startup); the copy never prints the digit count (grep EN and ES for a digit followed by "dígitos" or "digits" on these screens); the help line says 15 minutes; the only call made is `verifyOtp` with `type: 'signup'` (assert the request body); after 10 wrong codes the rate-limited state shows, the field is disabled and the counter survives a reload; resend shows Turnstile and the 60 s cooldown.
- Forgot: the screen after submit has **no code field** and shows the same-device notice (and the iPhone note in standalone); the reset email template has no `{{ .Token }}` (test the pasted template text). Server settings (Vera, manual check in the dashboard or the Management API, recorded in the release checklist, for the live and the preview project): `mailer_otp_length=10`, `mailer_otp_exp=900`, `rate_limit_verify` 10 per 5 minutes per IP; the reset flow still cannot be completed by a code from the UI.
- Reset: the link goes to exactly `/auth/reset` with no extra query from us; the page response has `Referrer-Policy: no-referrer`; the address bar is cleaned after the exchange; success in a browser tab shows 4.6a, in standalone shows the plain success; with `pendingReset` set, a `visibilitychange` shows Log in with the reset banner.
- `next`: stored in `sessionStorage`, absent from every `redirectTo` / `emailRedirectTo` and from every auth URL.
- Profile: only `display_name` and `locale` can be edited; no `full_name`, `phone` or `preferred_lang` field or string anywhere.
- Callback: slow state after 8 s; cancel returns to the form with the cancel message; no loop.
- Reset: `/auth/reset` with no recovery session shows the expired screen; success calls `signOut({scope:'others'})`; Log out calls `scope:'local'`; Log out of all calls `scope:'global'`.
- Offline: each form shows the offline notice, keeps entries, disables submit with an explanation and recovers on reconnect.
- Console: signed out goes to log in; signed in as `user`, `pro` and `host` shows the not-authorized screen with no console data in the DOM or network responses; a role removed mid-session ends the page on the next call.
- iOS fallback: with `pendingConfirmation` set, a `visibilitychange` shows Log in with the banner and the draft is intact; the other-browser page shows the 3 steps.
- Accessibility: 200 percent text and 320 px width (EN and ES); reduced motion; reduced transparency; dark mode contrast; 44 px targets; focus not hidden by the keyboard.
- Strings: every key exists in both `en.json` and `es.json`; no string with an unresolved `{placeholder}`; ES layouts do not truncate.
- Password 12: 11 characters fails with `auth.error.password.rules`; 12 characters with a lowercase letter, an uppercase letter and a digit passes; each missing class fails; the hint, the checklist and the error say 12 in EN and ES (grep both catalogs for a stray "8"); a password of 12 or more characters pastes and is accepted.
- Support address: `support@cleanconnect.com` appears in the confirm, reset, email-change and security email templates (pasted template text), in `auth.help.contact`, `auth.error.generic`, `auth.error.captcha.blocked`, `auth.checkEmail.noEmail` and `auth.console.denied.body`, identical in EN and ES; no other address appears anywhere.
- Authenticator enroll (4.11, mocked `mfa.*`): the QR image has the alt text and no secret in it; the manual key is real text and the Copy key button announces "Key copied."; the code field has `autocomplete="one-time-code"`, `inputmode="numeric"`, accepts paste and strips spaces; the button enables only at 6 digits and there is no auto-submit; wrong code shows `auth.mfa.error.invalid` and keeps the QR and key unchanged; expired shows `auth.mfa.error.expired`; 429 disables the field and button with the calm message; the recovery note is on screen before the button; a left-over unverified factor is unenrolled before a new enroll; the page is `no-store` and `no-referrer`; the secret appears in no URL, storage, log or network request other than the enroll response.
- Authenticator challenge (4.12): a `super_admin` at aal1 is sent to 4.12 right after Log in and cannot reach Agents or the console gate by typing the URL; after a correct code the session is aal2 and the person reaches the gate then Agents; a `super_admin` with no factor sees 4.11; three wrong codes in a row add the clock hint; the "Lost your authenticator? Contact the project lead." line is present and has no email link; there is no "skip" or "remember this device"; a non-`super_admin` never sees 4.11 or 4.12 and still gets the not-authorized screen. Function side (Vitest): a `super_admin` JWT at aal1 gets 403 with the "verify your authenticator" code; at aal2 it passes; Linus and Vera own those tests.
- Spanish gate: a test or release-checklist item fails the auth release if any ES `auth.*` string or template lacks Maria's recorded approval (9.0 sign-off table). The ES strings are still testable for layout meanwhile.

## 12. Hand-off

**pwa-mobile-expert (Piper)**
1. Build the screens in section 4 with the routes, `autocomplete` tokens and live-region rules in sections 4 and 7. Auth code goes under `src/auth/` (Argus decision 1).
2. Implement the iOS proposal (section 6): the sign-up code-first path in standalone mode, `pendingConfirmation` and `pendingReset` (email only, 24 h each), the visibility-change route to Log in with the banner, and the local draft `cc.draft.v1` (quote fields only, no personal data, `navigator.storage.persist()` where available).
3. Verify on a real iPhone (current iOS): that the email link opens Safari and not the installed app; that Safari and the app do not share storage; that a full-page Google redirect returns into the installed app with its storage intact; that the password manager and the Mail "code" suggestion fill the fields; that a reset requested in the installed app can or cannot be finished in Safari (6.4).
4. Keep "next" out of URLs; accept internal paths only. `Referrer-Policy: no-referrer` and `replaceState` on `/auth/*`. Private pages are not cached after log out.
5. Add the Turnstile widget in managed mode with the "Security check" label, and check it with VoiceOver and TalkBack.
6. Add the Spanish layout checks at 200 percent text.

**supabase-auth-engineer (Vera)**
1. Paste the templates in section 10 (subject and body, EN, ES and the bilingual fallback), including the two security notifications (10.3, 10.4), and turn those two notifications on. The reset template must not contain `{{ .Token }}`. Check whether `{{ .Data.locale }}` works for the language switch and how `{{ .Provider }}` renders. Set Email OTP expiration to **900 s (15 minutes)** and confirm the sign-up code and link share it. Set **email OTP length to 10** and limit **`/verify` to 10 per 5 minutes per IP** (lead-approved N1 for live and preview; Argus N1, docs/06-security.md section 6); these are what stop brute force of a recovery code, because the server still accepts one. Confirm the final length so Piper sets `AUTH_EMAIL_CODE_LENGTH` to match (default 10; the UI tolerates 6, 8 or 10). Also paste the support address into every template (sections 10.1 to 10.6) and add the two new templates (10.5 email change, 10.6 authenticator notices if available).
2. Confirm and report: that `verifyOtp` with `type: 'signup'` creates a session in the installed app, and that the recovery link works only through the PKCE exchange; whether a reset link requested in the installed app can finish in Safari at all (section 6.4); that the email is confirmed on the server when the link is opened even when the code exchange fails in another browser; the exact errors for wrong code, expired code, used link, no verifier, unconfirmed email and weak password; that `email_not_confirmed` is returned only after a correct password.
3. Confirm that CAPTCHA (Turnstile) covers sign-up, password sign-in, reset request and also **resend**, and that the server (not only the app) enforces the limit of 10 failed sign-up code attempts, or tell us what an attacker can still do without it.
4. Set the password rule to 12 characters with lowercase, uppercase and digit (lead decision 6); confirm the `weak_password` response so the UI can send people to reset.
5. Decide how an offline log out retries the server-side revoke; confirm `signOut` scopes (`local`, `global`, `others`).
6. Design the `booking_drafts` table (owner-only RLS, 7-day expiry, removed at payment) for section 6.2 C.
7. Pass `options.data.locale` at sign-up (language only; the signup trigger must keep ignoring metadata for the role, and may copy it to `profiles.locale`). Confirm that `display_name` and `locale` are the only columns users can update (column grants).
8. Check Google and password identity linking and tell us what the person sees (S5).
9. **Authenticator for `super_admin` (lead decision 3):** with Linus, make the guard require aal2 on every console route and return a distinct 403 code ("verify your authenticator") for aal1 and for no enrolled factor, so the client can route to 4.12 or 4.11 without showing a code. Confirm: the enrollment calls (`mfa.enroll`, `challenge`, `verify`) work with the publishable key under RLS and need no secret key (D6); a `super_admin` with no factor can still enroll at aal1 while one who already has a factor cannot add a second without aal2; the error codes in section 5 (`mfa_verification_failed`, `mfa_challenge_expired`, `over_request_rate_limit`, `insufficient_aal`, `too_many_enrolled_mfa_factors`) and the verification rate limit for MFA; how an existing aal2 session behaves after the lead removes the factor (the docs call the JWT stale), and whether removing the factor should also revoke that person's sessions. Write and test the **SQL unenroll runbook** for the lead (run as the database owner in the SQL editor, never `service_role`), and the audit log entry for it.
10. Check whether Supabase offers factor-added and factor-removed security notifications on the Free plan and the exact template variables (10.6).

**qa-engineer (Tessa)**
1. Turn section 11 and Marco's Gherkin (S1 to S8) into Playwright tests for iPhone, Pixel and desktop, in EN and ES, with axe.
2. Add the unit tests for the safe-"next" check (internal paths only) and the code-field normalization (spaces and dashes stripped) and the length check (exactly the configured length; 10 by default; 6 and 8 accepted as settings; others rejected).
3. Add the iOS fallback test with the `visibilitychange` event and a stubbed standalone display mode.
4. Report the real-device checks (VoiceOver, TalkBack, the Turnstile widget, the Mail code autofill) as manual items with an owner and date.

**Needs from others (route through the orchestrator)**
- **Marco:** the 12-character rule is **decided by the lead** (no longer a question); update S1 and S4 to say 12 with the composition rule. Still open for Marco: the single password field, "usted", the sign-up code (and the link-only reset), and the `display_name` / `locale` profile; answer the legal-line question (a text-only notice is proposed instead of a checkbox). Note that the sign-up code is now 10 digits and valid for 15 minutes, and that support is `support@cleanconnect.com`.
- **Argus:** confirm the revised reset (link only, no code), the sign-up code conditions as written in 4.2 (verifyOtp type `signup` only, copy without a digit count and a field that accepts exactly the configured length, default 10, 15 minutes, Turnstile on resend, rate-limited state after 10 failures), the two notification emails (10.3, 10.4), the sign-out copy, and the neutral wording of the unconfirmed screen.
- **Sable:** auth screen visuals, Google button per Google's branding rules, the 44 px targets and focus ring.
- **Linus (with Vera):** the TOTP screens are now specified here (4.11, 4.12); build the guard side (aal2 required, distinct 403 code) and the console-password gate (D8) after them, using the same rules as section 8.
- **Piper:** set `AUTH_EMAIL_CODE_LENGTH` (default 10, tolerated 6, 8, 10) and validate it at build; build 4.11 and 4.12 (QR as an `<img>` from the enroll SVG data URL with the alt text, manual key, `otpauth:` link, one-time-code field, no-store and no-referrer headers); keep the ES auth strings flagged "pending Maria's approval" until the sign-off table (9.0) is filled.
- **Tessa:** add the Spanish sign-off and the authenticator, password-12 and support-address checks (section 11) to the go/no-go.
- **The lead:** (1) create and configure the `support@cleanconnect.com` mailbox before launch; (2) own the SQL unenroll recovery for a lost authenticator (the runbook is Vera's); (3) who owns the Google Cloud project and a verified consent screen; (4) make sure **Maria** reviews and approves every Spanish string in sections 9 and 10 using the checklist in 9.0 (release gate).

## 13. Sources and gaps

- Apple HIG (entering data, text fields, writing, accessibility, alerts, feedback, onboarding, loading): see `knowledge/ux-designer-apple-hig/docs/hig-forms-writing-accessibility.md` and `hig-navigation-sheets-feedback.md` for links.
- WCAG 2.2 (2.4.11, 2.5.7, 2.5.8, 3.2.6, 3.3.7, 3.3.8, 4.1.3): https://www.w3.org/TR/WCAG22/
- Supabase PKCE flow (5-minute single-use code): https://supabase.com/docs/guides/auth/sessions/pkce-flow (raw fetched 2026-12-08: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/sessions/pkce-flow.mdx)
- Supabase email templates (`{{ .Token }}` one-time code, `{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .SiteURL }}`, `{{ .Provider }}` for the notification templates, `{{ .RedirectTo }}`, link scanners using up the link, OTP alternative): https://supabase.com/docs/guides/auth/auth-email-templates (raw fetched 2026-12-08: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-email-templates.mdx)
- Security rules: `docs/06-security.md` sections 4 to 10 and 16. Requirements: `docs/specs/auth-requirements.md`.

Gaps (not verified here, so they are assumptions or tasks):
1. Supabase error code names in section 5 are from memory of the Auth error list; Vera checks them against the official list.
2. Whether `{{ .Data.locale }}` is available in the subject and body templates; whether one template can switch language.
3. Whether the email is confirmed on the server when the link is opened in a browser without the PKCE verifier, and which `verifyOtp` types create the session. Both are assumptions in section 6.
4. That iOS opens email links in Safari rather than in the installed app, and that a Google full-page redirect returns to the installed app with its storage; both need a real-device test.
5. Google's button branding rules (developers.google.com is blocked here).
6. Turnstile's accessibility with VoiceOver and TalkBack in managed mode; Cloudflare's interactive check was not tested.
7. The Spanish copy has not had Maria's review. **All ES strings are pending Maria's approval** (release gate, 9.0). "Responsable del proyecto" for "project lead" and "app de autenticación" for "authenticator app" are my choices and need her confirmation.
8. The support address is decided (`support@cleanconnect.com`), but the mailbox does not exist yet; it must be created and configured before launch (lead decision 7), or the strings and templates point to nothing.
9. Whether a reset requested in the installed iPhone app can finish in Safari (6.4); the iPhone note on Forgot depends on the answer.
10. The three N1 server controls (`mailer_otp_length=10`, `mailer_otp_exp=900`, `rate_limit_verify` 10 per 5 minutes per IP) are approved by the lead for live and preview. Still to verify against the official docs before implementation (the lead asked for this): that each is available on the Free plan and in the Dashboard (else the Management API, `PATCH /v1/projects/{ref}/config/auth`), and whether the 10-attempt sign-up limit is enforced on the server and not only by the app counter.
11. TOTP behavior is checked against Supabase's "Multi-Factor Authentication (TOTP)" guide (read 2026-12-08, raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-mfa/totp.mdx): TOTP MFA is free on all projects; the QR code comes back as an SVG for an `<img>` data URL, with the secret in plain text for manual entry; enroll, then challenge, then verify; `getAuthenticatorAssuranceLevel()` returns `aal1`/`aal2` current and next level; each code is valid for one 30-second interval with one interval of clock skew. The error code names `mfa_verification_failed`, `mfa_challenge_expired`, `insufficient_aal`, `too_many_enrolled_mfa_factors` and `over_request_rate_limit` match the official list (https://supabase.com/docs/guides/auth/debugging/error-codes). Not verified: the exact MFA verification rate limit, the `otpauth:` URI field name on the enroll response, behavior of an aal2 JWT after the factor is removed, and the SQL unenroll statement (Vera).
12. Whether Supabase sends security notifications when an MFA factor is added or removed, on the Free plan, and with which variables (10.6).
