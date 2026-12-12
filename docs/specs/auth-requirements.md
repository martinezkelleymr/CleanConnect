# Auth requirements (roles, sign-in stories, metrics)

> Owner: product-strategist (Marco). Date: 2026-12-08. Status: draft for the project lead.
> Builds on D6 (no Supabase secret key) and D7 (Supabase Auth) in the wave context. Those two entries are not yet in `docs/decisions.md`, so this spec treats them as given and does not restate their mechanics.
> Updated 2026-12-08 with the lead's decisions: 12-character password (rule in `docs/06-security.md` section 5), support@cleanconnect.com, TOTP for super_admin, custom SMTP before launch, Maria approves the Spanish sign-in text. **Revised 2026-12-12 for D14: no TOTP for super_admin; `aal1` is enough. TOTP scenarios are marked RETIRED (D14, 2026-12-12) and kept as history. To turn TOTP back on, see D14 in `docs/decisions.md`.**
> Numbers are marked **[A]** (assumption, no source yet) or cite a source. No new external numbers are used in this file.

## 1. Goal and who it is for

Hosts and property managers first, then recurring homeowners (`docs/01-business-model.md` section 5: STR host LTV:CAC about 14x vs about 5.8x for recurring homeowners). Auth must therefore be:
1. **Late.** Never ask a first-time visitor to sign up before they see a price.
2. **Short.** Fewest steps from "I want to book" to "paid", especially on a phone.
3. **Safe for the one account that can commit to `main`.** The super_admin path is stricter than everything else.

## 2. Roles

### 2.1 Recommendation (smallest model that works at launch)

| Role | Who gets it | How | Launch status |
|---|---|---|---|
| `user` | Every new account, with no exceptions. Covers homeowners, STR hosts, landlords, property managers and investors | Default on sign-up (trigger) | **Active** |
| `pro` | A cleaner or small cleaning company that passed vetting (ID, background check, Stripe Connect onboarding) | The lead, in the Supabase SQL editor, after vetting | **Active, granted by hand** |
| `host` | Nobody at launch | n/a | **Reserved** (keep in the check constraint, assign to no one) |
| `super_admin` | The project lead only | The lead, in the SQL editor | **Active** |

Change from the provisional list: keep all four values in the constraint (adding a value later means altering a check constraint, so it is cheaper to keep it now), but **do not use `host` for launch**. Reasons:

- **Hosts are customers with more data, not a different kind of account.** What makes someone a host is that they own properties, connect iCal and pay the Host plan ($10 per property per month). Those are rows in tables (`properties`, a subscription), and RLS can check them directly. A role would just repeat that fact and could go out of sync with it.
- **D7 says roles are granted only by the lead through the SQL editor.** A `host` role would mean the lead hand-grants every host. That kills the host-first growth plan. `pro` can be hand-granted at launch because supply is vetted anyway and the first cohort is small **[A: under about 50 pros in the first 3 months]**.
- **Fewer privileged states means fewer RLS mistakes.** Only `pro` and `super_admin` unlock anything beyond the customer's own data.

### 2.2 Answers to the three questions

**Is one role per person OK for someone who is both a host and a pro?** Yes for launch, and it is not really a conflict. A `pro` account may also book cleanings as a customer: customer actions (create a booking, own properties, pay) are open to every signed-in account, and `pro` only adds the pro-side actions (accept jobs, see earnings, payouts). So a host who also cleans is one account with role `pro` that also owns properties. Edge rule: a pro cannot be assigned to a job at a property they own (conflict of interest, and it would dodge fees) **[A: policy proposal, lead to confirm]**. If two separate personas later turn out to be necessary, extend as in 2.3.

**What does `user` mean versus customer?**
- `user` is the **auth role**: "a signed-in account with no special privileges". It is a security word, used in RLS and functions.
- **Customer** is the **business word** for the demand side, and it is not stored as a role. Every `user` (and every `pro`, when booking) can act as a customer.
- Which kind of customer someone is gets stored as a **non-privileged profile attribute**, `customer_segment`: `homeowner | host | landlord | property_manager | investor`. The user can edit it, because nothing in RLS or functions may depend on it. It drives the tab bar (the host tab bar from the interaction-design skill), copy, onboarding order and segment metrics.

