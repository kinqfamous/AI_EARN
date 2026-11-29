# AI EARN API and infrastructure consumption inventory

**27 November 2026 · Static inventory of the local candidate**

Deployment routing, active schedules, quotas, operational logs, memory and billing are unverified. Unless a different exception is specified, browser actions invoke one Next handler per request and server integrations run conditionally inside that invocation.

## Browser requests and recurring work

| Location | Operation and trigger | Frequency and lifecycle |
| --- | --- | --- |
| `App.tsx` | `POST /api/activity/heartbeat` on signed-in shell and engagement | 45-second tick, about 1.33/minute. 40-second local gate, coordinated across tabs, 90-second inactivity gate, visible only, cleanup and sign-out handling. |
| `App.tsx` | `GET /api/maintenance` on eligible shell routes | Mount, 30 seconds, visibility and focus. Visible-only and same-effect single-flight, with cleanup. User UX signal. Protected mutations check maintenance separately. |
| `App.tsx` | Wallet sections, earnings and membership display refresh | Mount, invalidation, cross-tab and focus/visibility. Query paths use freshness/in-flight controls. Actual cross-feature overlap is unmeasured. |
| `App.tsx` | `GET /api/payments/[paymentIntentId]` while an invoice is pending | Immediate then 10 seconds, visible only, guarded against overlap, with cleanup/abort. Explicit check or claim can trigger further status reads. |
| `App.tsx` | Username availability | Debounced registration field changes. Cancels stale request. No steady timer. Two RPCs on accepted check. |
| `NotificationBell.tsx`, `useNotifications.ts` | General and Earn More notification reads | Independent 30-second visible polls, with visibility and some focus/invalidation refreshes. Clean up timers. Approx. two calls/minute per separately mounted stream. |
| `useAdminNavigationNotifications.ts` | Admin unread/pending categories | 60 seconds plus visibility/initial refresh, visible only and cleaned up. Endpoint fans out to counts and authorization. |
| `ManagementPage.tsx`, `EmailManagementPanel.tsx` | Active management data and email lists | 30-second polls on relevant views, plus visibility, with cleanup. Per-panel overlap and active tab measurements remain open. |
| `AdminOperationsCenterFrame.tsx` | Bridge session refresh | Five minutes with cleanup. Browser iframe and independent reporting loads depend on invocation. |
| `PlanEconomicsPanel.tsx` | Economics reads | Focus/visibility and one scheduled re-read at the next rule transition, with cleanup. |
| `EarnMorePage.tsx` | Predict Number current round | 10-second tick on game view and visibility refresh. UI second timer is separate. |
| `DiamondFlipPage.tsx` | Snapshot, status and history | Conditional 15-second snapshot and history streams plus bounded four-attempt status checking, visible/cleaned up. Recovery POST and business events can also trigger wallet/history reads. Preserve pending-operation guarantees. |
| `DiamondSpinPage.tsx`, `StakePage.tsx` | Activation and on-screen timing | Spin uses a scheduled read at activation. Stake countdown is local. Animation timers are local. |
| `LeaderboardPage.tsx` | Public list or payouts and signed-in personal row | 30 seconds plus visibility/focus and pagination, with abort on superseded work. Up to two reads/refresh. |
| `SupplyDashboard.tsx` | Roadmap supply and ecosystem statistics | Mount, five-minute TTL and visibility-gated refresh. Fetch/cleanup guards exist. Up to two reads per full refresh. |
| `useDailyChat.ts` | Day/allowance and conversation reads | Navigation, UTC day, eligible online/visibility events and chat actions. Cleans up listeners and aborts stale requests. Live reads per journey are unmeasured. |
| `useCampaignListing.ts`, `PromptLibrary.tsx` | Campaign list and prompt entitlement/list reads | Initial/view/filter and visibility-triggered reads. Prompt day-boundary timers apply. Campaign countdown is local. |
| Supabase Auth SDK | Refresh, token verification and browser persistence | Session lifecycle/events, SDK-managed refresh and storage policy. Credentials scoped per build. Direct application Postgres Realtime subscriptions were not identified in source. |

The [performance register](aiearn-performance-optimization-register.md) gives the modeled request volumes and trade-offs. Source also contains visual timers, animation cleanup, abort deadlines and one-shot PDF URLs, which do not represent fixed recurring network calls.

## Workers and schedules

| Netlify function | Trigger / declared ticks per day | Target and impact |
| --- | --- | --- |
| `prediction-rounds-scheduled` | Every minute / 1,440 | Prediction tick, round transitions and recovery. Financial timing-sensitive. |
| `send-emails-scheduled` | Every minute / 1,440 | Supabase email sender with scheduler auth. Conditional Resend delivery and backoff. |
| `diamond-flip-scheduled` | Every five minutes / 288 | Diamond Flip tick and financial recovery. |
| `careers-reservations-scheduled` | Every five minutes / 288 | Service-role Careers reconciliation RPC, batch 100. |
| `campaigns-scheduled` | Hourly / 24 | Campaign transitions and notifications, bounded batches. |
| `expire-subscriptions-scheduled` | Hourly / 24 | Supabase Edge Function for expiry. |
| `settle-referrals` | Hourly / 24 | Prior UTC date settlement, bounded transient retry. |
| `prompt-library-trending` | Hourly at :15 / 24 | Internal worker auth and report refresh when enabled. |
| `prompt-library-daily` | Midnight UTC / 1 | Daily generation via internal endpoint and configured feature switch. |

