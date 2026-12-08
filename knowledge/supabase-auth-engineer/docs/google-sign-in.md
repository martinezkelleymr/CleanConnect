# Sign in with Google (web, PKCE)

Source (fetched 2026-12-08). The guide lives at `social-sign-in`, not `social-login`:
- https://supabase.com/docs/guides/auth/social-sign-in/auth-google , raw: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/guides/auth/social-sign-in/auth-google.mdx
- PKCE callback partial: https://raw.githubusercontent.com/supabase/supabase/master/apps/docs/content/_partials/oauth_pkce_flow.mdx

Google's own pages (read 2026-12-08 by `supabase-auth-engineer`, after `developers.google.com` was allowed in the environment):
- Brand verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification
- Sign in with Google branding guidelines (the button): https://developers.google.com/identity/branding-guidelines
- Scopes: https://developers.google.com/identity/protocols/oauth2/scopes
- Sensitive and restricted scope verification (only if scopes are ever added): https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Also: OAuth 2.0 policies https://developers.google.com/identity/protocols/oauth2/policies , OpenID Connect https://developers.google.com/identity/protocols/oauth2/openid-connect
- Supabase custom domains (paid add-on): https://supabase.com/docs/guides/platform/custom-domains

## Steps for a web app
1. In the Google Cloud **Google Auth Platform** console, configure the **scopes**: `openid` (add manually), `userinfo.email`, `userinfo.profile`. Extra sensitive scopes trigger Google verification, which takes long.
2. Create an OAuth client of type **Web application**.
   - **Authorized JavaScript origins:** the site URL, for example `https://example.com` (add `http://localhost:<port>` only while developing and remove it for production).
   - **Authorized redirect URIs:** the project's **Supabase callback URL**, shown on the dashboard Google provider page (`https://<ref>.supabase.co/auth/v1/callback`; local: `http://127.0.0.1:54321/auth/v1/callback`). This is Supabase's URL, not the app's.
3. Paste the Client ID and Client Secret into the dashboard Google provider page. **The client secret lives only in the dashboard**, never in the repo or a function.
4. Brand the consent screen (logo and name) and verify the brand with Google (see "Brand verification" below). A **custom domain** would make the consent screen show our brand instead of `<ref>.supabase.co`, but it is **a paid add-on on a paid plan**, so on Free the Supabase project domain stays in the flow (an accepted limitation or a post-launch upgrade item; the lead decides).
5. In the app: `signInWithOAuth({ provider: 'google', options: { redirectTo: 'https://example.com/auth/callback' } })`. The `redirectTo` must be in the Supabase redirect allow-list (a different list from Google's).
6. At `/auth/callback`: read `code` from the query string, call `exchangeCodeForSession(code)`, and only then redirect to a **same-origin** `next`. On failure send the user to an error page with a retry link.

## Notes
- The implicit flow (the supabase-js default) needs only step 5. PKCE (`flowType: 'pkce'`) needs step 6.
- Google sends no refresh token unless `queryParams: { access_type: 'offline', prompt: 'consent' }`. CleanConnect does not need Google API tokens, so do not ask for them.
- Same-email accounts are linked automatically (see `identity-linking.md`).
- Google One Tap / pre-built buttons use `signInWithIdToken` with a nonce. Out of scope for the first release.

## Brand verification (Google's pages, read 2026-12-08)
- **When it is needed.** Quote: "Your app requires verification if configured for external users and displays a logo or display name on the OAuth consent screen." So: external user type, published, and showing a logo or name.
- **How long.** Manual review "usually takes 2-3 business days" (Google's page); Supabase's guide says "Brand verification is not automatic and may take a few business days."
- **What Google checks.** The app's **home page must be publicly accessible**, and the **privacy policy must be hosted within the same domain as the home page**. The authorized domains are verified in Google Search Console. So the home page and the privacy policy (EN and ES) must exist on the production domain **before** submitting.
- **The button.** Quote: "Following these guidelines on displaying the Sign in with Google button is required for app verification." Our "Continue with Google" button follows the branding guidelines page (logo, colors, label wording); the design owners check it against that page.
- **Scopes.** Only the three basic sign-in scopes (`openid`, `userinfo.email`, `userinfo.profile`); Google pre-fills them under "Non-sensitive scopes", so no sensitive or restricted scope review applies. Project rule: never add scopes (that would start the sensitive-scope verification, which is long).
- **Free-plan gap.** Brand verification works on Free, but the `<ref>.supabase.co` domain stays in the sign-in flow until a paid custom domain is bought.

## Gaps
- The live Google Cloud console was not opened; the steps come from Supabase's guide and Google's pages above. Re-check the consent-screen publishing status (testing vs production) in the console before launch.
