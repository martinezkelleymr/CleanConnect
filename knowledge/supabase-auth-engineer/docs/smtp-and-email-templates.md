# Custom SMTP and email templates

Sources (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/auth-smtp , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-smtp.mdx
- https://supabase.com/docs/guides/auth/auth-email-templates , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-email-templates.mdx
- Management API schema (SMTP fields): https://supabase.com/docs/reference/api/v1-update-auth-service-config
- Rate limits and changing them: https://supabase.com/docs/guides/auth/rate-limits/change
- Server code for the per-user gap: https://raw.githubusercontent.com/supabase/auth/master/internal/api/mail.go (`validateSentWithinFrequencyLimit`)
- Verified 2026-12-08 by `supabase-auth-engineer`. Custom SMTP is included on the Free plan (https://supabase.com/pricing).

## SMTP
- The built-in SMTP sends **only to addresses of the organization's team members** ("Email address not authorized"), is limited to **2 messages per hour**, and has no SLA. **Custom SMTP is required before launch** (decision D10.2) for real users (email+password, magic links, invites, social sign-in with email confirmation).
- Works with any SMTP service (Resend, AWS SES, Postmark, SendGrid, ZeptoMail, Brevo). The provider is chosen during implementation. Configure under Auth > SMTP Settings, or `PATCH https://api.supabase.com/v1/projects/$REF/config/auth` (needs a Management API token; that token is the lead's, held on their own machine, never in the repo, and revoked after use).
- API fields (all nullable): `smtp_host` string; `smtp_port` **string** (send `"587"`, not a number); `smtp_user`; `smtp_pass` (write-only in the Dashboard); `smtp_admin_email` (format email, the From address); `smtp_sender_name`; `smtp_max_frequency` integer 0 to 32767 seconds (the per-user gap, default 60); `rate_limit_email_sent` integer 1 to 2147483647 (emails per **hour**, whole project).
- **The limit stays 2 per hour until you set `rate_limit_email_sent` yourself** when you use the API (the Dashboard sets 30 per hour for you). Put `rate_limit_email_sent` **in the same PATCH body** as the SMTP fields and pick a value that matches the provider's limit. Quote: "When you enable custom SMTP with the Management API, the limit stays at 2 messages per hour until you set `rate_limit_email_sent`."
- **The preview project is separate.** It needs its own SMTP block (a distinct From name such as "CleanConnect (preview)" and a lower `rate_limit_email_sent`) and its own `smtp_pass`, or it can mail only team members.
- From address and support: the sending address is on the auth sending domain (for example `no-reply@<auth domain>`); the human-readable support address in the templates, help and error copy is **support@cleanconnect.com** (decision D10.6, to be created and configured before launch).
- Read the config back after the PATCH. The GET response can contain `smtp_pass` and other secrets: filter it with `jq` to the keys you check; never paste it into chat or commit it.
- Deliverability: set up SPF, DKIM and DMARC; use a separate sending domain for auth mail (`auth.example.com`); keep auth mail free of marketing; **disable link tracking** at the SMTP service (it rewrites the confirmation links); keep a standby provider.
- Abuse (bots registering many addresses): use CAPTCHA, prefer social sign-in, and **do not turn off email confirmation under pressure**.

## Templates
- Types: Confirm sign up, Invite, Magic link/OTP, Change email, Reset password, Reauthentication, plus security notifications (password changed, email changed, sign-in method linked/removed...). The confirmation email is sent only when "Confirm email" is on.
- Variables: `{{ .ConfirmationURL }}`, `{{ .Token }}` (the OTP; **10 digits for CleanConnect**: the docs page still says "6-digit", but the Auth server uses `mailer_otp_length`, 6 to 10), `{{ .TokenHash }}`, `{{ .SiteURL }}`, `{{ .RedirectTo }}`, `{{ .Data }}` (user_metadata), `{{ .Email }}`, `{{ .NewEmail }}`. Go templates, so `{{ if }}` works.
- Edit on the dashboard Email Templates page or through the Management API (`mailer_subjects_*`, `mailer_templates_*_content`).
- **Email prefetching:** mail scanners (for example Microsoft Safe Links) open the link and use up `{{ .ConfirmationURL }}`, so the user sees "Token has expired or is invalid". Avoid it by sending the OTP (`{{ .Token }}`) and a page that calls `verifyOtp`, or by linking to your own page with `token_hash` and calling `verifyOtp({ type, token_hash })`.
- With PKCE and the default `{{ .ConfirmationURL }}`, the link returns `?code=` and must be opened in the **same browser** that requested it. A `token_hash` template with `verifyOtp` works across devices and is the better choice for the reset email (users often request on desktop and read mail on a phone).
- **Expiry is shared** (decision D10.1): `mailer_otp_exp` (seconds; we set 900) also sets how long the confirmation, recovery, email-change and invitation **links** last. Quote: "Changing Email OTP expiration also changes how long magic links and other email links stay valid" (https://supabase.com/docs/guides/auth/auth-email-passwordless). Say "valid for 15 minutes" in the email, and give the sign-up and reset screens a visible "send a new email" action (EN and ES). Never send `mailer_otp_exp = 0`: the server treats it as unset and applies 86400 s.
- Auth-email content rules: short subject lines, few links and images, no promotional content, no user-supplied text in the body unless sanitized. CleanConnect needs **EN and ES** versions: either one bilingual template (both languages in the body) or `{{ if eq .Data.locale "es" }}` branches. `user_metadata.locale` is user-editable, which is fine for choosing a language but never for authorization.
- Gap: the docs describe one template per email type; separate per-language templates are not documented, so use a bilingual body or Go-template conditions.
