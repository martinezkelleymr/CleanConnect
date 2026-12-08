# Auth flow: screens, states, accessibility and EN/ES strings

> Owner: ux-designer-apple-hig (Wren). Date: 2026-12-08. Status: draft for the project lead. Revised after Argus's security review (H3: no recovery code; sign-up code approved with conditions).
> Inputs: `docs/specs/auth-requirements.md` (Marco, stories S1 to S8), `docs/06-security.md` (Argus), decisions D6, D7, D8 (wave context), `knowledge/ux-designer-apple-hig/`.
> Visual styling is Sable's. Build is Piper's (front end) and Vera's (`supabase-auth-engineer`, Supabase settings, templates and role checks). Strings below become `src/i18n/en.json` and `src/i18n/es.json` with these exact keys.

## 0. Decisions in this spec (read first)

1. **Password rule is 12 characters, with a lowercase letter, an uppercase letter and a digit** (Argus, `docs/06-security.md` section 5). Marco's S1/S4 say "8 characters" and his copy notes say "no composition rules". Argus's rule wins because the Free plan has no leaked-password check. Marco should update S1 and S4.
2. **One password field, with show/hide, on sign-up and reset** (no "type it twice"). Marco's S4 says "twice". The show/hide toggle and password managers cover typos, and a second field adds effort (WCAG 3.3.8 spirit). Needs Marco's and Argus's OK.
3. **"Log out" ends this device only. "Log out of all devices" is a separate row in Account** with a confirmation. No choice dialog on the normal log-out path (Argus section 10: `scope: 'local'` for the button, `scope: 'global'` in settings, `scope: 'others'` after a reset).
4. **Sign-up confirmation has a code as well as a link. Password reset is link-only.** The confirm-email message carries a code (`{{ .Token }}`) next to the button, so a person on an installed iPhone app can finish sign-up without leaving the app (section 6). The reset email has **no code** and the reset screen has no code field. This is a UI choice only: the server still accepts a recovery code at `POST /auth/v1/verify` and returns a session even when no template shows it (Argus N1), and CAPTCHA does not cover `/verify`. The real controls are server settings (4.5, docs/06-security.md section 6): email OTP length 10, expiry 900 s or less, `/verify` limited to 10 per 5 minutes per IP. Argus's conditions for the sign-up code: the code form calls only `verifyOtp({ email, token, type: 'signup' })`; the field and copy do not assume a length (6, 8 or 10 digits; we expect 10); the code expires in 15 minutes or less; Turnstile protects resend; after 10 failed attempts the screen shows the rate-limited state.
5. **"Usted" everywhere in auth copy** (bilingual-content skill). Marco's examples use "tu" ("Revisa tu correo"); this spec uses "Revise su correo". Native-speaker review is still required before release.
6. **Google is a secondary-styled button placed first; the filled primary button is "Create account" / "Log in".** One primary action per screen, and Google stays prominent (Marco: highest mobile conversion; Argus: moves users off passwords).
7. **No account names, roles or "you already have an account" hints anywhere** (Argus F16). Customers never see the words "user" or "pro" as a role.
8. **Reset is a PKCE link to the exact page `/auth/reset`.** It works only as a recovery session, the page sends no referrer, and after the new password is saved the app calls `signOut({ scope: 'others' })`. A person who opens the link on another device or browser is told to use the same device, and can ask for a new link. On iPhone the person may reset in Safari and then log in inside the installed app with the new password (section 4.6 and 6.4).
9. **The only editable profile fields are `display_name` and `locale`.** No `full_name`, `phone` or `preferred_lang` (section 4.10).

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
  C3 -- super_admin --> C5[Console password gate, D8]
  C5 --> C6[Agents]
  C6 -- 401 or 403 on any call --> C4
