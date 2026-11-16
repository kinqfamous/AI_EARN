# Treasury access and balance visibility audit

Completed locally on 2026-11-13. This report supersedes the earlier treasury report's primary-only **balance visibility** assumption and its outstanding treasury identity isolation requirement. Financial management remains primary-only under every visibility mode. No remote migration, push, or deployment was performed.

## Findings and remediation

| Finding | Resolution |
| --- | --- |
| A treasury owner's ordinary authenticated session could reach wallet, withdrawal and game APIs. Older RPCs could mutate that wallet independently of the treasury API. | Central ordinary/session authentication now rejects registered institutional identities and fails closed if registration cannot be checked. A database wallet trigger independently rejects available-balance debits, new reservations, manual burns, deletion, and identity reassignment without a private exact-delta permit. This also protects existing service-backed ordinary RPCs. |
| Changing the configured treasury could leave an older account unprotected. Staff and treasury identities could overlap. | An append-only registry includes all historical pricing, funding and treasury operation sources. Pricing changes register the new identity while retaining old protection. Wallet locking and a volatile identity lookup protect designation during concurrent activity. Staff/treasury overlap is rejected; existing overlap aborts migration without rewriting balances. |
| Service-role campaign financial RPCs accepted an actor ID but could not verify that actor's fresh MFA. | The legacy public service RPC rejects pricing, exceptional fee refunds, campaign approval/rejection and unused-budget refunds. Their replacement accepts the actual authenticated JWT, derives the primary actor, and checks confirmed account, restrictions, AAL2 and a TOTP AMR timestamp within 300 seconds. It checks freshness again after relevant locks. An inaccessible transaction context supports another check at pricing registration and fee refund execution inside the legacy engine. |
| Existing wallet owner RLS and the generic staff directory exposed institutional balances independently of publication policy. | A restrictive wallet SELECT policy denies direct authenticated treasury-row reads. The generic staff directory excludes treasury identities under every mode. Dedicated aggregate RPCs provide the permitted read surface. Generic reward adjustments targeting treasury accounts are also rejected. |
| Reusing the privileged snapshot for publication would disclose identities, transaction records and audit logs. | Publication uses a separate strict aggregate DTO containing only `available`, `reserved`, `total` and `asOf`. Both the public and staff balance RPCs produce this DTO. The primary snapshot remains primary-only. The public API rejects extra response fields rather than forwarding a privileged snapshot. |
| Visibility and financial authorization needed separate controls. | A singleton setting defaults to Private. Staff permits confirmed, unrestricted moderators to read aggregates; Public permits anonymous reads. Primary reads remain available in all modes. Setting changes require primary fresh MFA, explicit confirmation, a reason and an idempotent operation identifier; immutable setting history and staff audit are retained. No spending decision depends on visibility. |
| The new visibility selector initially overflowed at 320px. | Constrained the form controls and verified mobile and desktop layouts again. |

## Resulting behavior

`/treasury` and `GET /api/public/platform-wallet/balance` provide read-only balance access. Anonymous/nonstaff requests use a database function that checks the current mode is Public. Authorized staff reads forward their own verified JWT into the balance RPC. Private denies moderators; Staff denies nonstaff. Every success/error response is `no-store`. GET/HEAD public access is independent of stale account tokens; mutation origin protections still apply.

Published holdings aggregate current **and historical** registered institutional accounts. They do not include other creators' participant escrow. Reserved treasury holdings are labeled separately. The endpoint never publishes account IDs, staff IDs, individual fee/refund records, audit logs, operation receipts, credentials or controls. Previously published values may have been copied; switching to Private prevents subsequent API reads and refresh clears the page's former value.

The primary administrator's full wallet panel retains its existing transfer, permanent burn, receipt validation, operation recovery and immutable financial history. It adds a distinct visibility form with explicit Public disclosure confirmation and a new MFA challenge for each change. Moderators receive only the aggregate balance component.

## Accounting and liability protection

The additive migration does not reclassify funds or rewrite existing balances/history. Tests compare all wallet rows, Community transfer records and supply counters before and after migration.

Transfers debit available treasury holdings and credit the authenticated primary administrator's personal wallet by the same amount. Burns debit available holdings and increment the existing burn journal and Total Diamonds Burned once, reducing outstanding holdings. No new supply formula or duplicate burn source is introduced.

Legitimate incoming credits, including Community Task fees, remain allowed. Exceptional fee refunds use the existing cap, idempotency and journal checks through the authenticated primary/MFA entrypoint. Historical treasury-created campaigns can settle their existing reserved obligations. The wallet guard permits reserved releases without available debits/new reservations, with a deferred check that the resulting reserved balance equals the existing withdrawal, prediction, Diamond Flip and Community liability journals. This preserves previously committed settlements; it grants no authority to start a new spend. Pending claims, unresolved proofs and live slot obligations retain the existing campaign protections. Private permits match the complete before/after wallet amounts, transaction and backend; arbitrary caller-set configuration values cannot authorize them. Successful operations leave no permit or session-context rows behind.