Total **3,553 declared ticks/day**. Ticks are computed from repository cron declarations. Function calls, useful work, net compute and deployment contexts require logs. No repository SQL `cron.schedule` declaration surfaced. Independently configured database cron is unknown.

`scripts/withdrawal-worker.mjs` is a separate opt-in execution worker with payout gating and configured production treasury requirements. Its execution cadence and host were unavailable. Supabase Edge Functions include `send-emails`, `expire-subscriptions` and event-driven `resend-webhook`. IndexNow is a deploy plugin and admin API action. Neither is a periodic user request. Build-time work includes PDF runtime asset preparation and server bundle cleanup.

## External integrations

| Service | Triggers and credentials | Consumption and operational behavior |
| --- | --- | --- |
| Supabase | Auth, database reads/writes, RPC, private Storage and Edge Functions. Browser publishable credentials, session bearer and server service role. | Per request/worker. Per-path deadlines, cache and page limits. Query cardinality and plan-level capacity unknown. |
| Gemini | Chat, daily prompt generation, Careers CV/extraction and personalized matching work, server API key. | Normal chat one stream; bounded retry/abort and request/body limits; fallback/semantic and token budgets need live evidence. Careers browsing does not call Gemini. |
| Helius / Solana RPC | Payment checks, webhook processing and withdrawal verification. RPC API key or configured endpoint; separate webhook credentials. | Typical verification requests signature status and transaction after finality. Additional retry/recovery is conditional. No commands were broadcast during review. |
| Jooble Nigeria / Himalayas | Staff inventory refresh and personalized discovery. Key-in-path and bearer respectively. | Provider quotas, response bounds, abort deadline and active request coordination in source. Live delivery, retention, rate limits and vendor credit usage unverified. |
| Google OAuth | Google login and onboarding through Supabase. Provider credentials are deployment settings. | Per initiated sign-in. Scope, callback allowlist and session behavior need provider control-plane evidence. |
| Cloudflare Turnstile | Login, registration, recovery and OAuth entry with site key and server proof validation. | Challenge and server verification per protected flow. Effective provider policy and availability unverified. |
| Resend / Supabase Auth email | Scheduled transactional and marketing delivery, webhook, verification and reset. | Bounded worker, provider timeouts and webhook authentication path. No mail sent by audit. Review quotas, consent and retry in isolated provider account. |
| IndexNow, Solscan and job application links | Deployment/admin submission, public outbound navigation. | IndexNow has timeout/retry and public verification file. Link clicks are user-directed outbound navigation and are outside recurring compute model. |

## Deployment and isolation

Anonymous public HTTP confirmed both aliases were reachable. Twelve same-origin homepage scripts were sampled on each deployment. The aggregate asset fingerprints differ while the browser Supabase reference matches. Historical documentation also records past equality of server credentials. No current server environment values were inspected. With shared browser Auth targeting, staging sessions and direct browser data access can reach the production-side project through whichever policies are effective there. Server writes, jobs, email, provider budgets and financial flags require separate verification.

1. Obtain a read-only matrix of active Netlify deploy IDs, contexts, effective server and browser project identities, and scheduler presence. Compare credential identity without copying values.
2. If authorized, create or designate a separate Supabase project, replay migrations against synthetic data, and set testing-only Auth redirect settings and private Storage. Keep all hosted financial, external-message and provider credentials scoped to the proper project and test plan.
3. Rebuild testing with separate browser and server project identities, validate isolation using synthetic data, configure staging schedules and SEO directives explicitly, then verify production routing and permissions independently. Cleanup and verification should cover historical deploy aliases and shared runtime variables.

Public Treasury is intentionally retired by commit `0495dc1` and returns HTTP 404 on both hosts. The Roadmap supplies separate public Treasury/supply disclosures. The testing alias serves a production-referencing robots/sitemap response without staging noindex headers on sampled HTML. Changes to deployment settings and SEO require approval.

## API route index

Generated from App Router `route.ts` files and their direct HTTP method exports. Admin routes follow staff/MFA policy where required. Listing a method does not attest to effective hosted permissions.

