# Authentication / Turnstile remediation — 11 November 2026

Status: implemented locally; production deployment requires administrator approval after hosted configuration checks and live staging acceptance. No deployment or real user/account changes were performed.

## Confirmed root cause and limits

The password reset request was incompatible with CAPTCHA-enabled Supabase Auth. `AuthPage` intentionally omitted the widget on `/forgot-password`, and `requestPasswordReset(email)` called `resetPasswordForEmail` without `captchaToken`. The setup documentation incorrectly said password reset requests were intentionally unchallenged. Supabase protects password reset requests as well as signup/login, so the reset request could never satisfy native CAPTCHA verification. The reported message is the application's mapping of Supabase `captcha_failed`.

Login and registration already sent the token correctly through `options.captchaToken`; SDK-level tests confirm `gotrue_meta_security.captcha_token` on the wire. They shared a proof reference, age check, synchronous in-flight guard, and post-attempt cleanup. Password reset previously bypassed that shared handling. It now uses it.

The exact cause of the affected user's login rejection is **not confirmed** without that attempt's safe Auth diagnostics and hosted dashboard/log access. Confirmed shared-widget defects could block login: a rejected script promise stayed cached permanently, resets could not retry script loading, there was no retry control for terminal widget errors, and automatic widget expiry refresh competed with form-driven reset. The former normal-size widget could be clipped by the form's overflow rule on narrow phones. These defects are fixed. A production key-pair/provider/hostname mismatch remains a possible separate cause, not a verified finding.

## Files and functions changed

| File | Change |
| --- | --- |
| `src/lib/supabase/auth.ts` | `requestPasswordReset(email, captchaToken)` requires a nonblank token and passes it in the supported second-argument SDK options. `authErrorMessage` distinguishes CAPTCHA, transport, credentials, rate limiting, delivery and service failures; avoids account-existence and internal database/key details; explains missing/expired recovery verifiers safely. |
| `src/components/App.tsx` | `AuthPage`, `beginCaptchaAttempt`, and `finishCaptchaAttempt` now cover reset requests alongside login/signup. Proof is consumed synchronously before sending; all outcomes release the guard and recreate the challenge. Rejects proof at 270 seconds, prevents callbacks during requests from supplying another token, adds retry wiring and route-keyed widgets, labels password completion correctly, and keeps request errors visible when a fresh challenge completes. |
| `src/components/TurnstileWidget.tsx` | `loadTurnstile` now times out after 15 seconds and clears failed script/cache state for retry. `TurnstileWidget` recreates on reset, removes old widgets, ignores callbacks after cleanup, handles expiry/interactive timeout, uses one manual refresh owner, invalidates proof at 270 seconds, displays an accurate loading state, provides a retry button disabled during requests, and uses compact sizing for narrow phones. |
| `supabase/config.toml` | Adds exact local recovery callback redirect URLs. Does not change CAPTCHA enablement, password policy, email confirmation, MFA or rate limits. The pre-existing commented local CAPTCHA configuration remains opt-in and does not describe hosted Auth configuration. |
| `docs/turnstile-auth.md` | Corrects reset CAPTCHA assumptions and documents environment-specific dashboard checks, exact production/testing callbacks, and safe staging acceptance. |
| `tests/auth-captcha.test.mjs` | Adds real-SDK wire-format/reset retry, missing-token, network/rate/delivery/error-privacy and missing-PKCE-verifier coverage against mocked fetch. |
| `tests/auth-flow.test.mjs` | Updates the duplicate-signup error assertion for the safe public wording. |
| `tests/auth-captcha.browser.mjs` | Adds isolated rendered-browser coverage using mocked Turnstile/Supabase/app APIs. Browser requests to all other remote services are blocked. Only loopback application origins are allowed. |

## Security properties

