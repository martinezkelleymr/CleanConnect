# Sign in with Google (web, PKCE)

Source (fetched 2026-12-08). The guide lives at `social-sign-in`, not `social-login`:
- https://supabase.com/docs/guides/auth/social-sign-in/auth-google , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/social-sign-in/auth-google.mdx
- PKCE callback partial: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/_partials/oauth_pkce_flow.mdx

## Steps for a web app
1. In the Google Cloud **Google Auth Platform** console, configure the **scopes**: `openid` (add manually), `userinfo.email`, `userinfo.profile`. Extra sensitive scopes trigger Google verification, which takes long.
2. Create an OAuth client of type **Web application**.
   - **Authorized JavaScript origins:** the site URL, for example `https://example.com` (add `http://localhost:<port>` only while developing and remove it for production).
   - **Authorized redirect URIs:** the project's **Supabase callback URL**, shown on the dashboard Google provider page (`https://<ref>.supabase.co/auth/v1/callback`; local: `http://127.0.0.1:54321/auth/v1/callback`). This is Supabase's URL, not the app's.
3. Paste the Client ID and Client Secret into the dashboard Google provider page. **The client secret lives only in the dashboard**, never in the repo or a function.
4. Brand the consent screen (logo and name) and verify the brand with Google (can take a few business days). Set up a custom domain for the project so users do not see `<ref>.supabase.co`; this also makes phishing harder.
5. In the app: `signInWithOAuth({ provider: 'google', options: { redirectTo: 'https://example.com/auth/callback' } })`. The `redirectTo` must be in the Supabase redirect allow-list (a different list from Google's).
6. At `/auth/callback`: read `code` from the query string, call `exchangeCodeForSession(code)`, and only then redirect to a **same-origin** `next`. On failure send the user to an error page with a retry link.

## Notes
- The implicit flow (the supabase-js default) needs only step 5. PKCE (`flowType: 'pkce'`) needs step 6.
- Google sends no refresh token unless `queryParams: { access_type: 'offline', prompt: 'consent' }`. CleanConnect does not need Google API tokens, so do not ask for them.
- Same-email accounts are linked automatically (see `identity-linking.md`).
- Google One Tap / pre-built buttons use `signInWithIdToken` with a nonce. Out of scope for the first release.

## Gap
- `developers.google.com` is blocked in this environment, so Google's own pages (consent screen, OAuth client types, verification requirements) were **not read**. Everything above about Google's console comes from Supabase's guide. Re-check Google's pages from an unblocked machine before launch, especially the brand-verification and "publishing status" (testing vs production) rules for the OAuth consent screen.