| Method | Path |
| --- | --- |
| GET, POST | `/api/account/deletion` |
| POST | `/api/activity/heartbeat` |
| GET, POST | `/api/admin/access` |
| GET, POST | `/api/admin/account-deletions` |
| GET | `/api/admin/analytics` |
| GET, POST | `/api/admin/campaigns` |
| GET, POST | `/api/admin/careers` |
| POST | `/api/admin/chat-quota-reset` |
| GET, PATCH | `/api/admin/diamond-flip` |
| GET, POST | `/api/admin/diamond-spin` |
| GET, POST | `/api/admin/email` |
| GET, POST | `/api/admin/enforcement` |
| GET, POST | `/api/admin/feedback` |
| GET, POST | `/api/admin/fraud` |
| POST | `/api/admin/indexnow` |
| GET, POST | `/api/admin/knowledge/releases` |
| GET, POST | `/api/admin/knowledge` |
| GET, PATCH | `/api/admin/maintenance` |
| GET, POST | `/api/admin/navigation-notifications` |
| GET, POST | `/api/admin/notifications` |
| GET | `/api/admin/operations/records` |
| GET | `/api/admin/operations` |
| GET | `/api/admin/overview` |
| GET, POST | `/api/admin/payments` |
| GET, POST | `/api/admin/plans` |
| GET, POST | `/api/admin/platform-wallet` |
| POST | `/api/admin/prediction/cancel` |
| GET | `/api/admin/prediction/entries` |
| POST | `/api/admin/prediction/retry` |
| POST | `/api/admin/prediction/rounds` |
| GET, PATCH | `/api/admin/prediction` |
| GET, POST, PATCH, DELETE | `/api/admin/promotions` |
| GET, POST | `/api/admin/prompts` |
| POST | `/api/admin/rewards` |
| GET, PATCH, POST | `/api/admin/social-tasks` |
| GET | `/api/admin/subscriptions` |
| GET, POST, DELETE | `/api/admin/team` |
| GET | `/api/admin/users` |
| GET, POST | `/api/admin/withdrawals` |
| GET, POST | `/api/auth/google` |
| GET, POST | `/api/campaigns` |
| POST, GET | `/api/careers/available` |
| GET, POST | `/api/careers` |
| GET, POST, DELETE | `/api/chat/history` |
| GET, POST | `/api/chat` |
| GET | `/api/diamond-flip/history` |
| GET, POST | `/api/diamond-flip` |
| GET, POST | `/api/diamond-spin` |
| GET | `/api/diamonds` |
| POST | `/api/earn-more/claim` |
| POST | `/api/earn-more/entries` |
| GET | `/api/earn-more/history` |
| GET, PATCH | `/api/earn-more/notifications` |
| GET | `/api/earn-more/results/[roundId]/winners` |
| GET | `/api/earn-more/results` |
| GET | `/api/earn-more` |
| POST | `/api/earn-more/terms` |
| GET | `/api/earn-more/winners` |
| GET, POST | `/api/email/subscribe` |
| GET, POST | `/api/email/unsubscribe` |
| GET, POST | `/api/feedback` |
| POST | `/api/internal/prompt-library` |
| GET | `/api/leaderboard/me` |
| GET | `/api/leaderboard/payouts` |
| GET | `/api/leaderboard` |
| GET | `/api/maintenance` |
| GET, PATCH | `/api/notifications` |
| POST | `/api/payments/[paymentIntentId]/check` |
| POST | `/api/payments/[paymentIntentId]/claim` |
| POST | `/api/payments/[paymentIntentId]/manual-review` |
| GET | `/api/payments/[paymentIntentId]` |
| POST | `/api/payments/create-intent` |
| GET | `/api/plans` |
| GET, PUT | `/api/profile/email-preferences` |
| GET, PATCH | `/api/profile/payout-visibility` |
| GET, PUT | `/api/profile/settings` |
| PATCH | `/api/profile/username` |
| GET, POST | `/api/prompts` |
| GET | `/api/public/platform-info` |
| GET | `/api/public/platform-wallet/balance` |
| GET | `/api/public/roadmap/ecosystem-stats` |
| GET | `/api/public/roadmap/supply` |
| POST | `/api/referrals/attribute` |
| POST | `/api/referrals/claim` |
| GET | `/api/referrals` |
| GET, POST | `/api/social-tasks` |
| GET | `/api/stake/history` |
| GET | `/api/stake/results` |
| GET, POST | `/api/stake` |
| GET | `/api/usernames/availability` |
| POST | `/api/webhooks/helius` |
| GET, POST | `/api/withdrawals` |

## Isolated PostgreSQL inventory

All 113 repository migrations replayed against a disposable PostgreSQL model with minimal Supabase Auth and Storage stubs. Catalog counts and grants below are local. The complete platform includes Supabase-managed internals and operator-configured database objects outside that model. Effective hosted catalog, index use, backup coverage and statistics remain unverified.

| Object | Fixture count |
| --- | ---: |
| App tables and views | 202 |
| App routines, including overloads | 386 |
| App security-definer routines | 293 |
| User-defined triggers | 89 |
| Row policies | 42 |

<details>
<summary>Relations</summary>

**account_closure_private**

`diamond_burns`, `requests`.

**aiearn_auth_private**

`google_onboarding`.

**campaign_private**

`treasury_financial_context`, `treasury_wallet_permits`.

**careers_private**

`available_allocations`, `available_inventory`, `available_refresh`, `available_selections`, `cvs`, `discoveries`, `drafts`, `entitlements`, `extraction_budget`, `feedback`, `file_operations`, `financial_burns`.