Supabase remains the only verifier of authentication CAPTCHA tokens. No additional Siteverify request consumes them, no secret is sent to the browser, and no CAPTCHA bypass or provider change was introduced. Tokens are never automatically replayed after failures or uncertain network outcomes. Form submission locks are synchronous, covering rapid submissions before React renders disabled buttons. Consumed tokens are cleared before the SDK call, and every result requires a new challenge. The 270-second client cutoff leaves 30 seconds below Cloudflare's 300-second token lifetime; Supabase/Cloudflare remain authoritative about expiry and single use. Suspended-tab submissions recheck token age.

Password recovery still exchanges a PKCE code for a session before calling authenticated `updateUser({ password })`. Missing verifier, invalid or expired links cannot authorize a password update. The initiating browser profile must retain its verifier. Password requirements and email verification remain enforced, and MFA/session/rate-limit mechanisms were preserved. Test password changes occurred only against mocked responses for `isolated@example.test`.

Successful reset messaging remains conditional (“If the account exists…”). No raw provider response text is displayed. Logs contain safe status/code/project identifiers and token metadata, never token contents, passwords, secret keys or sessions. A generic server failure cannot prove an SMTP failure: known delivery errors get delivery-specific text; unknown 5xx errors get a temporary-unavailability message.

## Actual validation results

- SDK/regression command: `node --experimental-strip-types --test tests/auth-captcha.test.mjs tests/auth-flow.test.mjs tests/auth-session.test.mjs tests/account-settings.test.mjs tests/terms-acceptance.test.mjs tests/admin-endpoint-auth.test.mjs` — all six files passed. The CAPTCHA file contains five runtime tests, including the SDK-generated recovery PKCE challenge and rejection of callback exchange without a local verifier.
- Browser suite: 16 scenarios passed in Chromium against the final optimized production build with all external services mocked. See the scenario matrix and saved evidence. This validates application behavior, not Cloudflare's live challenge engine, SMTP delivery, or hosted Supabase settings.
- `npm run typecheck` passed.
- `npm run lint` passed with one pre-existing `@next/next/no-img-element` warning in `src/components/admin/ManagementPage.tsx:260`.
- `npm run build` passed, including production compilation, lint/type validation and static page generation; evidence is recorded in `auth-turnstile-evidence-2026-11-11/build.log`.

| Requested scenario | Actual coverage / result |
| --- | --- |
| 1. Login with valid CAPTCHA | Browser success and real-SDK request serialization passed with mocked Auth. |
| 2. Login with expired CAPTCHA | Explicit expiry, timer expiry, and background-tab age rejection passed; no expired proof sent. |
| 3. Login with reused CAPTCHA | Forced resubmission after consumption sent no second request; removed widget callback could not restore proof. Server CAPTCHA rejection is simulated; real Siteverify reuse rejection remains a staging check. |
| 4. Incorrect password | Credential-specific error, consumed proof, and availability of a fresh challenge passed. |
| 5. Password reset with valid CAPTCHA | SDK request body and browser email-instructions transition passed. Actual email delivery not exercised. |
| 6. Reset with expired CAPTCHA | Blocked pending new proof; renewed submission succeeded. |
| 7. Reset after failed attempt | Failed CAPTCHA followed by fresh-token success passed. |
| 8. Rapid submissions | Three immediate form submissions produced one held Auth request; submit/retry buttons stayed disabled. Tested login and reset. |
| 9. CAPTCHA rejection then success | Login/reset recovered without page reload; request bodies contained different tokens. |
| 10. Mobile | Login/reset passed at a 320px touch viewport with no page overflow; compact widget configuration checked through the test double. Actual iOS Safari/Android Chrome and real Turnstile remain staging acceptance. |
| 11. Registration | CAPTCHA serialization, weak-password rejection, and confirmation-required navigation passed; no automatic password-login fallback. |
| 12. Recovery completion | Followed SDK-generated recovery callback, asserted nonempty verifier at PKCE exchange, rejected weak replacement password, completed authenticated update; invalid/missing-verifier callback could not reach update. |
| 13. Network interruption | Login/reset displayed connection guidance, reset challenge, and allowed successful retry. |
| 14. Rate limits | Login/reset 429 responses preserved wait guidance and required a new challenge; SDK tests also distinguish email-delivery limits. No automatic Auth retry. |