**Landlords, property managers and investors: separate roles or just `user`?** Just `user`, with a segment value. They book the same services through the same flows. They differ in volume and billing (net-30 invoicing is a later B2B feature, section 5 of the business model), not in permissions. If a property manager later needs staff logins under one company, that is an organization/membership feature (below), not a new role.

### 2.3 How to extend later (additive, no breaking change)

1. **Needing both pro and host-style powers separately, or more than one persona:** add a `user_roles(user_id, role)` table and make `profiles.role` the "primary" one, or move to a role set. Migration is additive.
2. **Property-management companies with staff:** add `organizations` and `organization_members(role: owner|manager|viewer)`. Org roles are separate from the platform role and never touch `super_admin`.
3. **More admin types** (support, ops): add `support` with read-only access to a limited view. Do not widen `super_admin`.
4. **Self-service pro approval:** replace the manual SQL grant with a `security definer` RPC callable only by `super_admin`, with an audit row. Still never callable by the user themselves.

## 3. What needs sign-in

| Action | Sign-in needed? | Why |
|---|---|---|
| Browse home page, services, FAQ, pro profiles' public info | No | SEO and trust |
| **Get a quote** (ZIP, size, service, date, see price with the fee shown) | **No** | See below |
| Save a quote or start a booking draft | No (draft kept in the browser) | Same |
| **Confirm and pay** a booking | **Yes** | Needs an identity for the card, receipts, disputes and the cancellation policy |
| Add property, connect iCal, Host plan | Yes | Owned data |
| View or cancel bookings, messages, reviews | Yes | Owned data |
| Pro: apply, onboarding, jobs, earnings | Yes | Owned data and money |
| Agents page, chat, Approve | Yes, and role `super_admin` | See stories S8 |

### 3.1 Decision: quote without sign-in, sign-in at the pay step

Recommendation: **no sign-in to get a quote; ask for sign-in only after the customer has seen the price and chosen a time.** This matches the quote-to-book flow (60 seconds or less) in the interaction-design skill.

What it does to conversion (hypotheses, not measured. No source was used; **[A]**):
- Asking for an account before showing a price adds a step at the moment of lowest commitment. Expect fewer people to reach the price. We want that price visible, because "price with the fee shown" is part of the trust promise.
- Asking after the price moves the account step to the moment of highest intent ("I want this Tuesday at 10:00"), so more of the people who start sign-up should finish it.
- Cost: more anonymous quote traffic to protect. Quotes need no database write, but they cost function invocations and could be scraped. See 3.2.

How to check it: measure **quote-to-account conversion** and **account-to-paid conversion** separately (events in section 5). If quote-to-paid is worse than a control that gates the quote, we can revisit. Suggested first targets **[A]**: 40% of quote starts reach a price; 25% of price views reach the sign-in step; 70% of sign-in starts end in a confirmed, signed-in account in the same session. These are placeholders to be replaced after the first 200 sessions.

### 3.2 Constraints from the fixed decisions (for Lloyd, Rowan and Nell to confirm)
- Anonymous users get no table grants (verified: anon with no grant gets `401 42501`). So quotes must be computed in a **Netlify Function** (no database write), not by reading tables as `anon`. Pricing rules live on the server anyway (the payments skill).
- The Free plan has only **2 rate-limit rules**, and the console login and agent chat already need them. Quote throttling therefore uses Blobs counters, and must be designed on purpose. Flag for Nell and Argus.
- The booking draft survives the sign-up detour (including leaving to confirm an email) via browser storage plus a draft id. Piper to confirm the behaviour on iOS (installed PWA vs Safari storage are separate).

## 4. User stories with acceptance criteria

Conventions: story = who / want / so that. Criteria are Gherkin, one behaviour per scenario, testable by Playwright or function tests with mocked services. Copy keys are suggestions for Wren (final strings are hers). "Metric" is the metric the story moves.

### S1. Sign up with email and password, with email confirmation

**As** a host, homeowner or pro applicant, **I want** to create an account with my email and a password and confirm my email, **so that** I can book or apply.

**Metric:** **sign-up conversion** (sign-up form starts to confirmed accounts), **activation** (confirmed account to first paid booking within 7 days [A]; pros: confirmed account to completed onboarding). Guardrails: share of fake or bounced emails; confirmation email delivery rate.