`jobs`, `operations`, `profiles`, `provider_cache`, `provider_usage`, `settings`, `uploads`.

**fraud_private**

`activity_rule_checks`, `alert_reads`, `alerts`, `audit`, `cases`, `events`, `monitoring_health`, `network_groups`, `network_observations`.

**game_private**

`diamond_flip_budgets`, `diamond_flip_seeds`, `diamond_flip_totals`, `diamond_spin_admin_operations`, `diamond_spin_crown_rewards`, `diamond_spin_crown_usage`, `diamond_spin_entitlements`, `diamond_spin_fee_carry`, `diamond_spin_gold_rewards`, `diamond_spin_ledger`, `diamond_spin_promotion_claims`, `diamond_spin_promotion_events`.

`diamond_spin_promotions`, `diamond_spin_reel_models`, `diamond_spin_results`, `diamond_spin_settings`, `diamond_spin_terms`, `prediction_seeds`, `stake_consolidation_accounts`, `stake_consolidation_runs`, `stake_fundings`, `stake_games`, `stake_ledger`, `stake_operations`.

`stake_pools`, `stake_positions`, `stake_unstakes`.

**prompt_private**

`batches`, `categories`, `favorites`, `launches`, `paid_readers`, `prompts`, `settings`, `trending`, `unlocks`.

**public**

`account_enforcement_events`, `account_settings`, `admin_audit_logs`, `admin_chat_quota_resets`, `admin_notification_events`, `admin_notification_reads`, `admin_operations_audit_events (view)`, `admin_platform_settings`, `admin_reward_adjustments`, `admin_setting_history`, `admin_staff_roles`, `ai_knowledge_entries`.

`ai_knowledge_history`, `ai_knowledge_public`, `ai_knowledge_releases`, `ai_knowledge_revision`, `ai_knowledge_sync_events`, `ai_knowledge_sync_sources`, `ai_roadmap_public`, `ai_roadmap_sync_history`, `broadcast_notification_recipients`, `broadcast_notifications`, `campaign_recipients`, `campaign_user_audit_events`.

`chat_conversations`, `chat_messages`, `chat_reward_ledger`, `chat_reward_requests`, `community_funding`, `community_pricing`, `community_refund_requests`, `community_transfers`, `crypto_payments`, `daily_chat_usage`, `diamond_flip_claims`, `diamond_flip_config`.

`diamond_flip_flips`, `diamond_flip_ledger`, `diamond_flip_pool`, `diamond_flip_positions`, `diamond_flip_terms`, `diamond_flip_terms_acceptances`, `diamond_flip_testers`, `diamond_flip_withdrawals`, `diamond_wallets`, `earn_activities`, `earn_more_activity_views`, `earning_campaigns`.

`earning_claims`, `earning_entitlements`, `earning_investigations`, `earning_participations`, `earning_progress`, `earning_requirements`, `earning_reviews`, `earning_submissions`, `earning_templates`, `earning_versions`, `earning_windows`, `eligible_chat_earning_events`.

`email_action_rate_limits`, `email_action_tokens`, `email_campaigns`, `email_consent_events`, `email_delivery_logs`, `email_outbox`, `email_preferences`, `email_suppressions`, `email_template_versions`, `email_templates`, `email_webhook_events`, `feedback_admin_notes`.

`feedback_submissions`, `leaderboard_earning_events (view)`, `legacy_chat_conversations`, `legacy_chat_imports`, `legacy_chat_messages`, `membership_plan_versions`, `membership_plans`, `membership_reward_policy_cancellations`, `membership_reward_policy_eligible_versions (view)`, `membership_reward_policy_schedules`, `membership_reward_policy_versions`, `payment_intents`.

`payment_manual_review_submissions`, `payment_review_audit`, `platform_wallet_attempts`, `platform_wallet_identities`, `platform_wallet_operations`, `platform_wallet_security_settings`, `platform_wallet_visibility_history`, `prediction_allocations`, `prediction_config`, `prediction_entries`, `prediction_fee_burns`, `prediction_refunds`.

`prediction_rounds`, `prediction_settlements`, `prediction_terms`, `prediction_terms_acceptances`, `prediction_wallet_ledger`, `prediction_winner_notification_config`, `profiles`, `referral_commission_events`, `referral_daily_settlements`, `referral_profiles`, `referral_relationships`, `referral_reward_ledger`.

`referral_settlement_sources`, `reward_policy_activation_audits`, `social_task_submissions`, `social_tasks`, `subscription_promotion_audit`, `subscription_promotion_plans`, `subscription_promotion_redemptions`, `subscription_promotion_versions`, `subscription_promotions`, `subscription_reward_allocations`, `subscription_reward_policy_activation`, `terms_acceptances`.

`user_daily_activity`, `user_notifications`, `user_presence`, `user_subscriptions`, `username_availability_rate_limits`, `username_migration_log`, `withdrawal_admin_audit`, `withdrawal_admins`, `withdrawal_payout_attempts`, `withdrawal_public_payout_events`, `withdrawal_settings`, `withdrawal_wallet_ledger`.

