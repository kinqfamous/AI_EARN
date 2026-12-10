import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/202611240001_admin_operations_center.sql', import.meta.url), 'utf8');
const auditFix = readFileSync(new URL('../supabase/migrations/202611270002_admin_operations_audit_snapshot.sql', import.meta.url), 'utf8');
const summaryRoute = readFileSync(new URL('../src/app/api/admin/operations/route.ts', import.meta.url), 'utf8');
const recordsRoute = readFileSync(new URL('../src/app/api/admin/operations/records/route.ts', import.meta.url), 'utf8');
const client = readFileSync(new URL('../public/admin-operations-center/live.js', import.meta.url), 'utf8');
const operationsHtml = readFileSync(new URL('../public/admin-operations-center/index.html', import.meta.url), 'utf8');
const referralsSchema = readFileSync(new URL('../supabase/migrations/202610300002_referrals.sql', import.meta.url), 'utf8');
const verifiedReferralMigration = readFileSync(new URL('../supabase/migrations/202612040001_admin_verified_referrals_leaderboard.sql', import.meta.url), 'utf8');
const verifiedReferralRoute = readFileSync(new URL('../src/app/api/admin/operations/verified-referrals/route.ts', import.meta.url), 'utf8');
const referralCountMigration = readFileSync(new URL('../supabase/migrations/202612040003_admin_referral_count_leaderboard.sql', import.meta.url), 'utf8');
const referralCountRoute = readFileSync(new URL('../src/app/api/admin/operations/referral-counts/route.ts', import.meta.url), 'utf8');

test('operations reporting RPCs are stable, service-role-only, and use canonical Diamond accounting', () => {
  assert.match(migration, /admin_operations_snapshot[\s\S]+?returns jsonb language plpgsql stable security definer/);
  assert.match(migration, /admin_operations_users[\s\S]+?returns jsonb language plpgsql stable security definer/);
  assert.match(migration, /get_public_diamond_totals\(\)/);
  assert.match(migration, /admin_operations_audit_events with \(security_invoker=true\)/);
  assert.match(migration, /verified_payout_signature is not null/);
  assert.match(migration, /revoke all on function public\.admin_operations_snapshot\(timestamptz\) from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.admin_operations_snapshot\(timestamptz\) to service_role/);
  assert.match(migration, /grant execute on function public\.admin_operations_users\(text,text,text,timestamptz,timestamptz,integer,integer\) to service_role/);
});