```gherkin
Feature: Sign up with email and password

  Scenario: Happy path
    Given I am not signed in and I am on the sign-up form
    When I enter a valid email and a password that meets the rules (12 or more characters, with a lowercase letter, an uppercase letter and a digit) and submit
    Then I see "Check your email" / "Revisa tu correo" with the address I typed
    And I am not signed in yet
    And a confirmation email was sent in the language of my app

  Scenario: Confirming the email
    Given I received the confirmation email
    When I open the link in the email
    Then my email is confirmed
    And I am signed in as role "user"
    And if I started from a booking draft I land back on that draft, otherwise on Home

  Scenario: Weak or invalid input
    When I submit an invalid email, or a password that is shorter than 12 characters or lacks a lowercase letter, an uppercase letter or a digit
    Then I see an inline message next to the field, in my language
    And the message names the rule that failed
    And my typed email is kept and the password is not shown or logged

  Scenario: Email already registered
    Given an account exists for ana@example.com
    When I sign up again with ana@example.com
    Then I see the same "Check your email" screen as for a new address
    And no information about whether the account exists is shown on screen

  Scenario: Confirmation link expired or already used
    When I open an expired or used confirmation link
    Then I see "This link has expired" / "Este enlace ha caducado" with a button to send a new one

  Scenario: Resend
    Given I am on the "Check your email" screen
    When I choose "Send again"
    Then a new email is sent
    And the button is disabled with a countdown for 60 seconds [A]

  Scenario: The new account has no special powers
    When my account is created
    Then my profile role is "user"
    And I cannot change my role through any screen or API
```

Notes: terms and privacy acceptance on the form (see open question 6). The role scenario is tested at the database level (pgTAP) by Rowan and Tessa.

### S2. Log in

**As** a returning customer or pro, **I want** to log in with my email and password, **so that** I can see my bookings or jobs.

**Metric:** returning-user login success rate (target 95% or more of attempts by existing confirmed users **[A]**); repeat-GMV share (a smooth return path feeds repeat bookings); time to first action after login.

```gherkin
Feature: Log in

  Scenario: Happy path
    Given I have a confirmed account
    When I enter my email and correct password and submit
    Then I am signed in
    And I land where I was heading (booking draft, bookings, or my role's home)

  Scenario: Session persists
    Given I am signed in
    When I close and reopen the app within the session lifetime
    Then I am still signed in

  Scenario: Role-based landing
    Given I am signed in with role "pro"
    Then I see the pro tab bar (Today, Jobs, Earnings, Account)
    And a "user" sees the customer tab bar; a super_admin also sees the Agents entry

  Scenario: Accessible form
    Then the email field uses autocomplete "username" and the password field "current-password"
    And a password manager can fill both
    And the form works with a screen reader and without drag or timed steps
```

### S3. Log out

**As** a signed-in person, **I want** to log out, **so that** nobody else on my device can use my account.

**Metric:** none directly (trust and support). Guardrail: zero cases of a signed-out user still seeing private data.

```gherkin
Feature: Log out

  Scenario: Log out
    Given I am signed in
    When I choose "Log out" in Account
    Then my session on this device ends
    And I land on the public home page
    And pressing Back does not show my bookings or any private data

  Scenario: Offline log out
    Given I am offline
    When I choose "Log out"
    Then local session data is cleared right away
    And I am told the server session will end when I am back online

  Scenario: Console session
    Given I am a super_admin with the console open
    When I log out
    Then the Agents page, chat and Approve stop working on this device immediately
```

Open point: log out on this device only (proposed for launch) vs "log out everywhere" (later). See open question 7.

### S4. Forgot password and reset

**As** someone who forgot my password, **I want** a reset link by email, **so that** I get back in without contacting support.

**Metric:** **activation and retention** (recovered users return to booking), support tickets per 100 users (target: fewer **[A]**).