`withdrawals`.

</details>

<details>
<summary>Routine names grouped by schema</summary>

**account_closure_private**

`burn_remaining_diamonds`, `financial_blockers`, `reject_closed_wallet_write`.

**campaign_private**

`accepting`, `assert_treasury_financial_context`, `audit`, `earning_command_core`, `eligible`, `entitle`, `gate`, `guard_treasury_adjustment`, `guard_treasury_wallet`, `in_window`, `legacy_guard`, `lifecycle_notifications`.

`original_user_restriction`, `payment_reversal`, `permit_treasury_delta`, `platform_wallet_access`, `platform_wallet_attempt`, `platform_wallet_snapshot_core`, `prevent_treasury_staff`, `qualify`, `queue_notification`, `reconcile_treasury_reserve`, `register_treasury`, `transfer`.

`treasury_balance_aggregate`.

**careers_private**

`check_wallet_maintenance`, `guard`, `listing_closed`, `publish_scanned_job`, `reconcile_expired_operation`, `record_financial_burn`, `record_job_discovery`, `reject_financial_burn_change`, `release_expired`, `tier`.

**fraud_private**

`account_names`, `can_review`, `dashboard_page`, `direct_account_links`, `evaluate_committed_rules`, `health_summary`, `network_case_visible`, `network_details`, `observe_network`, `prune_monitoring`, `read_activity`, `read_attempt_rule`.

`read_committed_rule`, `read_committed_signal`, `read_coordinated_referral_rewards`, `record_health`, `require_service`, `require_staff`, `sample_activity`, `save_assessment`, `save_rule_finding`, `unread_count`, `visible_case`.

**game_private**

`diamond_flip_admin_internal`, `diamond_flip_claim_guard`, `diamond_flip_claim_result`, `diamond_flip_entry_guard`, `diamond_flip_fee`, `diamond_flip_fee_snapshot_guard`, `diamond_flip_liquidity_internal`, `diamond_flip_max_wager`, `diamond_flip_protocol_guard`, `diamond_flip_quote_carry_guard`, `diamond_flip_rebuild_totals`, `diamond_flip_reconciled`.

`diamond_flip_reconciled_deep`, `diamond_flip_release`, `diamond_flip_seed_guard`, `diamond_flip_state`, `diamond_flip_totals_trigger`, `diamond_spin_active`, `diamond_spin_admin_guard`, `diamond_spin_category`, `diamond_spin_crown_remaining`, `diamond_spin_fraction_position`, `diamond_spin_grant_gold`, `diamond_spin_grid`.

`diamond_spin_matches`, `diamond_spin_primary`, `diamond_spin_promotion_eligible`, `diamond_spin_require_exact_receipt`, `diamond_spin_result`, `diamond_spin_split_payout`, `diamond_spin_uniform`, `prediction_draw`, `stake_apply_pool_pnl`, `stake_entry_guard`, `stake_flip_claim_fee_guard`, `stake_funding_split`.

`stake_general_allocation`, `stake_reconciled`, `stake_reserve`, `stake_settle`.

**prompt_private**

`available`, `day`, `metadata`, `normalized`, `paid`.

**public**

`activate_subscription_from_intent`, `admin_adjust_diamonds`, `admin_ai_knowledge_release_state`, `admin_approve_account_deletion`, `admin_assign_moderator`, `admin_bootstrap_primary`, `admin_cancel_subscription_reward_policy`, `admin_cancel_subscription_reward_policy_internal`, `admin_confirm_withdrawal_absent`, `admin_delete_subscription_promotion`, `admin_email_campaign_delivery_stats`, `admin_email_marketing_analytics`.

`admin_enforce_account`, `admin_feedback_queue`, `admin_list_account_deletion_requests`, `admin_management_overview`, `admin_mark_broadcast_notification_read`, `admin_mark_navigation_notifications_read`, `admin_navigation_notification_counts`, `admin_operations_snapshot`, `admin_operations_users`, `admin_preview_broadcast_notification`, `admin_publish_membership_plan_version`, `admin_publish_membership_plan_version_internal`.

`admin_publish_subscription_reward_policy`, `admin_publish_subscription_reward_policy_internal`, `admin_record_manual_withdrawal`, `admin_refund_withdrawal`, `admin_reset_daily_chat_quota`, `admin_retry_withdrawal_payout`, `admin_review_withdrawal`, `admin_revoke_moderator`, `admin_reward_policy_state`, `admin_rollback_ai_knowledge_release`, `admin_save_ai_knowledge`, `admin_schedule_initial_reward_policy_activation`.

`admin_schedule_initial_reward_policy_activation_internal`, `admin_search_users`, `admin_send_broadcast_notification`, `admin_send_user_notification`, `admin_set_withdrawal_actor`, `admin_subscription_revenue`, `admin_sync_ai_knowledge_release`, `admin_update_feedback`, `admin_update_maintenance`, `admin_update_withdrawal_settings`, `admin_upsert_subscription_promotion`, `admin_user_activity_metrics`.

