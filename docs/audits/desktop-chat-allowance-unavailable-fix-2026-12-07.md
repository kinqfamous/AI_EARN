# Desktop Chat Allowance Unavailable Fix

**Date:** 2026-12-07  
**Scope:** Dashboard chat entitlement reads, expired-session recovery, focused regression coverage.  
**Production state:** No production account, database, entitlement, balance, or deployment state was read or changed. No migration was applied.

## Root cause

### Verified in code

Desktop `/dashboard` and the mobile chat route `/chat` use the same `AccountApp` state, `GET /api/diamonds?section=chat` endpoint, bearer token from the current Supabase session, `readChatAllowance` response validation, dashboard cache key, and `refreshDiamondBalance` request coordination. Their layout differs, but the entitlement source and normalization are shared. The server derives the user from the verified bearer session and reads `get_authoritative_chat_entitlements`; a missing entitlement is returned as unavailable rather than fabricated.

The shared dashboard reader treated every non-2xx response as a terminal read failure. In particular, a 401 from an expired access JWT was not followed by the Supabase refresh-and-retry flow already used by chat submission. A valid refresh token could therefore coexist with an unavailable allowance display until the user retried or another forced refresh occurred. This is the verified code-level defect fixed here.

### Not verifiable from this workspace

No desktop request trace or production session was available, so the precise response behind the supplied screenshot cannot be confirmed. An expired desktop access token is a plausible trigger for this verified failure path, not a proven fact about that individual report. Other causes such as a database/RPC outage or invalid server payload continue to surface as unavailable and were not attributed to the screenshot.

## Fix

- `src/lib/dashboard/chat-allowance-request.ts` retries the same chat allowance endpoint once after a 401, using the existing Supabase session refresh function. It only sends the refreshed token when it belongs to the same authenticated user.
- `src/components/App.tsx` uses this recovery for chat allowance reads. Non-401 failures, refresh failures, malformed payloads, and responses from an account change do not produce a successful entitlement. The existing Daily Chat Activity UI and Retry control remain unchanged.
- Added `tests/chat-allowance-request.test.mjs` for the shared route contract, response authority, expired-session recovery, no fabricated response on service failure, same-account enforcement, existing retry, and absence of new error UI.

No entitlement RPC, combined chat/reward calculation, membership limit, rolling 30-day cap, UTC reset, subscription stacking/expiry rule, or reservation path changed. Both dashboard and chat continue consuming the same authoritative RPC response through the same parser.

## Validation

- Focused regression suite (`chat-allowance-request`, `free-chat-upgrade`, `dashboard-display-cache`, `chat-allowance-policy`, `subscription-entitlements`, `auth-session`) — passed (6 test files).
- Allowance and authentication API contracts (`diamonds-wallet`, `chat-idempotency`, `chat-reliability-route`, `supabase-server-auth`, `auth-flow`, `auth-confirmation`) — passed (6 test files).
- `npm run lint` — passed.
- `npm run typecheck` — passed after the production build completed. An initial concurrent typecheck overlapped Next.js type generation and reported missing transient `.next/types` files; the sequential rerun passed.
- `npm run build` — passed.
- `git diff --check` — passed.
- Browser regression tests were not run: Playwright is not installed in this workspace. No live desktop/mobile account request could be captured here.

## Limitations

The fix addresses the verified stale/expired access-token recovery defect. It does not establish which failure occurred in the screenshot session, and it does not convert database/API errors into success. A browser run against mocked expired-session auth, or a user-provided desktop network trace, would confirm the screenshot trigger specifically.
