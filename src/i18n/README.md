# src/i18n

Copy for every screen lives here, in `en.json` and `es.json` (identical key sets, flat dotted keys). No UI text is hard-coded.

Use: `t('auth.login.title')`, `t('auth.checkEmail.body', { email })`. In HTML: `data-i18n="key"` (text) and `data-i18n-attr="aria-label:key;placeholder:key2"` (attributes), then call `applyTranslations()`.
`setLocale()` stores the choice in `localStorage` (`cc.locale`) and sets `<html lang>`; re-run `applyTranslations()` after it. Missing keys fall back to English, then to the key.

**Spanish is pending Maria's approval** (`_meta.es_status` in `es.json`). Do not treat ES as final. Edit EN and ES together, and keep the key sets identical.

Source of truth for `auth.*`: `docs/specs/auth-flow.md` section 9.

## Key groups
| Prefix | Used for |
|---|---|
| `common.*` | App name, language toggle, Back, Loading, Close, skip-to-content |
| `home.*` | Landing page: meta, hero, audiences, service area, closing, footer |
| `account.*` | Account page: email, display name, log out, log out of all devices, signed-out state |
| `auth.common.*` | Shared auth labels: email, password (show/hide), or, Back, Help, Google, security check |
| `auth.signup.*` | Sign up |
| `auth.password.*` | Password hint and rule checklist |
| `auth.checkEmail.*`, `auth.resume.*` | Check your email, code entry, resend, return banners |
| `auth.confirmed.*` | Email confirmed, "almost done" other-browser page |
| `auth.login.*` | Log in |
| `auth.forgot.*`, `auth.reset.*` | Forgot and reset password (incl. `auth.reset.browser.*`) |
| `auth.google.*`, `auth.callback.*` | Google redirect and callback states |
| `auth.error.*` | Errors: credentials, email/password fields, offline, network, captcha, rate limits, links, sessions |
| `auth.help.*` | Support contact line |
| `auth.logout.*`, `auth.logoutAll.*` | Log out confirmations and states |
| `auth.console.*` | Console sign-in and "no access" screen |
| `auth.profile.*` | Profile fields (display name, language) |
| `auth.mfa.*` | Authenticator setup and challenge (super_admin) |
| `auth.notConfigured.*` | Shown when Supabase is not configured |

Placeholders: `{email}`, `{seconds}`, `{terms}`, `{privacy}`. The support address `support@cleanconnect.com` is identical in both languages.