`admin_user_is_restricted`, `ai_knowledge_project`, `ai_knowledge_require_primary`, `ai_knowledge_sensitive`, `ai_validate_feature_metadata`, `ai_validate_roadmap_metadata`, `allow_email_action_attempt`, `allow_username_availability_check`, `approve_withdrawal_refund`, `assign_subscription_reward_bucket`, `assign_subscription_reward_bucket_before_crown`, `associate_manual_usdc_payment`.

`capture_admin_notification_event`, `capture_completed_public_payout`, `capture_feedback_admin_notification`, `careers_admin`, `careers_allow_extraction`, `careers_available_jobs`, `careers_available_refresh`, `careers_begin`, `careers_change`, `careers_file`, `careers_finish`, `careers_provider_request`.

`careers_public`, `careers_read`, `careers_reconcile_expired`, `careers_register_upload`, `careers_save_profile`, `careers_stock_himalayas`, `check_username_availability`, `claim_email_outbox`, `claim_referral_rewards`, `commit_referral_attribution`, `complete_eligible_chat_reward`, `complete_google_onboarding`.

`confirm_marketing_email_invitation`, `confirm_withdrawal_payout_absent`, `count_marketing_email_subscribers`, `count_verified_email_users`, `create_email_action_tokens`, `create_email_campaign`, `create_operational_email_notice`, `create_profile_for_auth_user`, `create_referral_profile_for_user`, `create_usdc_payment_intent`, `create_usdc_payment_intent_with_promotion`, `credit_stacked_chat_reward`.

`credit_stacked_chat_reward_legacy_internal`, `diamond_flip_abandon`, `diamond_flip_accept`, `diamond_flip_accept_terms`, `diamond_flip_admin`, `diamond_flip_availability`, `diamond_flip_budget`, `diamond_flip_claim`, `diamond_flip_claim_preview`, `diamond_flip_diagnostics`, `diamond_flip_finalize`, `diamond_flip_liquidity`.

`diamond_flip_prepare`, `diamond_flip_recent_history_page`, `diamond_flip_reconciliation`, `diamond_flip_recover_round`, `diamond_flip_retry`, `diamond_flip_set_preference`, `diamond_flip_snapshot`, `diamond_flip_snapshot_pre_consolidation`, `diamond_flip_tick`, `diamond_spin_accept_terms`, `diamond_spin_admin`, `diamond_spin_admin_pre_consolidation`.

`diamond_spin_admin_search`, `diamond_spin_availability`, `diamond_spin_claim_promotion`, `diamond_spin_financial_audit`, `diamond_spin_play`, `diamond_spin_promotions`, `diamond_spin_redeem_gold`, `diamond_spin_snapshot`, `diamond_spin_snapshot_pre_consolidation`, `earn_more_mark_prediction_viewed`, `earning_command`, `earning_expire`.

`earning_financial_command`, `earning_legacy_lifecycle`, `earning_seed_quest`, `earning_snapshot`, `email_financial_event_trigger`, `email_password_change_trigger`, `email_template_version_before_update`, `email_template_version_snapshot`, `enforce_active_subscription_limit`, `enforce_google_data_access`, `enqueue_transactional_email`, `expire_due_subscriptions`.

`fail_withdrawal_preparation`, `finalize_verified_withdrawal`, `fraud_account_batch`, `fraud_assign_case`, `fraud_case_details`, `fraud_compare_accounts`, `fraud_dashboard`, `fraud_dashboard_page`, `fraud_independent_page`, `fraud_notification_counts`, `fraud_process_activity`, `fraud_record_attempt`.

`fraud_record_committed_signal`, `fraud_review_case`, `fraud_sample_activity`, `fraud_save_assessment`, `fraud_shared_ip_page`, `generate_referral_code`, `get_account_deletion_request`, `get_admin_subscription_promotion_metrics`, `get_admin_withdrawal_dashboard`, `get_authoritative_chat_entitlements`, `get_authoritative_chat_entitlements_before_crown`, `get_authoritative_chat_entitlements_policy_base`.

`get_marketing_invitation_status`, `get_my_leaderboard`, `get_my_payout_visibility`, `get_public_diamond_totals`, `get_public_leaderboard`, `get_public_payout_feed`, `get_public_payout_totals`, `get_public_roadmap_ecosystem_stats`, `get_public_roadmap_supply`, `get_referral_dashboard`, `get_withdrawal_dashboard`, `get_withdrawal_worker_batch`.

`google_account_state`, `import_legacy_chat_history`, `is_email_recipient_eligible`, `mark_ai_knowledge_release_applied`, `mask_public_username`, `notify_subscription_payment_approved`, `platform_wallet_balance`, `platform_wallet_command`, `platform_wallet_is_treasury`, `platform_wallet_public_balance`, `platform_wallet_rejection`, `platform_wallet_set_visibility`.

`platform_wallet_snapshot`, `prediction_accept_terms`, `prediction_admin_report`, `prediction_admin_retry`, `prediction_cancel`, `prediction_claim`, `prediction_claim_all`, `prediction_create_round`, `prediction_current_entry_count`, `prediction_enter`, `prediction_finalize`, `prediction_immutable`.

