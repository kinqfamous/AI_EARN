# Tasks, quests and community implementation plan

Recorded before source/schema edits, 2026-11-13. No remote database changes, pushes or deployments authorized.

## Audit and dependency map

- `src/components/EarnMorePage.tsx`: Games and legacy social task discovery. Preserve game JSX, settlement, access controls and polling. Extend only task discovery.
- `SocialTaskPage.tsx`, `admin/SocialTasksPanel.tsx`, `/api/social-tasks`, `/api/admin/social-tasks`, migration `202611090001`: immutable legacy X submissions, final reviews and direct audited mint on approval. Keep these records and their semantics; never backfill entitlements for already rewarded users.
- Existing admin Tasks route `/admin/social-tasks`, `ManagementPage.tsx`, `admin/auth.ts`: verified sessions, primary super-admin identity, MFA and restricted-account gates. Extend this panel; add separate community management with operational moderator access.
- `diamond_wallets` is authoritative. `admin_adjust_diamonds` writes support-compensation mint records and credits atomically. Public minted totals include these records. New official claims reuse that function with entitlement UUID idempotency keys.
- `crypto_payments` + `payment_intents`: approved verified Solana purchase evidence, unique signature, plan and block/review times. `user_subscriptions` retains the existing three-plan and same-plan limits. Never award for active status alone.
- `referral_relationships`, `auth.users.email_confirmed_at`, `chat_reward_requests`: authoritative attribution, confirmation and successful eligible chat evidence; preserve lifetime referral commissions. Restriction checks exclude abusive participants/referrals.
- `user_notifications`, immutable `admin_audit_logs`, existing admin navigation counters and visibility-aware refresh patterns are reusable. New workflows use explicit refresh and bounded pagination, no new polling.
- Existing Netlify schedules settle games/referrals/expire subscriptions/send emails. Campaign enforcement will check database time on every write and record open intervals, requiring no deadline cron.
- Existing supply: lifetime minted minus burned, locked wallet reservations plus external game/referral obligations. Community escrow reserves creator wallet diamonds; separate signed transfer journal is added to reservation reconciliation once only. Fees transfer into a configured real platform wallet.
- Existing UI: `card`, `earn-activity-grid`, `btn`, `btn-primary`, light/dark global variables, Diamond Loader. Preserve branding and responsive grids.
- Existing uncommitted roadmap changes are user-owned and must be preserved.

## Ordered implementation

1. Add normalized definitions/requirements, immutable versions/windows, participation/progress, submissions/reviews, entitlements/claims and service-only RPCs with audit/RLS. Seed Quest 001 as a draft only.
2. Extend existing Tasks admin panel and legacy lifecycle controls. Preserve legacy review behavior.
3. Add configurable task/quest builder, authoritative qualification based on recorded events and campaign windows, independent idempotent claims and history access.
4. Add disabled-by-default configurable community pricing, quote locking, funding/escrow, review/reservation, transfer claims and refunds; test with disposable local PostgreSQL, including concurrent connections.
5. Add dedicated community creation/detail/history views and landing section, then separate admin review/pricing/refund controls.
6. Run typecheck/lint, focused database/security tests and existing financial/game regressions. Document actual results and remaining limits in final report.

## Financial invariants

Official issuance is serialized per campaign, bounded by per-requirement, per-user and campaign caps, and uses the existing authorized mint pipeline only at claim. Approved entitlements survive closure/expiration/hide/archive/delete. Community funding and all payouts/refunds are wallet transfers; available + reserved remains conserved. Approved and pending proof liabilities cannot be refunded. Fee is recognized only at activation; rejection before activation refunds fully. Pricing uses exact basis points and ceiling division. Funded configurations are immutable. External proof requires manual review; no checkbox verifies an external event. Paid engagement categories remain disabled pending documented policy authorization.

## Migration / repair

Additive migration only; no replacement of legacy social/referral/subscription records. Review SQL and run disposable tests before applying to staging. Never automatically apply to production. Forward repair: close and hide campaigns, disable new community funding, retain timely reviews and outstanding claims, reconcile journal against reserved wallets, fix via reviewed additive migration. Do not down-migrate financial history.
