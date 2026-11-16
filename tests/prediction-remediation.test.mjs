import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import scheduled from '../netlify/functions/prediction-rounds-scheduled.mjs';

test('scheduler still ticks when participation is disabled and tells SQL to keep it disabled', async (t) => {
  const previous = { fetch: globalThis.fetch, enabled: process.env.PREDICTION_GAME_ENABLED, url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, error: console.error, log: console.log };
  t.after(() => { globalThis.fetch = previous.fetch; for (const [key, value] of [['PREDICTION_GAME_ENABLED', previous.enabled], ['SUPABASE_URL', previous.url], ['SUPABASE_SERVICE_ROLE_KEY', previous.key]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } console.error = previous.error; console.log = previous.log; });
  process.env.PREDICTION_GAME_ENABLED = 'false';
  process.env.SUPABASE_URL = 'http://local.supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-only';
  const requests = [];
  globalThis.fetch = async (url, init) => { requests.push({ url: String(url), body: JSON.parse(init.body) }); return Response.json({ processed: 1, failed: 0 }); };
  console.log = () => {};
  const response = await scheduled();
  assert.equal(response.status, 200);
  assert.deepEqual(requests.find(r => r.url.endsWith('/prediction_tick')).body, { p_allow_new_participation: false });
  assert.deepEqual(requests.find(r => r.url.endsWith('/prediction_notify_claimed_winners')).body, {});
});

test('scheduler makes settlement failures visible as failed invocations', async (t) => {
  const previous = { fetch: globalThis.fetch, enabled: process.env.PREDICTION_GAME_ENABLED, url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, error: console.error, log: console.log };
  t.after(() => { globalThis.fetch = previous.fetch; for (const [key, value] of [['PREDICTION_GAME_ENABLED', previous.enabled], ['SUPABASE_URL', previous.url], ['SUPABASE_SERVICE_ROLE_KEY', previous.key]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } console.error = previous.error; console.log = previous.log; });
  process.env.PREDICTION_GAME_ENABLED = 'true';
  process.env.SUPABASE_URL = 'http://local.supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-only';
  let logged = '';
  console.error = (message) => { logged += String(message); };
  console.log = () => {};
  globalThis.fetch = async () => Response.json({ processed: 0, failed: 2 });
  await assert.rejects(scheduled(), /PREDICTION_SETTLEMENT_FAILURE/);
  assert.match(logged, /settlement_failure/);
  assert.doesNotMatch(logged, /user|seed|wallet|secret/i);
});

test('scheduler treats database RPC errors as unsuccessful runs without logging response details', async (t) => {
  const previous = { fetch: globalThis.fetch, enabled: process.env.PREDICTION_GAME_ENABLED, url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, error: console.error };
  t.after(() => { globalThis.fetch = previous.fetch; for (const [key, value] of [['PREDICTION_GAME_ENABLED', previous.enabled], ['SUPABASE_URL', previous.url], ['SUPABASE_SERVICE_ROLE_KEY', previous.key]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } console.error = previous.error; });
  process.env.SUPABASE_URL = 'http://local.supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-only';
  let logged = '';
  console.error = (message) => { logged += String(message); };
  globalThis.fetch = async () => Response.json({ message: 'private database details' }, { status: 500 });
  await assert.rejects(scheduled(), /PREDICTION_TICK_FAILED_500/);
  assert.match(logged, /rpc_error/);
  assert.doesNotMatch(logged, /private database details|local-only/);
});

test('prediction remediation contracts bound public data and use authoritative counts', async () => {
  const [winnerApi, migration, earnApi, historyApi, legacyWinnerApi, page, scheduler, validator, leaderboard, admin, adminRetry, adminCancel, adminRounds, adminEntries, adminPanel, authSource] = await Promise.all([
    readFile(new URL('../src/app/api/earn-more/results/[roundId]/winners/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../supabase/migrations/202611080005_prediction_bounded_queries_and_scheduler_controls.sql', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/earn-more/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/earn-more/history/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/earn-more/winners/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/EarnMorePage.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/prediction-rounds-scheduled.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../scripts/validate-prediction-migration.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/leaderboard/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/admin/prediction/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/admin/prediction/retry/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/admin/prediction/cancel/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/admin/prediction/rounds/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/api/admin/prediction/entries/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/admin/PredictionManagementPanel.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/lib/supabase/auth.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(winnerApi, /prediction_round_winners_page/);
  assert.match(winnerApi, /pageSize = 20/);
  assert.match(winnerApi, /nextCursor/);
  assert.match(winnerApi, /p_after_amount/);
  assert.match(winnerApi, /maskPublicUsername/);
  assert.doesNotMatch(winnerApi, /for \(let offset/);
  assert.match(migration, /p_allow_new_participation/);
  assert.match(migration, /prediction_current_entry_count/);
  assert.match(migration, /prediction_round_winners_page/);
  assert.match(migration, /earn_more_mark_prediction_viewed\(p_user_id uuid,p_round_ids uuid\[\]\)/);
  assert.match(earnApi, /prediction_current_entry_count/);
  assert.match(page, /currentEntryCount/);
  assert.match(historyApi, /created_at\.desc,id\.desc/);
  assert.match(historyApi, /nextCursor/);
  assert.match(legacyWinnerApi, /created_at\.desc,id\.desc/);
  assert.match(scheduler, /p_allow_new_participation/);
  assert.match(scheduler, /settlement_failure/);
  assert.match(validator, /202611080005/);
  assert.match(validator, /PREDICTION_TEST_TARGET/);
  assert.match(leaderboard, /'Cache-Control': 'no-store'/);
  for (const route of [admin, adminRetry, adminCancel, adminRounds, adminEntries]) assert.match(route, /context\.aal2/);
  assert.match(adminPanel, /cause\.message === 'MFA_REQUIRED'/);
  assert.match(adminPanel, /setPendingAction\(action\)/);
  assert.match(adminPanel, /challengeMfaFactor/);
  assert.match(adminPanel, /verifyMfaFactor/);
  assert.match(adminPanel, /await run\(action\.path, action\.body, action\.method\)/);
  const verifiedSession = authSource.slice(authSource.indexOf('export async function verifyMfaFactor'), authSource.indexOf('export async function exchangeCallbackCode'));
  assert.match(verifiedSession, /currentSession = \{ \.\.\.currentSession, \.\.\.result\.data \}/);
  assert.doesNotMatch(verifiedSession, /refreshAuthSession/);
});