```gherkin
Feature: Forgot and reset password

  Scenario: Ask for a reset link
    When I enter my email on "Forgot password" and submit
    Then I always see "If that email has an account, we sent a link" / "Si ese correo tiene una cuenta, enviamos un enlace"
    And the message is the same whether or not the account exists

  Scenario: Set a new password
    Given I opened a valid reset link
    When I enter a new password that meets the same rules as sign-up (12 or more characters, with a lowercase letter, an uppercase letter and a digit), twice, and submit
    Then my password is changed
    And I am signed in and see a success message
    And the old password no longer works

  Scenario: Expired or reused link
    When I open an expired or already used reset link
    Then I see "This link has expired" with a button to ask for a new one

  Scenario: Too many requests
    When I ask for reset links too quickly
    Then I see a calm "Try again in a few minutes" message and no technical error text

  Scenario: Reset email does not arrive
    Given I asked for a reset link and nothing came after a few minutes
    Then the screen shows "Check your spam folder, or write to support@cleanconnect.com" / "Revisa tu carpeta de spam, o escribe a support@cleanconnect.com"

  Scenario: Google-only account
    Given my account was created with Continue with Google and has no password
    When I request a reset
    Then I still see the same neutral message
```

Open point: whether a password reset should also sign out other devices (open question 7).

### S5. Continue with Google

**As** a customer on a phone, **I want** one tap to sign up or log in with Google, **so that** I skip the password and the email confirmation.

**Metric:** **sign-up conversion** (primary hypothesis: the Google path converts better than email+password on mobile; target to test: at least 40% of new accounts via Google **[A]**); activation.

```gherkin
Feature: Continue with Google

  Scenario: New person
    Given I have no account
    When I tap "Continue with Google" and approve on Google
    Then an account is created with role "user"
    And I am signed in without any email confirmation step
    And I land back where I started (booking draft or Home)

  Scenario: Returning person
    Given I already signed up with Google
    When I tap "Continue with Google"
    Then I am signed in to the same account

  Scenario: I cancel on Google
    When I close or deny the Google screen
    Then I come back to the sign-in screen with "You cancelled. You can try again or use your email." and no error codes

  Scenario: Same email as an existing password account
    Given an email+password account exists for ana@example.com
    When Ana uses Continue with Google with that same, Google-verified email
    Then she ends up in one account, not two, and keeps her role
    # Exact behaviour to be confirmed in Rowan's notes and tested. Never merge accounts on an unverified email.

  Scenario: Google never grants a role
    When any Google sign-in completes
    Then the role is "user" unless the lead has already granted another role to that account
```

### S6. Unconfirmed email tries to log in

**As** a person who has not confirmed my email yet, **I want** a clear next step, **so that** I do not give up.

**Metric:** **sign-up conversion** (confirmation rate within 24 hours, target 80% or more **[A]**), support tickets.

```gherkin
Feature: Unconfirmed email

  Scenario: Log in before confirming
    Given I signed up but did not confirm my email
    When I try to log in with the right email and password
    Then I am not signed in
    And I see "Please confirm your email first" / "Primero confirma tu correo" with the address
    And a "Send the confirmation again" button

  Scenario: Resend from here
    When I choose "Send the confirmation again"
    Then a new email is sent, with the same 60-second cooldown as in S1

  Scenario: Confirmation email does not arrive
    Given I waited a few minutes and the email is not in my inbox
    Then I see "Check your spam folder, or write to support@cleanconnect.com" / "Revisa tu carpeta de spam, o escribe a support@cleanconnect.com"

  Scenario: Confirm on another device
    Given I confirm the email on my laptop
    When I log in on my phone
    Then I am signed in normally

  Scenario: No data before confirmation
    Given my email is unconfirmed
    Then I have no session and cannot reach any private page or function
```

### S7. Wrong password

**As** a customer who mistyped my password, **I want** a clear, kind message and an easy way out, **so that** I can try again or reset it.

**Metric:** log-in success rate; forgot-password click-through (a rising wrong-password-to-reset path is healthy).

```gherkin
Feature: Wrong password

  Scenario: Wrong email or password
    When I submit a wrong password or an email with no account
    Then I see the same message either way: "That email and password do not match" / "Ese correo y esa contraseña no coinciden"
    And I see "Forgot password?" and "Continue with Google" next to the form
    And my email stays in the field and the password field is cleared

  Scenario: Repeated failures
    When I fail several times in a row [A: 5 in 10 minutes]
    Then I am asked to wait a few minutes or reset my password
    And the message never says whether the account exists
    And the message offers "Need help? support@cleanconnect.com" / "¿Necesitas ayuda? support@cleanconnect.com"

  Scenario: Account locked
    Given the account is locked after too many failed attempts [A]
    When I try to log in
    Then I see a calm message that says to wait or reset my password, with support@cleanconnect.com for help
    And I see no technical error text

  Scenario: No leakage in the logs
    Then neither the password nor the full email is written to logs or analytics events
```