`prediction_notify_claimed_winners`, `prediction_round_snapshot_guard`, `prediction_round_winners_page`, `prediction_terms_guard`, `prediction_tick`, `prediction_update_config`, `prediction_user_summary`, `prepare_withdrawal_payout`, `prevent_admin_audit_mutation`, `prevent_chat_history_owner_change`, `prevent_completed_reward_allocation_rewrite`, `prevent_reward_policy_rewrite`.

`prevent_subscription_snapshot_rewrite`, `prompt_library_account`, `prompt_library_action`, `prompt_library_admin`, `prompt_library_announcement`, `prompt_library_begin`, `prompt_library_catalog`, `prompt_library_complete`, `prompt_library_duplicate_candidates`, `prompt_library_finish`, `prompt_library_launch`, `prompt_library_refresh_trending`.

`prompt_library_sitemap`, `public_ai_knowledge`, `public_ai_roadmap`, `public_ai_withdrawal_settings`, `record_authenticated_user_activity`, `record_eligible_chat_earning`, `record_free_chat_referral_earning`, `record_promotion_redemption_after_approval`, `record_reward_policy_activations`, `record_signed_withdrawal_payout`, `record_terms_acceptance_for_new_user`, `record_verified_usdc_payment`.

`record_withdrawal_payout_outcome`, `register_ai_knowledge_release`, `reject_reward_for_restricted_user`, `reject_withdrawal_ledger_change`, `release_eligible_chat_request`, `request_account_deletion`, `reserve_eligible_chat_request`, `retry_withdrawal_payout`, `review_usdc_payment`, `review_withdrawal`, `reward_policy_mfa_context`, `reward_policy_public_state`.

`reward_slots_remaining`, `rollback_ai_knowledge_release_internal`, `set_marketing_email_preference`, `set_profile_username`, `set_public_payout_visibility`, `settle_referral_rewards`, `snapshot_subscription_terms`, `social_review`, `social_set_open`, `social_submission_guard`, `social_submit`, `social_task_report`.

`stake_finalize_flip`, `stake_game_results_page`, `stake_history_page`, `stake_manage`, `stake_snapshot`, `stake_snapshot_new_pools`, `stake_snapshot_pre_consolidation`, `submit_private_feedback`, `submit_withdrawal`, `subscription_reward_activation_sentinel`, `subscription_reward_buckets`, `sync_email_campaign_statuses`.

`unsubscribe_marketing_email`, `unsubscribe_marketing_email_legacy`, `update_withdrawal_settings`, `withdrawal_is_admin`.

</details>

<details>
<summary>User-defined trigger names</summary>

**auth**

`users.create_referral_profile_after_signup`, `users.email_password_changed`, `users.on_auth_user_created_profile`, `users.require_terms_acceptance_for_new_user`.

**careers_private**

`discoveries.careers_publish_scanned_job`, `discoveries.careers_record_job_discovery`, `financial_burns.careers_financial_burns_immutable`.

**game_private**

`diamond_flip_seeds.diamond_flip_seed_immutable`, `diamond_spin_results.diamond_spin_exact_receipt`.

**public**

`account_enforcement_events.account_enforcement_events_immutable`, `admin_audit_logs.admin_audit_logs_immutable`, `admin_reward_adjustments.admin_reward_adjustments_immutable`, `admin_reward_adjustments.treasury_adjustment_guard`, `admin_setting_history.admin_setting_history_immutable`, `admin_staff_roles.prevent_treasury_staff`, `ai_knowledge_entries.ai_knowledge_project`, `campaign_user_audit_events.campaign_user_audit_immutable`, `chat_conversations.chat_conversations_owner_immutable`, `chat_messages.chat_messages_owner_immutable`, `chat_reward_ledger.chat_reward_restricted_account`, `chat_reward_requests.free_chat_referral_earning`.

`community_pricing.campaign_immutable`, `community_pricing.register_treasury_identity`, `community_refund_requests.earning_refund_queue`, `community_transfers.campaign_immutable`, `crypto_payments.admin_notification_crypto_payment_insert`, `crypto_payments.campaign_payment_reversal`, `crypto_payments.email_payment_event`, `crypto_payments.record_promotion_redemption`, `diamond_flip_claims.diamond_flip_claim_immutable`, `diamond_flip_claims.diamond_flip_quote_carry`, `diamond_flip_config.stake_flip_claim_fee`, `diamond_flip_flips.diamond_flip_fee_snapshot_immutable`.

`diamond_flip_flips.diamond_flip_flip_totals`, `diamond_flip_flips.diamond_flip_protocol_immutable`, `diamond_flip_ledger.diamond_flip_ledger_immutable`, `diamond_flip_ledger.diamond_flip_ledger_totals`, `diamond_flip_positions.diamond_flip_position_totals`, `diamond_flip_terms.diamond_flip_terms_immutable`, `diamond_flip_terms_acceptances.diamond_flip_acceptance_immutable`, `diamond_flip_withdrawals.diamond_flip_withdrawal_totals`, `diamond_wallets.reject_closed_wallet_write`, `diamond_wallets.treasury_reserve_reconciliation`, `diamond_wallets.treasury_wallet_guard`, `earning_campaigns.earning_campaign_queue`.

