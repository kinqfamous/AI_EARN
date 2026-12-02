import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(new URL('../supabase/migrations/202611010008_subscription_reward_policy.sql', import.meta.url), 'utf8');
const reservationExpiry = readFileSync(new URL('../supabase/migrations/202612010002_ignore_expired_chat_reservations_in_entitlements.sql', import.meta.url), 'utf8');

test('initial reward policy stays inert until an audited UTC activation is scheduled', () => {
  assert.match(sql, /subscription_reward_activation_sentinel\(\)[\s\S]{0,120}9999-12-31 00:00:00\+00/i);
  assert.match(sql, /create trigger reward_policy_activation_immutable before update or delete/i);
  assert.match(sql, /create trigger membership_reward_policy_immutable before update or delete/i);
  assert.match(sql, /admin_schedule_initial_reward_policy_activation[\s\S]*?p_effective_at[\s\S]*?Super admin required/i);
  assert.match(sql, /Initial activation must be a future UTC midnight/i);
  assert.match(sql, /if now\(\)<v_cutover then/i);
});

test('approved reward policy values and exact monthly caps are present', () => {
  for (const row of [
    "('free',10,10,300)", "('starter',9,9,270)", "('basic',11,22,660)",
    "('pro',29,86,2580)", "('business',78,310,9300)", "('elite',132,660,19800)",
  ]) assert.ok(sql.includes(row), `missing policy row ${row}`);
});

test('paid 30-day caps add only outstanding reservations to earned totals', () => {
  assert.match(sql, /s\.earned_diamonds::bigint historical_earned,[\s\S]{0,500}?a\.subscription_id=s\.id and a\.status='reserved'[\s\S]{0,160}?reserved_earned/i);
  const entitlementCap = sql.slice(sql.indexOf('-- earned_diamonds includes completed'));
  assert.match(entitlementCap, /a\.subscription_id=s\.id and a\.status='reserved'[\s\S]{0,100}?all_alloc on true/i);
  assert.doesNotMatch(sql, /a\.subscription_id=s\.id and a\.status in \('reserved','completed'\)[\s\S]{0,80}?reserved_earned/i);
});

test('pre-cutover Free chats completed across cutover remain in rolling cap history', () => {
  assert.match(sql, /free_reward and status='completed' and completed_at>=clock_timestamp\(\)-interval '30 days'\s+and created_at<v_cutover/i);
  assert.match(sql, /free_reward and status='completed' and completed_at>now\(\)-interval '30 days' and created_at<v_cutover/i);
});

test('open payment intents backfill only from an exact captured price or block deployment', () => {
  assert.match(sql, /set plan_version_id=\([\s\S]*?v\.price_usdc_cents=coalesce\(i\.regular_price_usd_cents,i\.final_price_usd_cents\)[\s\S]*?v\.effective_at<=i\.created_at/i);
  assert.match(sql, /Open payment intent has no unambiguous captured purchase version/i);
});

test('new completed chat has one allocation and a unique live daily slot', () => {
  assert.match(sql, /chat_request_id uuid not null unique/i);
  assert.match(sql, /on public\.subscription_reward_allocations\(user_id,utc_date,sequence_no\)\s*where status in \('reserved','completed'\)/i);
  assert.match(sql, /perform pg_advisory_xact_lock\(hashtextextended\('chat-reward:'\|\|p_user_id::text,0\)\)/i);
  assert.match(sql, /record_eligible_chat_earning\(p_user_id,p_chat_request_id,v_reward/i);
});

test('legacy credit and referral paths are restricted to pre-cutover requests', () => {
  assert.match(sql, /v_request\.created_at>=v_cutover or v_request\.status<>'reserved'/i);
  assert.match(sql, /if new\.created_at>=v_cutover then return new/i);
  assert.match(sql, /if v_request\.created_at<v_cutover then/i);
});

test('approval preserves captured purchase version and serializes the three-plan check', () => {
  assert.match(sql, /v\.price_usdc_cents,v\.daily_chat_limit,v\.diamonds_per_chat,v\.monthly_diamond_cap/i);
  assert.match(sql, /A maximum of three active paid plans is allowed/i);
  assert.match(sql, /unique active paid plan tier is already active|That paid plan tier is already active/i);
  assert.match(sql, /create table if not exists public\.membership_reward_policy_versions[\s\S]*effective_at timestamptz[\s\S]*created_by uuid[\s\S]*change_reason text/i);
});

test('expired reservations are excluded from authoritative daily usage without replacing reward eligibility fields', () => {
  assert.match(reservationExpiry, /rename to get_authoritative_chat_entitlements_before_reservation_expiry/i);
  assert.match(reservationExpiry, /v_result:=public\.get_authoritative_chat_entitlements_before_reservation_expiry\(p_user_id\)/i);
  assert.match(reservationExpiry, /r\.status='completed' or \(r\.status='reserved' and r\.created_at>v_now-interval '2 minutes'\)/i);
  assert.match(reservationExpiry, /r\.utc_date=v_utc_day and r\.created_at>=v_reset_at/i);
  assert.match(reservationExpiry, /jsonb_build_object\('serverTime',v_now,'dailyChats',v_used\)/i);
  assert.match(reservationExpiry, /security definer set search_path=pg_catalog,public/i);
  assert.match(reservationExpiry, /grant execute on function public\.get_authoritative_chat_entitlements\(uuid\) to service_role/i);
});
