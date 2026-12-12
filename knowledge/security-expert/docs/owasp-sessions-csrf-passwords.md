# OWASP: session management, CSRF, password storage

Sources:
- https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- https://owasp.org/Top10/

## Sessions (the Agent Console cookie; no console password since D15)
- Session IDs/tokens need at least **64 bits of entropy** from a CSPRNG; treat their content as meaningless to the client.
- Cookie attributes: `Secure`, `HttpOnly`, `SameSite` (`Strict` for an admin console), narrow `Path`, no `Domain`. Prefer the `__Host-` prefix (requires `Secure`, `Path=/`, no `Domain`).
- Enforce an **idle timeout** and an **absolute timeout** server-side (OWASP: idle 15–30 min for low-risk apps, shorter for high value; absolute a few hours). A stateless signed cookie must carry its expiry inside the signed payload.
- Renew the session after login (privilege change); provide logout that invalidates server-side when possible. For a stateless HMAC cookie, rotate the signing secret to revoke all sessions.

## CSRF
- Primary defence for state-changing requests: tokens (synchronizer or signed double-submit), or for fetch/JSON APIs, **custom request headers** plus a strict Origin check.
- `SameSite` cookies are defence in depth, not a complete defence.
- Verify origin with standard headers: compare `Origin` (or `Referer` when absent) to the expected target origin; reject if both are missing on state-changing requests. Fetch Metadata (`Sec-Fetch-Site: same-origin`) is a strong additional signal.
- Never use GET for state changes.

## Password storage
- Use a slow, salted algorithm: **Argon2id** (m=19 MiB, t=2, p=1 minimum), or **scrypt** (N=2^17, r=8, p=1) if Argon2id is unavailable, or bcrypt (cost ≥ 10; 72-byte limit), or PBKDF2-HMAC-SHA256 (600,000 iterations) for FIPS.
- Compare in constant time. Add a **pepper** (secret kept outside the database, e.g. an env var) for defence in depth.
- CleanConnect's console has **no password since D15** (`CONSOLE_PASSWORD_HASH` is not read). This is the design to restore before `GITHUB_TOKEN` is set (RG8): store only the scrypt hash + salt in `CONSOLE_PASSWORD_HASH`, never the password. User sign-in passwords are Supabase's, never ours.

## OWASP Top 10 (2025) items most relevant here
A01 Broken Access Control (RLS, function authorization) · A02 Security Misconfiguration (headers, exposed keys) · A03 Software Supply Chain Failures (dependencies, CI tokens) · A04 Cryptographic Failures · A05 Injection (SQL, prompt injection into tools) · A07 Authentication Failures (console gate, rate limits).