### S8. super_admin only: Agents page, chat and Approve

**As** the project lead (super_admin), **I want** only my account to open the Agents page, chat with agents and Approve changes, **so that** nobody else can commit to `main`.

**Metric:** this is a **security and risk** story, not a growth one. Success metrics: 0 successful requests by non-super_admins; 0 Approve actions without a fresh check; time from "proposal ready" to Approve (ops efficiency). It protects every other metric because Approve deploys to production and the Free plan has about 20 deploys a month (D3 context).

```gherkin
Feature: super_admin-only Agents page, chat and Approve

  Scenario: Visitor or normal user opens the Agents page
    Given I am signed out, or signed in as "user", "pro" or "host"
    When I open the Agents page
    Then I see no agent data, proposals or chat
    And I am sent to sign-in (signed out) or shown "You don't have access" (signed in)

  Scenario: super_admin opens the Agents page
    Given I am signed in as super_admin
    When I open the Agents page
    Then the server confirms my session with getUser and reads my role fresh from profiles
    And my session at aal1 (email and password, or Google) is enough; there is no authenticator step (RETIRED (D14, 2026-12-12))
    And I then pass the console password gate (second factor, D8)
    And I see the agents

  Scenario: Chat
    When any caller sends a chat message
    Then the function checks the token, the revoked-session status and the role on this request
    And a non-super_admin gets HTTP 403 with no agent output
    And no role is taken from the request body, the client or a cached claim

  Scenario: Approve
    Given I am super_admin with a valid console session
    When I press Approve on a proposal
    Then the function re-checks token, role and console cookie
    And checks CSRF, the path policy and the stale base before committing
    And a non-super_admin, a signed-out caller, or a request with a missing console cookie gets 403 and nothing is committed

  Scenario: Role removed or session revoked
    Given I was super_admin and my role is changed to "user" or my session is revoked
    When I press Approve or send chat
    Then the request is refused on the very next call

  Scenario: A user cannot promote themselves
    Given I am signed in as "user"
    When I try to change my own role through the API or any screen
    Then it fails and my role stays "user"

  # RETIRED (D14, 2026-12-12): the three scenarios below are history, not acceptance criteria. To turn TOTP back on, see D14 in `docs/decisions.md`.
  Scenario: [RETIRED D14] Enroll the authenticator app (first time)
  # Given I am super_admin, signed in at aal1, and I have no TOTP factor
  # When I open the Agents page
  # Then I am sent to enroll an authenticator app and see no agent data
  # And I enroll by scanning a QR code (or typing the setup key) and entering a 6-digit code
  # And after a valid code my session is at aal2 and I can continue
  # And the setup key is shown only on this screen and is never logged

  # Scenario: Challenge on every sign-in
  # Given I am super_admin with an enrolled TOTP factor
  # When I log in with my password
  # Then my session is aal1 and Agents, chat and Approve return 403 with a "verify your authenticator" code
  # And after I enter a valid 6-digit code the session is aal2 and the same calls work
  # And a wrong or reused code is refused with a calm message

  # Scenario: Lost device
  # Given I lost the phone that holds my authenticator
  # Then I cannot use the console
  # And the lead recovers the account in the Supabase SQL editor, demoting me to user first
  # And then removes my factors and sessions, I enroll two new authenticators, and the lead grants super_admin again
  # And there is no self-service recovery path in the app


  Scenario: super_admin signs in without an authenticator (D14)
    Given I am super_admin and signed in at aal1
    When I open the Agents page
    Then I am never sent to enroll or enter an authenticator code
    And I see the console password gate (D8), and after it the agents
    And a wrong role is still refused with 403 on every call, read fresh from profiles
    And a factor I enrolled before D14 is not asked for a code

  Scenario: Audit
    Then every chat start, Approve and refusal is written to the audit log with the user id and time
```

The aal2 gate and its error code are RETIRED (D14, 2026-12-12) (D14): the guard order is in D8 and `docs/04-agent-console.md`, with no aal2 check. Tessa tests the criteria above against the D14 guard. History: these criteria once closed the open item on TOTP for super_admin (required, not recommended); D14 reverses that.

Deploy-credit note: the Approve screen keeps its "this commits to main and deploys" warning and the deploy counter (interaction-design skill).

