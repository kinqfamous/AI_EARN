# Google sign-in for AI EARN

The login and registration pages use Supabase Auth for Google sign-in. The browser uses the existing PKCE client and exchanges the OAuth code on the site's origin. Supabase handles verified identity linking and retains the existing Auth user ID. The Google request uses the `openid email profile` scopes.

New Google users finish setup at `/auth/onboarding`. They choose a username, review the Terms & Conditions and Privacy Policy, and can apply a referral code carried through the redirect. The server verifies Turnstile before completing setup. Supabase's existing CAPTCHA protection continues to handle email/password authentication. Protected API routes continue to enforce staff roles and MFA.

## Database migration

[`202611250002_google_auth_onboarding.sql`](../supabase/migrations/202611250002_google_auth_onboarding.sql) introduces a private onboarding record for newly created Google Auth users. The existing triggers reserve the profile and referral-code rows at signup without requiring username metadata. Completion updates the profile using the existing case-insensitive username constraint, applies the existing referral rules, records the terms version, and initializes a zero-balance Diamond wallet if needed. Free plan access comes from the existing fallback. Completion locks the pending record and commits these changes as a single transaction.

The migration also registers a project-database PostgREST pre-request guard. It denies protected Data API access to pending accounts and checks existing restriction rules for Google sessions. The migration stops if it finds a different pre-request guard in the database settings. Check deployed configuration for a host-configured `PGRST_DB_PRE_REQUEST` or a pre-config hook before applying, and verify that PostgREST picked up the guard on the validation environment. [Supabase Data API documentation](https://supabase.com/docs/guides/api/securing-your-api)

## Dashboard and environment configuration

| Service | Setting | Value |
| --- | --- | --- |
| Supabase URL Configuration | Staging redirect URL | `https://testing--aiearnchat.netlify.app/auth/callback/google` |
| Supabase URL Configuration | Production redirect URL | `https://aiearn.chat/auth/callback/google` |
| Supabase URL Configuration | Local redirect URLs | `http://localhost:3000/auth/callback/google` and `http://127.0.0.1:3000/auth/callback/google` |
| Google Cloud web OAuth client | Authorized redirect URI for the existing Supabase project | `https://jithxqezjiiqgtbeoxni.supabase.co/auth/v1/callback` |
| Netlify or local environment | `GOOGLE_AUTH_ENABLED` | Default `false`. Set `true` on the validation build or environment. |
| Netlify or local environment | `GOOGLE_AUTH_PRIVACY_POLICY_URL` | Exact HTTPS URL of the published AI EARN Privacy Policy. |
| Netlify or local environment | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` | Existing matching Turnstile keys. Allow the chosen validation host in the widget configuration. |

Keep the existing Supabase Site URL, email callback entries, email provider, and project keys. Google OAuth client credentials belong in Supabase Authentication → Providers → Google. In Google Cloud, set the consent screen's public homepage and policy URLs, configure the basic identity scopes, and allow the staging test accounts if the consent screen is in testing mode. [Supabase Google sign-in setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) · [Supabase automatic identity linking](https://supabase.com/docs/guides/auth/auth-identity-linking)

The existing staging host and production host use the same Supabase project. The application flag controls the AI EARN entry points and protected application API access for Google sessions on that deployment. Supabase's provider configuration is project-wide. Use disposable identities for validation. Applying the migration on the shared project affects its Auth trigger and Data API, so schedule that action with explicit approval. Keep the production application flag off until staging sign-off.

## Staging verification

- Confirm the app opens Google's consent screen and returns to the exact staging callback. Check cancel, deny, expired code, and a retry.
- Snapshot a disposable verified email user's Auth ID, username, wallet, subscription and referral data. Sign in with the same Google address and compare the records.
- Sign in with a new Google test account through a referral link. Leave before finishing and return. Confirm protected APIs reject the pending session, including a direct PostgREST request with that session.
- Test taken usernames and invalid or ineligible referral codes. Complete setup and verify that simultaneous submits produce one terms acceptance, wallet and referral attribution.
- Repeat with suspended and blocked test accounts, and test both staff roles on an MFA-gated action at AAL1 and AAL2.
- Recheck existing email signup, confirmation, login, recovery and logout. Check the public homepage and compare `/sitemap.xml` and `/robots.txt` responses before and after changing the application flag.

## Local validation

- TypeScript, ESLint, and the production build passed.
- Sixteen targeted automated test files passed. Chromium passed four mocked Google scenarios and seventeen email authentication scenarios. The Google runs covered desktop light mode, a 320px dark-mode viewport, cancelled or expired callbacks, existing and returning accounts, referral preservation, interrupted onboarding and duplicate submissions.
- Disposable PostgreSQL 18 passed simultaneous and repeated completion, case-insensitive username uniqueness, referral attribution, identity verification, role grants, wallet initialization and account restrictions. Unit coverage exercised the existing payment-review MFA gate for both staff roles.
- The local homepage, sitemap and robots responses were HTTP 200 before and after the change. The feature-enabled development server and the flag-disabled production build returned the same sitemap and robots bodies as the baseline.
  - `sitemap.xml` SHA-256 `3834a54953c34cb4a7a71c942ecb2fc2877d7c73afc72c24322e1f3e74287957`
  - `robots.txt` SHA-256 `c97992a322e0882796712f258f1a51659f1d5a6b98f89f9d94320ed164d9d58a`
- An additional dashboard cache suite had two clock-dependent failures that reproduce on the original checkout. The current login form accepts email addresses. The repository did not contain a separate username sign-in flow or a published Privacy Policy URL.
- The hosted Supabase project's public settings reported both providers enabled. Live Google OAuth, hosted Data API guard activation, and staged account-linking evidence remain to be validated.
