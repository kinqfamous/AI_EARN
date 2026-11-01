# Turnstile authentication setup

## Configure Supabase Auth

In the Supabase Dashboard, open **Authentication → Bot and Abuse Protection → CAPTCHA**. Enable CAPTCHA, choose **Cloudflare Turnstile**, and enter the Turnstile **Secret Key** there. The dashboard setting is the server-side verification point: Supabase Auth validates each submitted `captcha_token`, including rejecting expired or reused tokens. Do not also call Cloudflare Siteverify for these same auth requests.

For local Supabase, uncomment `[auth.captcha]` in `supabase/config.toml`, set `TURNSTILE_SECRET_KEY` in the local Supabase environment, and restart the local stack. Do not commit the secret.

## Configure Netlify

In **Site configuration → Environment variables**, set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` to the Turnstile Site Key. It is embedded into the browser build, so it must be present during the Next.js build. Add the corresponding Turnstile hostname in Cloudflare's widget settings. After changing either the site key or Supabase CAPTCHA configuration, redeploy the site.

With native Supabase CAPTCHA, `TURNSTILE_SECRET_KEY` belongs in Supabase Auth CAPTCHA settings and is not needed by the Netlify app. Set it in Netlify only if a future custom server-side Siteverify route is introduced. Never use a `NEXT_PUBLIC_` name for that secret. The repository `.env.example` contains blank placeholders only.

## Existing sessions and rollout

Supabase access tokens are signed JWTs. Supabase does not provide a way for this app to add a “Turnstile verified” claim retroactively to an existing session or to revoke every already-issued access JWT immediately. The app therefore supports a separate, opt-in cutoff policy. During normal testing, leave `AUTH_FRESH_LOGIN_AFTER` and `NEXT_PUBLIC_AUTH_FRESH_LOGIN_AFTER` blank. After confirming CAPTCHA works, choose a Unix timestamp in seconds and set the exact same value in both Netlify variables. The server middleware rejects bearer tokens issued before that timestamp for application API routes; the browser clears the old local session and sends the user to login. A successful CAPTCHA login creates a fresh token and restores normal persisted sessions. Refreshing an old session does not satisfy the cutoff. Clear both variables and redeploy to disable the policy.

This policy does not delete or modify user rows, profiles, diamond and wallet balances, subscriptions, referrals, payment/withdrawal history, or staff roles. It is based on JWT `iat`, so it is an issuance-time boundary, not a cryptographic record that a particular challenge passed. The proof that the login passed CAPTCHA is Supabase Auth's native enforcement while CAPTCHA is enabled. Ensure the Supabase CAPTCHA setting remains enabled before activating the cutoff. The policy covers app API bearer requests; the Supabase Data API and any external consumers should continue to rely on their existing RLS and must not receive service-role credentials.

## User interface and auth entry points

The register and password login forms use Cloudflare's official explicit widget API. They submit the token in the Supabase Auth REST request body as `gotrue_meta_security: { captcha_token }`, which is the wire format produced by the Supabase JS `options.captchaToken` parameter. Do not send `captcha_token` as a top-level field. There is no separate password auth endpoint in this app. Password reset, email confirmation callback exchange, and refresh requests are intentionally not challenged.

Each successful widget callback records the token locally with its issue time. A password signup/login takes the latest callback token once, refuses tokens at least five minutes old, clears it before sending, and resets the widget after the Auth attempt, including failures. The browser console emits `[auth-diagnostic]` records with flow, token presence/length/age, widget state, a masked Site Key hint, Supabase project reference, HTTP status, and Auth error code. It never logs the token, password, secret, or session.

If Supabase returns `captcha_failed`, compare the console's project reference to the Supabase project configured for CAPTCHA and compare its masked Site Key hint with the active Cloudflare widget. Netlify values are embedded during the build, so rebuild the branch after changing `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. The Supabase Auth log's `captcha_failed` response does not expose Cloudflare's Siteverify error details; a direct Cloudflare probe must use a separate fresh token because each token is single-use.

The app's prior alternate signup helper was removed so callers cannot use it without a CAPTCHA token. Keep all new password signup and password login paths on `registerEmail` and `loginEmail` in `src/lib/supabase/auth.ts`.
