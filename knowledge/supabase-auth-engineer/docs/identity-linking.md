# Identity linking

Sources (fetched 2026-12-08):
- https://supabase.com/docs/guides/auth/auth-identity-linking , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/auth-identity-linking.mdx
- https://supabase.com/docs/guides/auth/identities , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/identities.mdx

- **Automatic linking:** Auth links identities that share an email address into one user. A new OAuth sign-in looks for an existing user with the same email and links to it. So "Continue with Google" with the same address as an email+password account lands on the **same `auth.users` row, the same `profiles` row and the same role**.
- Linking to a user whose email is **unverified** could allow a pre-account-takeover. Auth reduces this by removing other unconfirmed identities from the user when it links. Keep email confirmation **on** so an attacker cannot pre-register a victim's address with a password of their own.
- Manual linking (beta): a signed-in user calls `linkIdentity({ provider: 'google' })`; enable "manual linking" in Auth settings. `getUserIdentities()` lists identities; `unlinkIdentity(identity)` needs at least two identities.
- SAML SSO users are never linked.
- Identity object fields: `provider`, `provider_id`, `identity_data`, `email`, `last_sign_in_at`.
- Security notification emails ("Sign-in method linked/removed") can be switched on (see `smtp-and-email-templates.md`).
