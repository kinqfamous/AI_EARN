import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('/tmp/aiearn-playwright/node_modules/playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const consoleDir = path.join(root, 'public/admin-operations-center');
const snapshot = {
  asOf: '2026-12-02T00:30:00Z', since: '2026-12-01T00:30:00Z', days: 1, tier: 'all',
  tiers: [
    { tier: 'free', active_users: 253, bucket_users: 254, approaching_users: 9, exhausted_users: 2, remaining_capacity: 51200, daily_chat_slots: 7, thirty_day_diamond_cap: 210 },
    { tier: 'starter', active_users: 1, bucket_users: 1, approaching_users: 0, exhausted_users: 0, remaining_capacity: 234, daily_chat_slots: 9, thirty_day_diamond_cap: 270 },
    { tier: 'basic', active_users: 0, bucket_users: 0, approaching_users: 0, exhausted_users: 0, remaining_capacity: 0, daily_chat_slots: 11, thirty_day_diamond_cap: 660 },
    { tier: 'pro', active_users: 0, bucket_users: 0, approaching_users: 0, exhausted_users: 0, remaining_capacity: 0, daily_chat_slots: 29, thirty_day_diamond_cap: 2580 },
    { tier: 'business', active_users: 0, bucket_users: 0, approaching_users: 0, exhausted_users: 0, remaining_capacity: 0, daily_chat_slots: 78, thirty_day_diamond_cap: 9300 },
    { tier: 'elite', active_users: 0, bucket_users: 0, approaching_users: 0, exhausted_users: 0, remaining_capacity: 0, daily_chat_slots: 132, thirty_day_diamond_cap: 19800 },
  ],
  subscriptionHealth: { multipleActivePlanUsers: 0, freeClassificationMismatches: 0, paidRewardBucketMismatches: 0 },
  chatReliability: {
    requests: 12, successful: 8, zeroDiamondSuccessful: 2, failed: 4, reservationFailures: 1,
    aiFailures: 2, settlementFailures: 1, failedByCategory: { ai_provider: '2', settlement: '1', reservation: '1' },
    potentialChatAccessDefects: 1, recentPotentialChatAccessDefects: 1, recentFailedRequests: 4,
    recentReservationFailures: 1, recentSettlementFailures: 1, recentZeroDiamondChats: 2,
    restoredEligibilityObserved: 1,
    potentialDefects: [{ accountRef: 'a1b2c3d4e5f60718293a4b5c', correlationId: '11111111-2222-4333-8444-555555555555',
      chatRequestId: '66666666-7777-4888-8999-000000000000', tier: 'starter', createdAt: '2026-12-02T00:22:00Z',
      dailyChatsUsed: 2, dailyChatLimit: 16, errorCategory: 'ai_provider', phase: 'ai_failed' }],
  },
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/admin-operations-center/' || url.pathname === '/admin-operations-center/index.html') {
    res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(await readFile(path.join(consoleDir, 'index.html'))); return;
  }
  if (url.pathname === '/admin-operations-center/live.js') {
    res.setHeader('content-type', 'text/javascript; charset=utf-8'); res.end(await readFile(path.join(consoleDir, 'live.js'))); return;
  }
  if (url.pathname === '/admin-operations-center/styles.css') {
    res.setHeader('content-type', 'text/css; charset=utf-8'); res.end(await readFile(path.join(consoleDir, 'styles.css'))); return;
  }
  res.writeHead(404); res.end('Not found');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const browser = await chromium.launch({ headless: true });

try {
  for (const viewport of [{ width: 1365, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    await page.route('**/api/admin/operations?days=30', (route) => route.fulfill({ json: {
      asOf: snapshot.asOf, summary: {}, withdrawals: {}, payments: {}, liveSettings: { rewardPolicies: [] },
    } }));
    await page.route('**/api/leaderboard?period=all_time&limit=5&offset=0', (route) => route.fulfill({ json: { items: [] } }));
    await page.route('**/api/admin/operations/chat-reliability?*', async (route) => {
      return route.fulfill({ json: snapshot });
    });
    await page.goto(`http://127.0.0.1:${address.port}/admin-operations-center/`);
    await page.evaluate(() => window.postMessage({ type: 'aiearn-admin-session', accessToken: 'fixture-staff-token' }, location.origin));
    await page.getByText('Read-only connected').waitFor();
    if (viewport.width < 600) await page.locator('#menuBtn').click();
    await page.locator('[data-page="chat-reliability"]').click();
    await page.getByRole('heading', { name: 'Chat reliability' }).waitFor();
    await page.getByText('1 potential chat-access defect(s)').waitFor();
    await page.getByText('a1b2c3d4e5f60718293a4b5c').waitFor();
    assert.equal(await page.getByRole('table').count(), 2);
    assert.equal(await page.locator('body').innerText().then((text) => text.includes('Starter')), true);
    const filteredRequest = page.waitForRequest((request) => request.url().includes('chat-reliability') && request.url().includes('tier=starter'));
    await page.getByLabel('Membership filter').selectOption('starter');
    await filteredRequest;
    assert.equal(await page.getByLabel('Membership filter').inputValue(), 'starter');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `unexpected horizontal page overflow at ${viewport.width}px`);
    await page.close();
  }
  console.log('Chat reliability Operations Center browser checks passed at desktop and mobile sizes.');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