test('operations APIs expose GET-only authenticated, no-store reads', () => {
  for (const source of [summaryRoute, recordsRoute]) {
    assert.match(source, /export async function GET\(/);
    assert.match(source, /getManagementContext\(request\)/);
    assert.match(source, /noStoreHeaders\(\)/);
    assert.doesNotMatch(source, /export async function (POST|PUT|PATCH|DELETE)\(/);
  }
  assert.match(recordsRoute, /includes\(resource\)/);
  assert.match(recordsRoute, /verified_payout_signature/);
});

test('policy drafts and scenarios remain browser-local with no live write client', () => {
  assert.match(client, /aiearn-live-draft/);
  assert.match(client, /aiearn-live-scenario/);
  assert.match(client, /No apply-to-live action exists/);
  assert.doesNotMatch(client, /fetch\([^\n]*method\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/i);
});

test('financial reports preserve authoritative supply, reservation, payout, and referral rules', () => {
  const snapshot = auditFix.match(/create or replace function public\.admin_operations_snapshot[\s\S]*?\$\$;/)?.[0] ?? '';
  assert.ok(snapshot, 'snapshot function should exist');
  assert.match(snapshot, /public\.get_public_diamond_totals\(\)/);
  assert.match(snapshot, /sum\(available_diamonds\)/);
  assert.match(snapshot, /sum\(reserved_diamonds\)/);
  assert.match(snapshot, /withdrawal_burn[\s\S]*?w\.status='completed'[\s\S]*?w\.completed_at is not null[\s\S]*?w\.verified_payout_signature is not null/);
  assert.match(snapshot, /status='completed' and completed_at is not null and verified_payout_signature is not null/);
  assert.match(snapshot, /count\(distinct user_id\)/);
  assert.match(referralsSchema, /commission_rate_bps integer not null default 1000 check \(commission_rate_bps = 1000\)/);
  assert.match(snapshot, /s\.status='complete'/);
  assert.doesNotMatch(snapshot, /\binsert\s+into\b|\bupdate\s+[a-z_]+\s+set\b|\bdelete\s+from\b/i);

  const users = migration.match(/create or replace function public\.admin_operations_users[\s\S]*?\$\$;/)?.[0] ?? '';
  assert.ok(users, 'user reporting function should exist');
  assert.doesNotMatch(users, /\binsert\s+into\b|\bupdate\s+[a-z_]+\s+set\b|\bdelete\s+from\b/i);
});

test('snapshot limits the combined audit events before aggregating', () => {
  const audit = auditFix.match(/select coalesce\(jsonb_agg\(to_jsonb\(a\)[\s\S]*?into v_audit[\s\S]*?;/)?.[0];
  assert.ok(audit);
  assert.match(audit, /jsonb_agg\(to_jsonb\(a\) order by a\.created_at desc\)/);
  assert.match(audit, /payment_review_audit where created_at>=v_since\s+order by created_at desc\s+limit 20\s+\) a;$/);
});

test('verified referral reporting uses confirmed-email verification, canonical attribution, UTC windows, and global ranking', () => {
  assert.match(verifiedReferralMigration, /email_confirmed_at is not null/);
  assert.match(verifiedReferralMigration, /referred\.email_confirmed_at as verified_at/);
  assert.match(verifiedReferralMigration, /r\.status = 'active'/);
  assert.match(referralsSchema, /constraint referral_relationship_one_referrer unique \(referred_user_id\)/);
  assert.match(referralsSchema, /constraint referral_relationship_no_self check \(referrer_user_id <> referred_user_id\)/);
  assert.match(verifiedReferralMigration, /date_trunc\('day', v_now at time zone 'UTC'\)/);
  assert.match(verifiedReferralMigration, /date_trunc\('week', v_now at time zone 'UTC'\)/);
  assert.match(verifiedReferralMigration, /verified_at < v_period_end/);
  assert.match(verifiedReferralMigration, /email_confirmed_at < v_day_end/);
  assert.match(verifiedReferralMigration, /email_confirmed_at < v_week_end/);
  assert.match(verifiedReferralMigration, /row_number\(\) over \([\s\S]*?period_count desc, first_qualifying_at asc nulls last, referrer_user_id asc[\s\S]*?\)/);
  assert.match(verifiedReferralMigration, /limit p_limit offset p_offset/);
  assert.match(verifiedReferralMigration, /revoke all on function public\.admin_verified_referrals_leaderboard\(text, text, integer, integer\) from public, anon, authenticated/);
  assert.match(verifiedReferralMigration, /grant execute on function public\.admin_verified_referrals_leaderboard\(text, text, integer, integer\) to service_role/);
  assert.doesNotMatch(verifiedReferralMigration, /\binsert\s+into\b|\bupdate\s+[a-z_]+\s+set\b|\bdelete\s+from\b/i);
});

test('verified referral API is staff gated and paginates through the server-side report', () => {
  assert.match(verifiedReferralRoute, /getManagementContext\(request\)/);
  assert.match(verifiedReferralRoute, /isOperationsReportingEnabled\(\)/);
  assert.match(verifiedReferralRoute, /p_limit: 25/);
  assert.match(verifiedReferralRoute, /p_offset: rawPage \* 25/);
  assert.match(verifiedReferralRoute, /noStoreHeaders\(\)/);
  assert.match(client, /verified-referrals/);
  assert.match(client, /verifiedReferralSearch/);
  assert.match(client, /verifiedPeriod/);
});

test('referral count leaderboard uses active attribution records and current confirmed-email status', () => {
  assert.match(referralCountMigration, /from public\.referral_relationships r[\s\S]*?join auth\.users u on u\.id = r\.referred_user_id/);
  assert.match(referralCountMigration, /left join public\.profiles p on p\.user_id = r\.referrer_user_id/);
  assert.match(referralCountMigration, /r\.status = 'active'/);
  assert.match(referralCountMigration, /u\.email_confirmed_at is not null/);
  assert.match(referralCountMigration, /r\.attributed_at >= v_period_start and r\.attributed_at < v_period_end/);
  assert.match(referralCountMigration, /date_trunc\('day', v_now at time zone 'UTC'\)/);
  assert.match(referralCountMigration, /date_trunc\('week', v_now at time zone 'UTC'\)/);
  assert.match(referralCountMigration, /count\(\*\) filter \(where is_verified\)/);
  assert.match(referralCountMigration, /count\(\*\) - count\(\*\) filter \(where is_verified\)/);
  assert.match(referralCountMigration, /max\(attributed_at\) as latest_referral_at/);
  assert.match(referralCountMigration, /total_referrals desc, verified_referrals desc, username asc, referrer_user_id asc/);
  assert.match(referralCountMigration, /limit p_limit offset p_offset/);
  assert.match(referralCountMigration, /'totalReferredAccounts'/);
  assert.match(referralCountMigration, /'verifiedReferredAccounts'/);
  assert.match(referralCountMigration, /'unverifiedReferredAccounts'/);
  assert.match(referralCountMigration, /'referrers'/);
  assert.doesNotMatch(referralCountMigration, /eligible_chat_earning_events|referral_commission_events|referral_reward_ledger/);
  assert.doesNotMatch(referralCountMigration, /'userId'|'email'|'referralCode'/);
  assert.match(referralCountMigration, /revoke all on function public\.admin_referral_count_leaderboard\(text, integer, integer\) from public, anon, authenticated/);
  assert.match(referralCountMigration, /grant execute on function public\.admin_referral_count_leaderboard\(text, integer, integer\) to service_role/);
});

test('referral count leaderboard is a separate, authenticated, paginated read-only view', () => {
  assert.match(referralCountRoute, /getManagementContext\(request\)/);
  assert.match(referralCountRoute, /isOperationsReportingEnabled\(\)/);
  assert.match(referralCountRoute, /p_limit: 25/);
  assert.match(referralCountRoute, /p_offset: rawPage \* 25/);
  assert.match(referralCountRoute, /noStoreHeaders\(\)/);
  assert.match(operationsHtml, /data-page="referrals"/);
  assert.match(operationsHtml, /data-page="referral-counts"/);
  assert.match(client, /Referral Count Leaderboard/);
  assert.match(client, /referral-counts\?/);
  assert.match(client, /Total referred accounts/);
  assert.match(client, /Verified referred accounts/);
  assert.match(client, /Unverified referred accounts/);
  assert.match(client, /Latest qualifying referral/);
  assert.match(client, /Verification rate/);
  assert.match(client, /The existing Referrals page remains the separate earnings ledger/);
});
