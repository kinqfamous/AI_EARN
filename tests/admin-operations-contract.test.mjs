import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/migrations/202611240001_admin_operations_center.sql', import.meta.url), 'utf8');
const auditFix = readFileSync(new URL('../supabase/migrations/202611270002_admin_operations_audit_snapshot.sql', import.meta.url), 'utf8');
const summaryRoute = readFileSync(new URL('../src/app/api/admin/operations/route.ts', import.meta.url), 'utf8');
const recordsRoute = readFileSync(new URL('../src/app/api/admin/operations/records/route.ts', import.meta.url), 'utf8');
const client = readFileSync(new URL('../public/admin-operations-center/live.js', import.meta.url), 'utf8');
const referralsSchema = readFileSync(new URL('../supabase/migrations/202610300002_referrals.sql', import.meta.url), 'utf8');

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