## 5. Metrics and events

Definitions **[A]** until we have data:

| Metric | Definition | First target [A] |
|---|---|---|
| Sign-up conversion | Confirmed accounts / sign-up form starts (email + Google) | 60% |
| Confirmation rate | Email sign-ups confirmed within 24 h / email sign-ups | 80% |
| Google share | New accounts via Google / all new accounts | 40% (to test) |
| Activation (customer) | Confirmed account with first paid booking within 7 days | 20%, host segment 30% |
| Activation (pro) | Approved pro with Connect onboarding complete and a first accepted job within 14 days | 50% |
| Login success | Successful logins / attempts by confirmed accounts | 95% |
| Reset completion | Reset links opened followed by a new password within 1 hour | 70% |
| Unauthorized console attempts | Refused requests to Agents, chat or Approve per week | Monitor; any successful non-admin call is a P0 |

Events (no emails, passwords or tokens in any payload): `auth_view`, `signup_started`, `signup_submitted`, `signup_confirmed`, `signup_confirm_resend`, `login_success`, `login_failed` (reason code only), `login_unconfirmed`, `google_started`, `google_completed`, `google_cancelled`, `logout`, `reset_requested`, `reset_completed`, `quote_started`, `quote_price_viewed`, `signin_gate_shown`, `console_access_denied`.

## 6. EN/ES copy notes

Wren owns the final strings and `src/i18n/en.json` / `es.json` (same keys in both). Rules from the bilingual-content skill apply: plain language (grade 8), "usted" for customers, Spanish up to 30% longer (test button labels and error text in ES), warm and direct, never blame the user.