```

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
  - **Rate-limited after 10 failed attempts.** The app counts wrong codes for this email on this device (the counter survives a reload, resend does not reset it). On the 10th failure the code field and "Confirm email" are disabled and a calm message replaces the error (`auth.checkEmail.code.locked`): wait 15 minutes, or sign up with Google. It never says "locked" or "blocked". The same state shows if the server answers 429 earlier. The counter is a courtesy; the real limit is on the server (Vera and Argus).
  - Resend: needs Turnstile (managed mode, same region and labels as sign-up). Button disabled for 60 s. It shows "Send again in 45 s" visually; the countdown text is `aria-hidden` so it does not read every second. One polite announcement at the start ("You can ask for another email in 60 seconds") and one when it is ready again.
  - Resend sent: polite status "We sent a new email to {email}".
  - Rate limited, offline: section 5.
  - Returning to the app after the link opened in Safari (iOS): section 6 (the app shows Log in with a banner).
- **Accessibility.**
  - Code field: a single input, `autocomplete="one-time-code"`, `inputmode="numeric"`, `pattern="[0-9]*"`, paste allowed (not separate boxes; they break paste, autofill and screen readers). **Length-agnostic:** the field must accept 6, 8 or 10 digits. The default expectation is **10** (the server setting in 4.5 sets one length for all email codes, range 6 to 10), and the field has `maxlength="12"` (room for pasted spaces). There is no fixed-length check in the UI. The label and help text say "the code from the email", and the button is enabled once the field has at least one digit. Spaces and dashes are stripped on input; the server decides if the code is right.
  - The code form calls **only** `verifyOtp({ email, token, type: 'signup' })`. It never offers `recovery`, `magiclink` or `email` types.
  - iOS offers the code from the Mail notification above the keyboard through `one-time-code`.
  - The h1 gets focus on arrival (route change) and `document.title` is updated.
  - Keys: `auth.checkEmail.*`, `auth.error.unconfirmed.*`.
- **Expiry.** The code and the link expire in 15 minutes or less (dashboard Email OTP expiration 900 s; Vera confirms). The screen does not show a countdown.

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
  - **Email OTP length 10** (one setting for all email codes; allowed range 6 to 10).
  - **Expiry 900 s or less.**
  - **`/verify` limited to 10 requests per 5 minutes per IP.**
  Vera sets and confirms these; they are specified in docs/06-security.md section 6. The UI never calls `verifyOtp` with `type: 'recovery'`.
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

## 5. Error, offline, empty and rate-limit states (all forms)

Every message is in the person's language, has no codes, never blames, and says what to do next. The server error code is for logs and tests only, never shown (no emails or passwords in logs either, S7).

| Situation | Where it shows | Message key | Behavior |
|---|---|---|---|
| Wrong email or password (`invalid_credentials`, also unknown email) | Above the form, `role="alert"` | `auth.error.credentials` | Same text either way. Email kept, password cleared, focus on password. Forgot and Google stay visible |
| Email not confirmed, password correct (`email_not_confirmed`) | Check your email, unconfirmed variant | `auth.error.unconfirmed.title/body` | No session. Resend (60 s) and code entry |
| Password below the current rules at sign-in (`weak_password`) | Above the form | `auth.error.weakPassword` | Link to Forgot |
| Too many sign-in attempts (`over_request_rate_limit`, HTTP 429) | Above the form | `auth.error.rateLimitedLogin` | Submit stays enabled but a second error appears if still limited. No "your account is locked" wording |
| Too many emails (`over_email_send_rate_limit`) | Under the Send button | `auth.error.rateLimitedEmail` | Resend disabled. On the sign-up screen the person can still type a code they already have |
| 10 wrong sign-up codes (or 429 on code verification) | Check your email, under the code field | `auth.checkEmail.code.locked` | Code field and Confirm disabled, resend still needs Turnstile and cooldown, no "locked" wording |
| CAPTCHA failed, expired or did not load | Above the form | `auth.error.captcha`, `auth.error.captcha.blocked` | Widget is reset, form entries kept, the person can press the button again. Never a puzzle fallback that blocks pasting |
| Offline (`navigator.onLine` false or fetch fails) | Inline notice at the top of the form | `auth.error.offline` (+ `auth.error.offline.draft` when a draft exists) | Submit is `aria-disabled` and explained, entries kept, nothing is lost. Reconnecting clears the notice and announces "You're back online" (polite) |
| Server unreachable or 5xx | Above the form | `auth.error.network` / `auth.error.generic` | Retry |
| Link expired or used (`otp_expired`), confirm or reset | 4.9 | `auth.error.linkExpired.*` | Send a new link |
| Sign-up code wrong or expired | Under the code field | `auth.checkEmail.code.invalid` | Field kept, focus stays; send a new code |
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

**A. Primary: finish with the email code, inside the installed app (sign-up only).** The confirm-email message contains the code. After sign-up the app shows Check your email with a code field. The person copies or autofills the code and presses "Confirm email". The app calls **only** `verifyOtp({ email, token, type: 'signup' })`, gets the session **in the installed app**, and goes on with the draft untouched. The person never needs the link. On installed apps, the screen shows the tip "If you tap the link, it may open in your browser. Typing the code keeps you in this app." This also fixes email scanners that burn links. Conditions (Argus): length-agnostic field and copy, expiry 15 minutes or less, Turnstile on resend, rate-limited state after 10 failed attempts (4.2). **There is no equivalent for reset.**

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

- **3.3.8 Accessible Authentication.** Paste is allowed in every field, including the password and the code. Password managers work (correct `autocomplete`, real `<form>` with `<button type="submit">`, stable field names). No puzzles, no transcribing characters, no "pick the pictures". Turnstile runs in **managed mode** (it decides whether a check is needed, usually invisible). If it shows an interactive check, that check is Cloudflare's accessible one; we need to confirm it with VoiceOver and TalkBack (Argus asked for this) and keep a labeled region ("Security check") around it. The sign-up email code is something the person receives and pastes, not a cognitive test. Reset has no code at all.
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
  | Sign-up email code (only) | text | `one-time-code` | `inputmode="numeric"`, no fixed length (generous `maxlength="12"`), spaces and dashes stripped |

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
| Signed in but not `super_admin` (server says 403) | A full screen: `h1` "You don't have access to this page". One line: "If you think this is a mistake, contact the CleanConnect team." Primary action "Go to Home". |
| `super_admin` whose role was removed, or the session was revoked, while the page is open | The next console call fails (401 or 403). The page replaces its content with the matching screen above and drops what was on screen. No cached agent data is shown. |

Rules:
- The page **never says what it contains** (no "Agent Console", no list of agents) and **never names the role**. The same words work for a stranger and for a pro.
- Non-admins do not see an Agents entry anywhere (tab bar, Account). The screen is only for people who typed the address or followed a link.
- The decision is made by the server on every call. The screen is a courtesy, not the security control: a hidden screen proves nothing.
- Order for a real `super_admin`: Log in, then (if the lead adopts Argus's TOTP proposal) the TOTP step, then the console password gate (D8). The two extra steps are designed with Linus; they use the same layout and the same rules as above and are not specified here.
- Accessibility: same as every error screen (focus on the `h1`, 44 px button, no auto-redirect).
- Keys: `auth.console.*`.

## 9. EN/ES string table

Conventions: placeholders in braces (`{email}`, `{seconds}`); the legal line uses `{terms}` and `{privacy}` as links. Sentence case. "Usted" for everyone. Spanish: neutral Latin American, with the vocabulary common in South Florida ("correo electrónico", "contraseña", "iniciar sesión"). Typographic quotes are not used in keys. **All Spanish needs review by a native speaker before release.**

### 9.1 Common

| Key | EN | ES |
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

| Key | EN | ES |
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

| Key | EN | ES |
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

| Key | EN | ES |
|---|---|---|
| `auth.checkEmail.title` | Check your email | Revise su correo |
| `auth.checkEmail.body` | We sent a message to {email}. Open it and tap "Confirm email". | Enviamos un mensaje a {email}. Ábralo y toque «Confirmar correo». |
| `auth.checkEmail.codeHelp` | Or enter the code from the email. | O escriba el código que viene en el correo. |
| `auth.checkEmail.tip.standalone` | If you tap the link, it may open in your browser. Typing the code keeps you in this app and keeps your booking. | Si toca el enlace, puede abrirse en su navegador. Escribir el código le mantiene en esta app y conserva su reserva. |
| `auth.checkEmail.code.label` | Code from the email | Código del correo |
| `auth.checkEmail.code.invalid` | That code is not right or has expired. Check it or send a new one. | Ese código no es correcto o ya caducó. Revíselo o envíe uno nuevo. |
| `auth.checkEmail.code.locked` | Too many tries. Wait 15 minutes, then try again, or continue with Google. | Demasiados intentos. Espere 15 minutos e intente de nuevo, o continúe con Google. |
| `auth.checkEmail.submit` | Confirm email | Confirmar correo |
| `auth.checkEmail.resend` | Send again | Enviar de nuevo |
| `auth.checkEmail.resendWait` | Send again in {seconds} s | Enviar de nuevo en {seconds} s |
| `auth.checkEmail.resendAnnounce` | You can ask for another email in {seconds} seconds. | Podrá pedir otro correo en {seconds} segundos. |
| `auth.checkEmail.resendReady` | You can send the email again now. | Ya puede enviar el correo de nuevo. |
| `auth.checkEmail.sent` | We sent a new email to {email}. | Enviamos un correo nuevo a {email}. |
| `auth.checkEmail.noEmail` | No email yet? Check your spam folder. If you already have an account, log in or reset your password. | ¿No llegó? Revise la carpeta de correo no deseado. Si ya tiene una cuenta, inicie sesión o restablezca su contraseña. |
| `auth.checkEmail.wrongAddress` | Wrong address? Use a different email | ¿Correo equivocado? Use otro correo |
| `auth.resume.banner` | Did you confirm your email? Log in to continue your booking. | ¿Ya confirmó su correo? Inicie sesión para continuar con su reserva. |
| `auth.error.unconfirmed.title` | Please confirm your email first | Primero confirme su correo |
| `auth.error.unconfirmed.body` | We sent a message to {email}. | Enviamos un mensaje a {email}. |
| `auth.error.unconfirmed.resend` | Send the confirmation again | Enviar la confirmación de nuevo |

### 9.5 Confirmed, and the other-browser page

| Key | EN | ES |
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

| Key | EN | ES |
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

| Key | EN | ES |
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

| Key | EN | ES |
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

| Key | EN | ES |
|---|---|---|
| `auth.error.rateLimitedLogin` | Too many tries. Wait a few minutes, or reset your password. | Demasiados intentos. Espere unos minutos o restablezca su contraseña. |
| `auth.error.rateLimitedEmail` | We sent several emails already. Please wait a few minutes and try again. | Ya enviamos varios correos. Espere unos minutos e intente de nuevo. |
| `auth.error.captcha` | We couldn't complete the security check. Try again. | No pudimos completar la verificación de seguridad. Intente de nuevo. |
| `auth.error.captcha.blocked` | The security check didn't load. Check your connection or turn off content blockers for this page, then try again. | La verificación de seguridad no cargó. Revise su conexión o desactive los bloqueadores de contenido en esta página e intente de nuevo. |
| `auth.error.offline` | You're offline. Connect to the internet and try again. | Sin conexión. Conéctese a internet e intente de nuevo. |
| `auth.error.offline.draft` | Your booking details are saved. | Los datos de su reserva están guardados. |
| `auth.error.network` | We couldn't reach the server. Try again in a moment. | No pudimos conectar con el servidor. Intente de nuevo en un momento. |
| `auth.error.generic` | Something went wrong on our side. Try again. | Algo salió mal de nuestro lado. Intente de nuevo. |

### 9.10 Log out and console

| Key | EN | ES |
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
| `auth.console.denied.body` | If you think this is a mistake, contact the CleanConnect team. | Si cree que es un error, comuníquese con el equipo de CleanConnect. |
| `auth.console.denied.action` | Go to Home | Ir al inicio |

### 9.11 Profile (editable fields)

| Key | EN | ES |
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

## 10. Email templates (for Vera to wire in Supabase)

These are **not** in `src/i18n`; they are pasted into Supabase Authentication > Email Templates. They need custom SMTP before real users (Argus F3).

**Language.** Supabase has one template per email type for the whole project, not one per language. The app passes the language when the person signs up (`options.data.locale` = `en` or `es`, stored in the user's metadata, copied to `profiles.locale` by the signup trigger if Vera agrees, used only to choose a language and never for access). Vera should test whether the Go template can switch on `{{ .Data.lang }}`. If it can: show the person's language first. If it cannot, or the value is missing, **send both languages in one email, Spanish below English**, with the bilingual subject. Both fallbacks are written out below so Vera can choose without asking.

**Variables.** `{{ .ConfirmationURL }}` is the link (the button and the plain link). `{{ .Token }}` is the sign-up code and is used **only in the confirm-email template** (the length is set on the server, 6 to 10 digits, and we expect 10; the copy never says how many digits). Both expire in **15 minutes or less** (Argus: Email OTP expiration 900 s). **The reset template contains no `{{ .Token }}`** (it hides the code from the UI; the server controls in 4.5 are what stop guessing, Argus N1). The two notification emails use `{{ .Email }}`, `{{ .SiteURL }}` and, for the linked method, `{{ .Provider }}`.

**Layout (both emails).** Short heading, one sentence, one button, (confirm email only) the code on its own line in large text, the plain link under the button, one sentence about expiry, one sentence "if you didn't ask". Plain table layout, system font, button 44 px high or more, contrast 4.5:1 or better, `lang` attribute on each language block. Always include a plain-text version.

### 10.1 Confirm your email

| Part | EN | ES |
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
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

### 10.2 Reset your password

| Part | EN | ES |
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
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

**This email has no code.** Do not add `{{ .Token }}` back (the code is still accepted by the server, so keep it out of the email and rely on the server controls in 4.5, Argus N1).

Notes:
- The reset email is also sent for a Google-only account if Supabase sends one; the app screen says the same neutral thing either way (4.5). For an address with no account nothing is sent, and the screen is identical.
- Never put the person's name, address or booking in an email subject or body (no data to leak).

### 10.3 Password changed (security notification, turned on)

Sent by Supabase after any password change, including a reset. Template type: "Password changed". No link to click (a link in a security email trains people to click), no code. It points to the Forgot page as plain text for the "not me" case.

| Part | EN | ES |
|---|---|---|
| Subject | Your CleanConnect password was changed | Se cambió su contraseña de CleanConnect |
| Subject, bilingual fallback | Your password was changed · Se cambió su contraseña | (same) |
| Heading | Your password was changed | Se cambió su contraseña |
| Body | The password for {{ .Email }} was just changed. If you did this, you don't need to do anything. | La contraseña de {{ .Email }} se acaba de cambiar. Si fue usted, no necesita hacer nada. |
| Not you | If you didn't do this, reset your password now at {{ .SiteURL }}/auth/forgot and then write to us. | Si no fue usted, restablezca su contraseña ahora en {{ .SiteURL }}/auth/forgot y luego escríbanos. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

### 10.4 New sign-in method linked (security notification, turned on)

Sent when Google (or another method) is linked to an existing account, for example when someone signs in with Google using the same email as a password account. Template type: "Sign-in method linked". `{{ .Provider }}` is the raw provider name (probably `google`); Vera checks how it renders and, if needed, writes the template so it shows "Google".

| Part | EN | ES |
|---|---|---|
| Subject | A new way to sign in was added to your CleanConnect account | Se agregó una forma nueva de iniciar sesión en su cuenta de CleanConnect |
| Subject, bilingual fallback | New sign-in method added · Nueva forma de iniciar sesión | (same) |
| Heading | A new sign-in method was added | Se agregó una forma nueva de iniciar sesión |
| Body | Your {{ .Provider }} account can now be used to sign in to CleanConnect with {{ .Email }}. If you did this, you don't need to do anything. | Ahora puede usar su cuenta de {{ .Provider }} para iniciar sesión en CleanConnect con {{ .Email }}. Si fue usted, no necesita hacer nada. |
| Not you | If you didn't do this, reset your password now at {{ .SiteURL }}/auth/forgot and then write to us. | Si no fue usted, restablezca su contraseña ahora en {{ .SiteURL }}/auth/forgot y luego escríbanos. |
| Sign-off | CleanConnect, South Florida | CleanConnect, sur de Florida |

Both notifications: plain-text version included, `lang` attribute on each language block, no names, addresses or bookings. "Write to us" needs a support address; the lead supplies it (gap 8). Both are enabled in the dashboard (`mailer_notifications_password_changed_enabled`, `mailer_notifications_identity_linked_enabled`); Vera confirms.

## 11. Test notes for qa-engineer (Playwright, iPhone, Pixel, desktop; EN and ES; axe)

Every screen in section 4 gets an axe run (fail on serious or critical) and a keyboard-only pass. Mock Supabase and Turnstile; no real calls in CI.

- Neutral messages: sign-up with a new and an existing email show the same screen and the same text; forgot-password shows the same text for an existing, a missing and a Google-only email.
- Wrong password and unknown email show the same text; password cleared, email kept, focus on the password field.
- `email_not_confirmed` with the right password shows the confirm screen; with the wrong password shows the generic message.
- Resend: disabled for 60 s, one polite announcement at start and at the end (not every second).
- Sign-up code entry: paste works; `autocomplete="one-time-code"` present; wrong code keeps the field and shows the message; the field accepts 6, 8 and 10 digit codes (`maxlength="12"`, no length check in the UI; run each length, and a pasted 10-digit code with spaces); the only call made is `verifyOtp` with `type: 'signup'` (assert the request body); after 10 wrong codes the rate-limited state shows, the field is disabled and the counter survives a reload; resend shows Turnstile and the 60 s cooldown.
- Forgot: the screen after submit has **no code field** and shows the same-device notice (and the iPhone note in standalone); the reset email template has no `{{ .Token }}` (test the pasted template text). Server settings (Vera, manual check in the dashboard, recorded in the release checklist): email OTP length 10, expiry 900 s or less, `/verify` 10 per 5 minutes per IP; the reset flow still cannot be completed by a code from the UI.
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

## 12. Hand-off

**pwa-mobile-expert (Piper)**
1. Build the screens in section 4 with the routes, `autocomplete` tokens and live-region rules in sections 4 and 7. Auth code goes under `src/auth/` (Argus decision 1).
2. Implement the iOS proposal (section 6): the sign-up code-first path in standalone mode, `pendingConfirmation` and `pendingReset` (email only, 24 h each), the visibility-change route to Log in with the banner, and the local draft `cc.draft.v1` (quote fields only, no personal data, `navigator.storage.persist()` where available).
3. Verify on a real iPhone (current iOS): that the email link opens Safari and not the installed app; that Safari and the app do not share storage; that a full-page Google redirect returns into the installed app with its storage intact; that the password manager and the Mail "code" suggestion fill the fields; that a reset requested in the installed app can or cannot be finished in Safari (6.4).
4. Keep "next" out of URLs; accept internal paths only. `Referrer-Policy: no-referrer` and `replaceState` on `/auth/*`. Private pages are not cached after log out.
5. Add the Turnstile widget in managed mode with the "Security check" label, and check it with VoiceOver and TalkBack.
6. Add the Spanish layout checks at 200 percent text.

**supabase-auth-engineer (Vera)**
1. Paste the templates in section 10 (subject and body, EN, ES and the bilingual fallback), including the two security notifications (10.3, 10.4), and turn those two notifications on. The reset template must not contain `{{ .Token }}`. Check whether `{{ .Data.locale }}` works for the language switch and how `{{ .Provider }}` renders. Set Email OTP expiration to 900 s or less and confirm the sign-up code and link share it. Set **email OTP length to 10** and limit **`/verify` to 10 per 5 minutes per IP** (Argus N1, docs/06-security.md section 6); these are what stop brute force of a recovery code, because the server still accepts one. Tell us the final length (the UI accepts 6, 8 or 10).
2. Confirm and report: that `verifyOtp` with `type: 'signup'` creates a session in the installed app, and that the recovery link works only through the PKCE exchange; whether a reset link requested in the installed app can finish in Safari at all (section 6.4); that the email is confirmed on the server when the link is opened even when the code exchange fails in another browser; the exact errors for wrong code, expired code, used link, no verifier, unconfirmed email and weak password; that `email_not_confirmed` is returned only after a correct password.
3. Confirm that CAPTCHA (Turnstile) covers sign-up, password sign-in, reset request and also **resend**, and that the server (not only the app) enforces the limit of 10 failed sign-up code attempts, or tell us what an attacker can still do without it.
4. Set the password rule to 12 characters with lowercase, uppercase and digit; confirm the `weak_password` response so the UI can send people to reset.
5. Decide how an offline log out retries the server-side revoke; confirm `signOut` scopes (`local`, `global`, `others`).
6. Design the `booking_drafts` table (owner-only RLS, 7-day expiry, removed at payment) for section 6.2 C.
7. Pass `options.data.locale` at sign-up (language only; the signup trigger must keep ignoring metadata for the role, and may copy it to `profiles.locale`). Confirm that `display_name` and `locale` are the only columns users can update (column grants).
8. Check Google and password identity linking and tell us what the person sees (S5).

**qa-engineer (Tessa)**
1. Turn section 11 and Marco's Gherkin (S1 to S8) into Playwright tests for iPhone, Pixel and desktop, in EN and ES, with axe.
2. Add the unit tests for the safe-"next" check (internal paths only) and the code-field normalization (spaces and dashes stripped, any digit count).
3. Add the iOS fallback test with the `visibilitychange` event and a stubbed standalone display mode.
4. Report the real-device checks (VoiceOver, TalkBack, the Turnstile widget, the Mail code autofill) as manual items with an owner and date.

**Needs from others (route through the orchestrator)**
- **Marco:** accept the 12-character rule, the single password field, "usted", the sign-up code (and the link-only reset), and the `display_name` / `locale` profile; update S1 and S4; answer the legal-line question (a text-only notice is proposed instead of a checkbox).
- **Argus:** confirm the revised reset (link only, no code), the sign-up code conditions as written in 4.2 (verifyOtp type `signup` only, length-agnostic, 15 minutes, Turnstile on resend, rate-limited state after 10 failures), the two notification emails (10.3, 10.4), the sign-out copy, and the neutral wording of the unconfirmed screen.
- **Sable:** auth screen visuals, Google button per Google's branding rules, the 44 px targets and focus ring.
- **Linus:** the TOTP and console-password steps that follow Log in for a super_admin, using the same rules as section 8.
- **The lead:** who owns the Google Cloud project and a verified consent screen; native Spanish review of section 9 and 10.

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
7. The Spanish copy has not had a native-speaker review.
8. A support address for the "write to us" line in the security notification emails (10.3, 10.4).
9. Whether a reset requested in the installed iPhone app can finish in Safari (6.4); the iPhone note on Forgot depends on the answer.
10. Confirm the three server controls from Argus N1 (OTP length 10, expiry 900 s or less, `/verify` 10 per 5 minutes per IP) are available on the Free plan, and whether the 10-attempt sign-up limit can be enforced on the server.
