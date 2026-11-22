import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { assessFraud, FRAUD_MODE } from '../src/lib/fraud/core.ts';

const at = '2026-11-17T10:00:00Z';
const account = (id, linked = true) => ({ userId: id, createdAt: at, sharedWithdrawalIds: linked ? [`withdrawal-${id}`] : [],
  rewards: [14, 15, 16].map(day => ({ id: `reward-${id}-${day}`, at: `2026-11-${day}T10:00:00Z` })), referralIds: linked ? [`referral-${id}`] : [] });
const sample = () => ({ userId: 'subject', sampledAt: at, truncated: true, events: [], accounts: [account('subject', false), ...['a','b','c','d'].map(id => account(id))] });

test('corroborated direct cluster produces explainable 100/100 critical assessment without any enforcement instruction', () => {
  const input = sample(), before = structuredClone(input);
  const assessment = assessFraud(input);
  assert.equal(FRAUD_MODE, 'monitoring_only');
  assert.equal(assessment.score, 100); assert.equal(assessment.severity, 'critical');
  assert.equal(new Set(assessment.findings.map(f => f.family)).size, 4);
  assert.ok(assessment.findings.every(f => f.explanation && f.accountIds.includes('subject')));
  assert.deepEqual(input, before);
  assert.deepEqual(Object.keys(assessment).sort(), ['mode','score','severity','findings','accountIds','sampledAt','truncated'].sort());
});

test('shared destination, frequent usage and routine schedules alone remain weak investigative leads', () => {
  const input = sample();
  for (const a of input.accounts.slice(1)) { a.createdAt = '2025-01-01T00:00:00Z'; a.referralIds = []; a.rewards = []; }
  const assessment = assessFraud(input);
  assert.equal(assessment.score, 15); assert.equal(assessment.severity, 'low');
  input.accounts = [input.accounts[0]];
  assert.equal(assessFraud(input).score, 0);
});

test('households, mobile carrier IPs, shared devices and transitive neighbors do not create inferred links', () => {
  const input = sample();
  for (const a of input.accounts) { a.sharedWithdrawalIds = []; a.network = 'shared'; a.device = 'shared'; }
  assert.equal(assessFraud(input).score, 0);
  assert.deepEqual(assessFraud(input).accountIds, ['subject']);
  input.accounts[1].sharedWithdrawalIds = ['direct-evidence'];
  assert.deepEqual(assessFraud(input).accountIds, ['subject','a']);
});

test('reward timing requires three separate days and multiple directly linked accounts', () => {
  const input = sample();
  for (const a of input.accounts) a.rewards = Array.from({ length: 50 }, (_, i) => ({ id: String(i), at }));
  assert.equal(assessFraud(input).findings.some(f => f.family === 'behavior'), false);
});

const walk = folder => readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(`${folder}/${entry.name}`) : [`${folder}/${entry.name}`]);
test('operational APIs and worker dependencies stay isolated from fraud monitoring', () => {
  const files = [...walk('src/app/api').filter(f => !f.includes('/admin/')), ...walk('src/lib').filter(f => !f.includes('/fraud/') && !f.includes('/knowledge/')),
    ...walk('supabase/functions'), ...walk('netlify'), ...walk('src/lib/supabase')].filter(f => /\.(ts|tsx|mjs|js|sql)$/.test(f));
  for (const file of files) {
    if ([
      'src/app/api/activity/heartbeat/route.ts', 'netlify/edge-functions/fraud-network.ts',
      'src/app/api/chat/route.ts', 'src/app/api/social-tasks/route.ts', 'src/lib/campaigns/server.ts',
      'src/app/api/payments/create-intent/route.ts', 'src/app/api/payments/[paymentIntentId]/claim/route.ts',
      'src/app/api/earn-more/entries/route.ts', 'src/app/api/withdrawals/route.ts',
      'netlify/functions/diamond-flip-scheduled.mjs',
    ].includes(file)) continue;
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /(?:from\s*['"][^'"]*\/fraud\/|import\(['"][^'"]*\/fraud\/|fraud_(?:sample|save|review|dashboard|notification)|fraud_private|risk_score)/i, file);
  }
});

test('monitoring migration mutates only its own records and creates no operational triggers or function replacements', () => {
  const sql = readFileSync('supabase/migrations/202611170001_fraud_monitoring_only.sql', 'utf8').replace(/--[^\n]*/g, '');
  const writes = [...sql.matchAll(/\b(?:insert\s+into|update|delete\s+from)\s+([a-z_]+\.[a-z_]+)/gi)].map(m => m[1]);
  assert.ok(writes.length > 0);
  assert.ok(writes.every(table => table.startsWith('fraud_private.')), writes.join(', '));
  assert.doesNotMatch(sql, /create\s+(?:or\s+replace\s+)?trigger|create\s+or\s+replace\s+function|\b(?:admin_enforce_account|admin_adjust_diamonds|submit_withdrawal)\s*\(/i);
  assert.doesNotMatch(sql, /grant\s+[^;]*(?:insert|update|delete|all)\s+on\s+public\./i);
  assert.doesNotMatch(sql, /references\s+(?:public|auth)\./i, 'monitoring must not block operational deletes through foreign keys');
});

test('ownership transfer temporarily grants SET membership to the migration user and revokes it after ACL changes', () => {
  const sql = readFileSync('supabase/migrations/202611170001_fraud_monitoring_only.sql', 'utf8');
  assert.match(sql, /grant aiearn_fraud_monitor to %I with inherit false, set true/i);
  assert.match(sql, /server_version_num.*>= 160000/);
  assert.match(sql, /revoke aiearn_fraud_monitor from current_user;\s*commit;/i);
  assert.ok(sql.indexOf('with inherit false, set true') < sql.indexOf('alter function public.fraud_sample_activity'));
  assert.doesNotMatch(sql, /grant\s+(?:postgres|service_role|fraud_migration_runner)\s+to\s+aiearn_fraud_monitor/i);
});

test('Auth-boundary follow-up exposes only a fixed read-only sample bridge and keeps runtime ownership limited', () => {
  const sql = readFileSync('supabase/migrations/202611170002_fraud_monitoring_auth_boundary.sql', 'utf8');
  const bridge = sql.split('create function fraud_private.sample_activity(')[1].split('revoke all on function fraud_private.sample_activity')[0];
  assert.match(bridge, /stable security definer/);
  assert.match(bridge, /perform fraud_private.require_staff\(p_actor_id,true\)/);
  assert.doesNotMatch(bridge.replace(/--[^\n]*/g,''), /\b(?:insert|update|delete|execute|truncate|alter)\b/i);
  assert.doesNotMatch(sql, /auth\.jwt\(\)|grant usage on schema auth/i);
  assert.match(sql, /select fraud_private.sample_activity\(p_user_id,p_actor_id\)/);
  assert.match(sql, /revoke all on function fraud_private.sample_activity\(uuid,uuid\) from public,anon,authenticated,service_role/);
});