- **One message for wrong email or wrong password**, and one neutral message for forgot password and for an existing email on sign-up. These protect against account guessing and are also easier to translate.
- **Confirm, not "verify"**, in both languages ("Confirma tu correo"). Show the address the email went to, so a typo is visible.
- **Button labels**: "Continue with Google" / "Continuar con Google" (follow Google's branding rules for the button; check them). "Log in" / "Iniciar sesión"; "Log out" / "Cerrar sesión"; "Create account" / "Crear cuenta". Avoid mixing "Sign in" and "Log in" in the same product.
- **Auth emails** (confirmation, reset) need EN and ES versions, chosen from the language saved on the device at the time of sign-up. They are templates in the Supabase project, plus custom SMTP (the default sender only mails team members). Custom SMTP is required before launch. The provider is chosen during implementation, and the sending domain needs SPF, DKIM and DMARC. Every auth email shows support@cleanconnect.com as the help contact. Subject lines short, one action button, a plain link under it, and "If you did not ask for this, ignore this email."
- **Errors** in the user's words, with no codes: "That link has expired. Send a new one?" / "Este enlace ha caducado. ¿Enviamos uno nuevo?"
- **Password help text** states the rule up front, once, with a show/hide toggle: "At least 12 characters, with a lowercase letter, an uppercase letter and a number" / "Al menos 12 caracteres, con una minúscula, una mayúscula y un número". Symbols are not required. The rule comes from `docs/06-security.md` section 5. Paste and password managers must work.
- **Support contact**: support@cleanconnect.com in help text, account-locked and email-trouble messages and every auth email. The mailbox is created and configured before launch.
- **Spanish approval**: Maria approves every Spanish sign-in string before launch. This is a release gate (see section 10).
- **Gate copy at the pay step**: explain the why, not the demand: "Create an account to confirm and pay. Your price and time are saved." / "Crea una cuenta para confirmar y pagar. Guardamos tu precio y tu horario."
- **Agents page denial** (signed in, wrong role): neutral and short, EN/ES, no hint about what the page contains.
- Do not name the role in customer copy ("user", "pro" are internal). Customers see "Account"; pros see "Pro account".

## 7. Priorities (by impact on host acquisition and leakage)

1. S1, S2, S6, S7 (core email path). Without these there is no booking.
2. S5 (Google): highest conversion potential on mobile, and it skips the email-confirmation step.
3. S8 (super_admin gate): required before the console is used with real approvals, even though it moves no growth metric.
4. S4 (forgot and reset), S3 (log out): needed at launch, low effort.
5. Later: organizations for property-management companies, "log out everywhere", social login beyond Google, pro self-service approval.

## 8. Open questions for the lead

1. **Roles.** OK to keep `host` reserved and unused at launch, with hosts being `user` plus data (properties, Host plan) and a `customer_segment` attribute? Or do you want a real `host` role, which means hand-granting it?
2. **Pro approval.** At launch you grant `pro` by hand in the SQL editor after vetting. Is that acceptable up to about 50 pros **[A]**, and who vets (you or an ops hire)?
3. **Host who is also a pro.** OK with one account, role `pro`, that can also book as a customer, plus a rule that a pro cannot be assigned to their own property?
4. **Quote without sign-in.** Confirm: no sign-in to get a quote, sign-in at the pay step. This needs a quote function with its own throttling, and it competes with the 2-rule limit on Free.
5. **OTP vs password.** The interaction-design skill still says "sign in (OTP)" in the quote-to-book flow, but D7 chose email+password and Google. Should the skill be updated (agent-builder), and do you want a passwordless option later?
6. **Terms and privacy.** Do you need a consent checkbox at sign-up (and a minimum age statement)? Needs your legal input.
7. **Sessions.** Log out this device only at launch? Should a password reset sign out all devices?
8. **Email confirmation.** Required before first login (proposed). It adds friction but stops fake accounts and bad receipts. Agree? **Custom SMTP part: RESOLVED 2026-12-08.** Custom SMTP is approved and required before launch, with the provider chosen during implementation. Still open: confirm that email confirmation is required before first login.
9. **Google.** Who owns the Google Cloud project and consent screen, and is a brand-verified consent screen needed before launch (a real name and logo, not "unverified app")?
10. **Same email on Google and password.** Do you want accounts merged automatically when Google has verified the email? (Needs confirmation of Supabase behaviour from Rowan.)
11. **super_admin recovery.** Since D14 there is no authenticator to lose, so the break-glass path (06 §16 item 4 (b)) is RETIRED (D14, 2026-12-12). Containment of a compromised admin is in D14. Still open: confirm super_admin is held on one account only, and the plan if the lead loses the account or SQL editor access.
12. **Webhook and scheduled functions.** The Stripe webhook and scheduled functions have no user token. OK to document them as the only exceptions, protected by the Stripe signature and a scheduled-only entry point?

## 9. Dependencies and hand-offs (via the orchestrator)

- **Wren (UX/copy):** screens and final EN/ES strings for sections 4 and 6; the auth flow diagrams.
- **Rowan:** profiles table, trigger, RLS; confirm Google/password account linking and the exact error for unconfirmed email; custom SMTP and email templates.
- **Argus:** threat model for auth, the super_admin gate, quote throttling, and the account-guessing messages.
- **Tessa:** convert the Gherkin into Playwright (mobile and desktop, EN and ES, axe) and pgTAP tests (role cannot be changed; non-super_admin cannot reach console functions).
- **Nell:** quote throttling under the 2-rule Free limit; env vars (URL and publishable key only).
- **Piper:** booking-draft persistence across sign-up, and confirmation-link behaviour between Safari and an installed PWA on iOS.
- **Linus:** no aal2 gate and no "verify your authenticator" 403 (RETIRED (D14, 2026-12-12)); `docs/04-agent-console.md` must match the D14 guard order.
- **Maria (via the orchestrator):** review and approve all Spanish sign-in strings.
- **Agent-builder:** update the interaction-design skill (OTP wording) and the product-strategist knowledge notes after D6/D7 are logged.

## 10. Release gates for auth

Auth does not launch until all of these are true:

1. **Spanish approved.** Maria has reviewed and approved every Spanish sign-in string (forms, errors, emails, help text, the lock and email-trouble messages). Tessa checks that `es.json` has no unapproved sign-in key. The approval is recorded in the release notes.
2. **Custom SMTP live.** Real confirmation, reset and security emails send from the chosen provider and domain, with SPF, DKIM and DMARC passing.
3. **Support mailbox ready.** support@cleanconnect.com exists, is configured and is monitored.
4. **Password rule in force.** The Supabase setting matches `docs/06-security.md` section 5 (12 characters, lowercase, uppercase, digit), and the sign-up and reset screens show it.
5. ~~TOTP gate in force.~~ RETIRED (D14, 2026-12-12): replaced by the D14 guard order (role read fresh, then the console password). No authenticator is required.