Additional browser coverage verifies script-load recovery, terminal widget-error retry, stale callback isolation, proactive expiry, and error recovery without refreshing the page. An initial browser recovery assertion failed because its URL glob matched the callback's `next` query before redirect completion; corrected the harness to follow the SDK-generated callback and assert the exact pathname, then reran successfully. No application PKCE bypass was necessary.

Evidence: `auth-turnstile-evidence-2026-11-11/browser.log`, `regression.log`, `typecheck.log`, `lint.log`, `build.log`.

Browser tooling was downloaded into `/tmp` independently of app dependencies: Playwright 1.58.2 / Chromium 145. Ubuntu 26.04 required the Ubuntu 24.04 browser fallback and three runtime packages extracted into `/tmp`; no system packages were installed. To reproduce, run the app locally and provide an installed Playwright module via `AUTH_BROWSER_MODULE`, browser location via `PLAYWRIGHT_BROWSERS_PATH`, and optional `AUTH_TEST_ORIGIN` (default `http://127.0.0.1:3107`). Run `node tests/auth-captcha.browser.mjs`. The suite requires a configured public Supabase URL/key and a site-key placeholder to render; it mocks all verification endpoints and must never be treated as proof of hosted CAPTCHA configuration.

## Configuration investigation and required administrator action

Local `.env.local` checks, without printing values, confirmed a nonblank non-test Turnstile site key without surrounding whitespace, a Supabase URL, and a public anon/publishable key. No public secret/service-role variable names were detected. Source references use only the public site key in the widget; the app has no custom auth Siteverify call. `.env.example` keeps the Turnstile secret server-only and documents that native verification owns it in Supabase. There is no verified evidence of a secret exposure.

Hosted production/staging environment values, widget hostname lists, matching secrets, Auth logs, SMTP and provider settings were not available through an authenticated dashboard connection. Local configuration and build success cannot establish those facts. No dashboard changes were made.

The administrator must follow the exact settings in [Turnstile authentication setup](turnstile-auth.md#administrator-verification-before-production):

1. In Cloudflare Turnstile, verify the site's key and its matching secret. Allow `aiearn.chat` and `testing--aiearnchat.netlify.app` on the appropriate environment widget(s); also include only aliases that actually serve the frontend. Preserve CAPTCHA.
2. In the matching Supabase project's **Authentication → Bot and Abuse Protection → CAPTCHA**, keep CAPTCHA enabled, select **Cloudflare Turnstile**, and save the matching widget secret if it differs. Never use the frontend site key as that secret.
3. In Supabase **Authentication → URL Configuration**, verify canonical Site URL and exact callbacks for both intended hosts, including `?next=/reset-password`. Full URLs are listed in the setup document. The current client does not opt into experimental flow-ID query appending.
4. In Netlify environment/deploy contexts, confirm build-time public site key and Supabase credentials for production versus testing. Rebuild after public environment changes. A Supabase-only secret correction does not require a browser rebuild, provided the public site key already matches.
5. Verify approved SMTP sender and recovery template, retaining the Supabase verification URL. Keep password policy, confirmation, MFA and rate limits unchanged.
6. Run live acceptance in an isolated CAPTCHA-enabled staging project with a disposable confirmed test account. Verify real login/signup/reset, expiry/reuse rejection, email arrival, callback completion, retry, and actual mobile Safari/Chrome. Collect only safe status/code/time diagnostics for the affected user's prior login; do not request their password or token. Confirm there is no key/hostname/provider mismatch before signing off.

## Deployment readiness

The repository fix is ready for administrator review and staging acceptance. Production readiness remains conditional on the hosted checks and real-service/mobile acceptance above; the affected user's specific login cause remains unconfirmed. **Do not deploy automatically.** Obtain administrator approval before production deployment. No production deployment, account modification, password change, key rotation, or security-setting change has been performed.

References: [Supabase CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha), [Supabase reset options](https://supabase.com/docs/reference/javascript/auth-resetpasswordforemail), [Cloudflare token lifetime/single use](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), [Cloudflare widget lifecycle options](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/widget-configurations/).