## Executed verification

| Check | Result / evidence |
| --- | --- |
| New disposable PostgreSQL treasury security scenarios | **8 groups passed**: roles under every visibility, anonymous aggregate whitelist, immediate publication revocation, restricted staff, primary fresh MFA/AAL1/stale-MFA checks, old service RPC denial, owner RLS, direct service-equivalent table mutations, direct private RPC denial, forged GUC, reserved journal manipulation, staff assignment, fees/refunds, historical escrow, source changes, exact supply and private context cleanup. `platform-wallet-evidence/treasury-security-db.log` |
| Integrated campaign SQL regressions with migrations IV and V | **17 groups passed**, including concurrent funding/claiming, pending claims, unresolved-proof refund blocking, exceptional refund replay, retained historical evidence, escrow and public supply reconciliation. `platform-wallet-evidence/security-campaigns-db.log` |
| Browser fixtures | **17 groups passed**: 320/390/768/1280px light/dark, transfer, burn, MFA failure, response-loss receipt recovery, reload retry with same identifier, all visibility settings with fresh MFA, anonymous publication/revocation at 320/1280px, moderator control exclusion. `platform-wallet-evidence/security-browser-tests.log`; screenshots `public-treasury-320.png`, `public-treasury-1280.png` and existing burn screenshots |
| Focused treasury/campaign API, validation and ordinary-wallet authentication tests | **14 passed**. `platform-wallet-evidence/security-api-tests.log` |
| Complete automated regression suite | **336 tests: 334 passed; 2 known pre-existing failures remain.** `platform-wallet-evidence/security-full-tests.log` |
| TypeScript, production build, lint | Passed. Lint retains the existing `ManagementPage.tsx` `<img>` warning. `security-typecheck.log`, `security-build.log`, `security-lint.log` |
| Whitespace check | `git diff --check` passed. |

The new API tests exercise anonymous publication, private denial, strict DTO rejection, no-store responses, staff bearer forwarding, primary/MFA visibility enforcement and campaign finance session forwarding. The ordinary diamonds API regression now also verifies that treasury identity and registry-outage checks stop individual wallet reads. Existing API mocks explicitly identify their fixtures as non-treasury users; no production gate was weakened to keep tests passing.

Reproduce the SQL checks using the guarded local runners:

```sh
TREASURY_SECURITY_TEST_TARGET=disposable-local-postgres npm run test:treasury-security-db
CAMPAIGNS_TEST_TARGET=disposable-local-postgres CAMPAIGNS_INCLUDE_PLATFORM_WALLET=true CAMPAIGNS_INCLUDE_TREASURY_SECURITY=true npm run test:campaigns-db
```

The runners verify the dedicated `/tmp/earning-pg` Unix socket, `/tmp/earning-pg/data` and disabled TCP listeners. Each creates/drops its own database and ignores application database URLs. Browser/auth requests are synthetic intercepted fixtures; no real transfer, burn or MFA challenge was sent to Supabase.

## Remaining release blockers and limits

1. **Migration/deployment deliberately pending.** Review and apply `202611130005_treasury_access_visibility.sql` to staging only after its existing admin/campaign/treasury dependencies. Migration V must precede the new application code: new authentication fails closed without its registry RPC. Old service-only campaign finance calls intentionally stop after V, so coordinate the application cutover. Nothing was pushed or applied remotely.
2. **Production identity/data preflight remains unverified.** Confirm the existing unique primary role belongs to the trusted configured administrator, the API trusted admin email matches, and all current/historical institutional sources are separate from staff. Migration aborts for overlap; resolving an actual overlap requires a separately reviewed data plan. Verify real reserved journals reconcile before release; inconsistent historical obligations will fail closed during settlement rather than being silently rewritten.
3. **Live Supabase staging verification remains required.** Local SQL injects fixture JWT claims. Verify actual Supabase-signed primary/moderator/user tokens, fresh and expired TOTP AMR timestamps, PostgREST grants/schema exposure, RLS and anonymous publication/revocation on staging. Keep `campaign_private` outside exposed schemas. Real production credentials, data and MFA were not accessed in this audit.
4. **Two existing regression failures remain:** `earn-more-notifications.test.mjs` has the previously documented brittle source-slice assertion; `prediction-remediation.test.mjs` expects a scheduler flag where the existing scheduler sends `{}`. They also failed before this security update and were not changed here. A completely green release gate remains blocked until these are resolved separately.

No additional unresolved treasury defect was reproduced by the local scenarios above. Live environment behavior and production data integrity remain outside that local verification boundary.
