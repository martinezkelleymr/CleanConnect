# Custom SMTP and email templates

Sources (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/auth-smtp , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-smtp.mdx
- https://supabase.com/docs/guides/auth/auth-email-templates , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-email-templates.mdx

## SMTP
- The built-in SMTP sends **only to addresses of the organization's team members** ("Email address not authorized"), has a low cap that can change without notice, and has no SLA. **Custom SMTP is required for real users** (email+password, magic links, invites, social sign-in with email confirmation).
- Works with any SMTP service (Resend, AWS SES, Postmark, SendGrid, ZeptoMail, Brevo). Configure under Auth > SMTP Settings, or `PATCH https://api.supabase.com/v1/projects/$REF/config/auth` with `smtp_host`, `smtp_port`, `smtp_user`, `smtp_pass`, `smtp_admin_email`, `smtp_sender_name` (needs a Management API token; that token is the lead's, never in the repo).
- After saving, the limit is **30 messages per hour** until you raise it under Rate Limits.
- Deliverability: set up SPF, DKIM and DMARC; use a separate sending domain for auth mail (`auth.example.com`); keep auth mail free of marketing; **disable link tracking** at the SMTP service (it rewrites the confirmation links); keep a standby provider.
- Abuse (bots registering many addresses): use CAPTCHA, prefer social sign-in, and **do not turn off email confirmation under pressure**.

## Templates
- Types: Confirm sign up, Invite, Magic link/OTP, Change email, Reset password, Reauthentication, plus security notifications (password changed, email changed, sign-in method linked/removed...). The confirmation email is sent only when "Confirm email" is on.
- Variables: `{{ .ConfirmationURL }}`, `{{ .Token }}` (6-digit OTP), `{{ .TokenHash }}`, `{{ .SiteURL }}`, `{{ .RedirectTo }}`, `{{ .Data }}` (user_metadata), `{{ .Email }}`, `{{ .NewEmail }}`. Go templates, so `{{ if }}` works.
- Edit on the dashboard Email Templates page or through the Management API (`mailer_subjects_*`, `mailer_templates_*_content`).
- **Email prefetching:** mail scanners (for example Microsoft Safe Links) open the link and use up `{{ .ConfirmationURL }}`, so the user sees "Token has expired or is invalid". Avoid it by sending the OTP (`{{ .Token }}`) and a page that calls `verifyOtp`, or by linking to your own page with `token_hash` and calling `verifyOtp({ type, token_hash })`.
- With PKCE and the default `{{ .ConfirmationURL }}`, the link returns `?code=` and must be opened in the **same browser** that requested it. A `token_hash` template with `verifyOtp` works across devices and is the better choice for the reset email (users often request on desktop and read mail on a phone).
- Auth-email content rules: short subject lines, few links and images, no promotional content, no user-supplied text in the body unless sanitized. CleanConnect needs **EN and ES** versions: either one bilingual template (both languages in the body) or `{{ if eq .Data.locale "es" }}` branches. `user_metadata.locale` is user-editable, which is fine for choosing a language but never for authorization.
- Gap: the docs describe one template per email type; separate per-language templates are not documented, so use a bilingual body or Go-template conditions.