`earning_campaigns.earning_lifecycle_notifications`, `earning_claims.campaign_immutable`, `earning_entitlements.campaign_immutable`, `earning_investigations.campaign_immutable`, `earning_reviews.campaign_immutable`, `earning_submissions.earning_submission_queue`, `earning_versions.campaign_immutable`, `email_templates.email_template_versions_capture`, `email_templates.email_template_versions_increment`, `feedback_submissions.feedback_submission_admin_notification`, `membership_reward_policy_cancellations.reward_cancellation_immutable`, `membership_reward_policy_schedules.reward_schedule_immutable`.

`membership_reward_policy_versions.membership_reward_policy_immutable`, `payment_intents.payment_approved_notification`, `payment_manual_review_submissions.admin_notification_manual_payment_insert`, `platform_wallet_attempts.platform_wallet_attempts_immutable`, `platform_wallet_identities.treasury_identity_immutable`, `platform_wallet_operations.platform_wallet_operations_immutable`, `platform_wallet_visibility_history.treasury_visibility_history_immutable`, `prediction_entries.immutable_prediction_entries`, `prediction_fee_burns.immutable_prediction_fee_burns`, `prediction_refunds.immutable_prediction_refunds`, `prediction_rounds.admin_notification_prediction_failure`, `prediction_rounds.prediction_round_snapshot_immutable`.

`prediction_settlements.immutable_prediction_settlements`, `prediction_terms.prediction_terms_text_immutable`, `prediction_terms_acceptances.immutable_prediction_terms_acceptances`, `prediction_wallet_ledger.immutable_prediction_wallet_ledger`, `referral_settlement_sources.referral_settlement_sources_immutable`, `reward_policy_activation_audits.reward_activation_audit_immutable`, `social_task_submissions.admin_notification_social_task_insert`, `social_task_submissions.social_submission_immutable`, `social_tasks.legacy_lifecycle_guard`, `subscription_reward_allocations.subscription_reward_completed_immutable`, `subscription_reward_policy_activation.reward_policy_activation_immutable`, `user_subscriptions.email_subscription_event`.

`user_subscriptions.enforce_active_subscription_limit`, `user_subscriptions.prevent_subscription_snapshot_rewrite`, `user_subscriptions.snapshot_subscription_terms`, `withdrawal_admin_audit.reject_withdrawal_admin_audit_change`, `withdrawal_wallet_ledger.reject_withdrawal_ledger_change`, `withdrawals.admin_notification_withdrawal_insert`, `withdrawals.email_withdrawal_event`, `withdrawals.withdrawal_completed_public_event`.

</details>

<details>
<summary>RLS policy names</summary>

**auth**

`users.fraud_observe_users`.

**fraud_private**

`activity_rule_checks.fraud_activity_check_runtime`, `alert_reads.fraud_read_access`, `alert_reads.fraud_read_append`, `alerts.fraud_alert_access`, `alerts.fraud_alert_append`, `audit.fraud_audit_access`, `audit.fraud_audit_append`, `cases.fraud_case_access`, `events.fraud_event_access`, `monitoring_health.fraud_runtime_access`, `network_groups.fraud_runtime_access`, `network_observations.fraud_runtime_access`.

**public**

`admin_staff_roles.fraud_observe_staff`, `ai_knowledge_public.public_reference_read`, `chat_conversations.users read own chat conversations`, `chat_messages.users read own chat messages`, `chat_reward_ledger.users read own reward ledger`, `crypto_payments.fraud_observe_payments`, `daily_chat_usage.users read own daily usage`, `diamond_flip_flips.fraud_observe_flip`, `diamond_wallets.treasury_wallet_read_isolation`, `diamond_wallets.users read own wallet`, `earning_claims.fraud_observe_claims`, `earning_entitlements.fraud_observe_entitlements`.

`eligible_chat_earning_events.fraud_observe_rewards`, `feedback_submissions.feedback_users_read_own`, `prediction_entries.fraud_observe_prediction`, `referral_commission_events.users read own referral earnings`, `referral_daily_settlements.users read own referral settlements`, `referral_profiles.users read own referral code`, `referral_relationships.fraud_observe_referrals`, `referral_relationships.users read their referral relationships`, `referral_reward_ledger.fraud_observe_referral_rewards`, `referral_reward_ledger.users read own referral reward ledger`, `social_task_submissions.users read own social submissions`, `social_tasks.users read social task definitions`.

`subscription_promotion_redemptions.users read own subscription promotion redemptions`, `user_subscriptions.users read own subscriptions`, `withdrawal_wallet_ledger.users read own withdrawal ledger`, `withdrawals.fraud_observe_withdrawals`, `withdrawals.users read own withdrawals`.

</details>
