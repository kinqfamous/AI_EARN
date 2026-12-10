import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchChatAllowanceWithSessionRecovery } from '../src/lib/dashboard/chat-allowance-request.ts';

const userId = 'same-account';

test('desktop dashboard and mobile chat route use one authoritative allowance fetch path', () => {
  const app = readFileSync(new URL('../src/components/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /pathname === '\/dashboard'.*refreshDiamondBalance\(false, 'chat'\)/);
  assert.match(app, /pathname === '\/chat'.*refreshDiamondBalance\(false, 'chat'\)/);
  assert.match(app, /fetchChatAllowanceWithSessionRecovery\(fetch, authorization, refreshRejectedAccessToken, userId, signal\)/);
  assert.match(app, /readChatAllowance\(data\.chatEntitlements, requestedAt, now\)/);
});

test('expired dashboard token is refreshed once and the returned authoritative response is used', async () => {
  const calls = [];
  const allowance = { chatEntitlements: { dailyChatLimit: 19, dailyChats: 3, combinedChatRemaining: 11 } };
  let refreshes = 0;
  const response = await fetchChatAllowanceWithSessionRecovery(async (url, init) => {
    calls.push({ url, token: new Headers(init.headers).get('Authorization') });
    return calls.length === 1 ? Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 }) : Response.json(allowance);
  }, 'expired-token', async () => { refreshes++; return { access_token: 'renewed-token', user: { id: userId } }; }, userId);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), allowance);
  assert.equal(refreshes, 1);
  assert.deepEqual(calls.map(call => call.token), ['Bearer expired-token', 'Bearer renewed-token']);
  assert.ok(calls.every(call => call.url === '/api/diamonds?section=chat'));
});

test('temporary API failure is not converted into a fabricated allowance', async () => {
  let refreshes = 0;
  const response = await fetchChatAllowanceWithSessionRecovery(async () => Response.json({}, { status: 503 }),
    'valid-token', async () => { refreshes++; return null; }, userId);
  assert.equal(response.status, 503);
  assert.equal(refreshes, 0);
});

test('refreshed session for another account is never used for this dashboard read', async () => {
  let calls = 0;
  const response = await fetchChatAllowanceWithSessionRecovery(async () => { calls++; return Response.json({}, { status: 401 }); },
    'expired-token', async () => ({ access_token: 'other-account-token', user: { id: 'other-account' } }), userId);
  assert.equal(response.status, 401);
  assert.equal(calls, 1);
});

test('existing dashboard retry forces a fresh authoritative read and keeps the existing UI only', () => {
  const app = readFileSync(new URL('../src/components/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /const retryChat = \(\) => \{ void refreshDiamondBalance\(true, 'chat', false\); \}/);
  assert.match(app, /Chat allowance is temporarily unavailable\. <button type="button" className="subtle-link" onClick=\{retryChat\}>Retry<\/button>/);
  assert.doesNotMatch(app, /allowance failure details|allowance explanation panel|desktop allowance error/);
});
