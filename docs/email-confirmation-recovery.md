# Email confirmation and resend recovery

## Flow in this application

Signup continues to use Supabase Auth, mandatory email confirmation, Turnstile, and PKCE for password sign-in and recovery. Signup and resend pass an environment-specific `emailRedirectTo` to the existing Auth project. Only `https://aiearn.chat`, `https://testing--aiearnchat.netlify.app`, and HTTP loopback development origins are accepted by the client redirect helper.

New signup confirmation emails must link to `/auth/confirm` with Supabase's `token_hash` and `type=email`. The browser calls the installed Supabase SDK's `auth.verifyOtp({ token_hash, type: 'email' })`; Supabase's returned user and session are authoritative. This link does not depend on the signup browser's PKCE verifier, so a user can open it in Gmail, another browser, or a mobile browser. Password recovery remains on the existing PKCE `/auth/callback` flow and must keep its existing recovery template.

A valid confirmed user with a session proceeds into AI EARN. If Supabase confirms the user without issuing a session, the application displays **Email Verified Successfully** and offers login. Invalid, expired, or already consumed links lead to a recovery screen. Resend uses the SDK's `auth.resend({ type: 'signup', ... })`, includes a fresh Turnstile token, and has a one-minute client cooldown. Supabase Auth remains responsible for server-side email and request rate limits. Successful API acceptance is worded conditionally; it is not represented as delivery confirmation. The action does not reveal whether an arbitrary address has an account.

Referral attribution remains based on the original signup metadata and is attributed after successful confirmation when a session is returned. Existing login, password reset, account creation, and profile/wallet triggers are not changed.

## Required Supabase dashboard configuration

The dashboard cannot be changed from this repository. For each Supabase Auth project used by production and Netlify testing:

1. Set **Authentication → URL Configuration → Site URL** to that environment's origin (`https://aiearn.chat` in production; `https://testing--aiearnchat.netlify.app` for a separate testing project).
2. Add exact redirect URLs for `/auth/confirm` and `/auth/callback` on the appropriate allowed origins. The password recovery route also uses `/auth/callback?next=/reset-password`; retain its existing exact allowlist entries.
3. In **Authentication → Email Templates → Confirm signup**, use the dynamic redirect supplied by signup/resend, and pass only the token hash to the dedicated route:

   ```html
   <a href="{{ .RedirectTo }}#token_hash={{ .TokenHash }}&amp;type=email">Verify your email</a>
   ```

   Signup and resend now supply `/auth/confirm` as `emailRedirectTo`; do not use `.SiteURL` as the target if one Supabase project serves more than one trusted environment. Do not change the password recovery template to this token-hash confirmation route.
4. Keep the existing Cloudflare Turnstile CAPTCHA protection enabled for Auth signup/resend, and keep the Auth email rate limits enabled. Confirm the production and testing Auth SMTP/Resend settings independently. Resend's Delivered status confirms transport delivery only, not link consumption or account verification.

A custom confirmation template that uses the old `{{ .ConfirmationURL }}` will continue to follow that old behavior until updated in the Supabase dashboard. After changing it, verify that the generated link lands on `/auth/confirm` and contains the one-time `token_hash` and `type=email` in its fragment (so it is not sent in the initial HTTP request), with no token recorded in test or application logs.

## What is and is not established

The repository implementation previously exchanged only `?code=` in a PKCE callback and redirected all missing-code or exchange failures to login. It did not accept Supabase `token_hash` confirmation links and showed no durable recovery state. A code-based PKCE callback requires the verifier stored by the browser that initiated signup; a different browser does not have that verifier. This explains the observed cross-browser failure mode, but the actual historic production email template and Supabase SMTP delivery configuration are external and cannot be inspected from this checkout. A Resend Delivered event alone does not prove that Supabase marked the user confirmed or established a browser session.

Production SMTP delivery, dashboard URL allowlists, the deployed email template, Gmail link rewriting, and real cross-browser verification require staging/production access and are not asserted as tested here.
