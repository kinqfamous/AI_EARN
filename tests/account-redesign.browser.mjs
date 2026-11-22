import assert from 'node:assert/strict';
import { browser, setup, origin, fits } from './helpers/campaign-browser.mjs';

const now = new Date().toISOString();
const utcDate = now.slice(0, 10);
const expiredAt = new Date(Date.now() - 86400000).toISOString();
const expiresAt = new Date(Date.now() + 3 * 86400000).toISOString();
const address = 'A'.repeat(44);
const free = { id: 'free', name: 'Free', monthlyPriceUsdc: 0, enabled: true, referralLimit: 7, maxChatsPerUtcDay: 8, totalChatsPerUtcDay: 8, totalDiamondsPerUtcDay: 10 };
const paid = [
  ['starter', 'Starter', 3, 6, 12], ['basic', 'Basic', 5, 13, 23],
  ['pro', 'Pro', 9, 20, 50], ['business', 'Business', 15, 25, 61], ['elite', 'Elite', 30, 32, 80],
].map(([id, name, monthlyPriceUsdc, paidChatsPerUtcDay, dailyDiamondBudget]) => ({
  id, name, monthlyPriceUsdc, paidChatsPerUtcDay, dailyDiamondBudget, enabled: true, referralLimit: 50,
  maxChatsPerUtcDay: paidChatsPerUtcDay + 8, totalChatsPerUtcDay: paidChatsPerUtcDay + 8,
  totalDiamondsPerUtcDay: dailyDiamondBudget + 10,
}));
const games = [
  { id: 'diamond_spin', route: '/earn-more/diamond-spin', display_name: 'Diamond Spin', enabled: false, configuration: { state: 'paused' } },
  { id: 'predict_number', route: '/earn-more/predict-number', display_name: 'Predict Number', enabled: true },
  { id: 'diamond_flip', route: '/earn-more/diamond-flip', display_name: 'Diamond Flip', enabled: false, configuration: { state: 'coming_soon' } },
].map(game => ({ activity_type: 'game', description: 'Game details', ...game }));
const settings = { withdrawalsEnabled: true, minWithdrawalDiamonds: '100', maxDailyWithdrawalDiamonds: '2000', feeBps: 750, diamondsPerUsdc: '125', processingNoticeHours: 24 };
const balance = { availableDiamonds: '1300', reservedDiamonds: '275', totalUnburnedDiamonds: '1575' };
const withdrawal = { destinationWallet: address, requestedDiamonds: '500', grossUsdcBaseUnits: '4000000', feeUsdcBaseUnits: '300000', netUsdcBaseUnits: '3700000', submittedAt: expiredAt };
const history = [
  { ...withdrawal, id: 'pending1', status: 'pending_review', completedAt: null, verifiedPayoutSignature: null },
  { ...withdrawal, id: 'complete1', status: 'completed', completedAt: now, verifiedPayoutSignature: 'verified-fixture' },
];

async function stub(context, initialPlans, declineChat) {
  let activeCount = initialPlans, serverDay = utcDate, serverNow = now, usedChats = 4;
  let rate = 125, withdrawnToday = '1100';
  const submissions = [];
  let chatRequests = 0;
  let entitlementFailure = false, holdEntitlements = false, releaseHeld;
  let diamondRequests = 0;
  const failedSections = new Set();
  await context.route('**/api/plans', route => route.fulfill({ json: { plans: [free, ...paid], diamondsPerUsdc: rate } }));
  await context.route('**/api/diamonds?*', async route => {
    const section = new URL(route.request().url()).searchParams.get('section');
    if (failedSections.has(section)) return route.fulfill({ status: 503, json: {} });
    if (section === 'plans') return route.fulfill({ json: { count: activeCount, expiresAt: Array(activeCount).fill(expiresAt) } });
    if (section === 'chat') {

    diamondRequests++;
    if (holdEntitlements) await new Promise(resolve => { releaseHeld = resolve; });
    }
    return route.fulfill({ json: {
    utcDay: serverDay, totalDiamonds: balance.totalUnburnedDiamonds, ...balance,
    activity: [{ id: 'chat-previous', type: 'Chat reward', diamonds: '6', createdAt: now }],
    subscriptions: [{ id: 'old', plan_id: 'elite', status: 'expired', activated_at: expiredAt, expires_at: expiredAt }],
    chatEntitlements: entitlementFailure ? null : {
      activeSubscriptionCount: activeCount,
      activeSubscriptions: paid.slice(0, activeCount).map((plan, index) => ({
        id: plan.id, planId: plan.id, planName: plan.name, dailyChatLimit: plan.paidChatsPerUtcDay,
        dailyDiamondBudget: plan.dailyDiamondBudget, remainingDiamondCapacity: 200, eligibleDiamondRate: 2, expiresAt: new Date(Date.parse(expiresAt) + index * 3600000).toISOString(),
      })),
      dailyChats: usedChats, eligibleDiamondsPerChat: 2, dailyChatLimit: free.totalChatsPerUtcDay + paid.slice(0, activeCount).reduce((sum, plan) => sum + plan.paidChatsPerUtcDay, 0),
      remainingRewardSlots: 3, dailyDiamondPotential: 11, isFreeFallback: activeCount === 0, policyActive: true, serverTime: serverNow,
    },
  } });
  });
  await context.route('**/api/chat/history', route => route.fulfill({ json: { conversations: [], messages: [] } }));
  await context.route('**/api/chat', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { utcDate: serverDay } });
    chatRequests++;
    if (declineChat) return route.fulfill({ status: 409, json: { message: 'Fixture: chat request declined.', code: 'CHAT_REQUEST_CONFLICT', utcDate: serverDay } });
    return route.fulfill({
      contentType: 'text/event-stream',
      body: 'event: chunk\ndata: {"text":"Fixture chat reply."}\n\nevent: done\ndata: {"diamondsCredited":2,"historySaved":true}\n\n',
    });
  });
  await context.route('**/api/withdrawals', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { settings, balance, submittedTodayDiamonds: withdrawnToday, history } });
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { code: 'INVALID_DESTINATION' } });
  });
  await context.route('**/api/earn-more', route => route.fulfill({ json: {
    serverTime: now, enabled: true, stakeEnabled: true, activities: games, round: null,
    currentEntries: [], currentEntryCount: '0', unclaimedCount: 0, unclaimedDiamonds: '0',
  } }));
  await context.route('**/api/leaderboard/me', route => route.fulfill({ json: { rank: 3, username: 'campaign_ui', lifetimeDiamonds: 378 } }));
  await context.route('**/api/leaderboard?*', route => route.fulfill({ json: { items: [{ rank: 1, username: 'A***', diamonds: '550' }], hasMore: false } }));
  await context.route('**/api/leaderboard/payouts?*', route => route.fulfill({ json: {
    items: [{ username: 'A***', amountUsdc: '3.70', signature: 'verified-fixture', completedAt: now }],
    totals: { totalPaidUsdcBaseUnits: '3700000', payoutCount: '1' },
    diamondTotals: { totalDiamondsMinted: '6250', totalDiamondsBurned: '1875' },
  } }));
  return {
    submissions, get chatRequests() { return chatRequests; },
    setRate(value) { rate = value; },
    exhaustAllowance() { withdrawnToday = '1950'; },
    failSection(section, failed) { if (failed) failedSections.add(section); else failedSections.delete(section); },
    failEntitlements(value) { entitlementFailure = value; },
    holdEntitlements(value) { holdEntitlements = value; },
    releaseEntitlements() { releaseHeld?.(); },
    setActivePlans(value) { activeCount = value; },
    setServerDay(value, chats = 0) { serverDay = value; serverNow = `${value}T12:00:00.000Z`; usedChats = chats; },
    setSpinLive() { const spin = games.find(game => game.id === 'diamond_spin'); spin.enabled = true; spin.configuration.state = 'active'; },
    resetSpin() { const spin = games.find(game => game.id === 'diamond_spin'); spin.enabled = false; spin.configuration.state = 'paused'; },
    get diamondRequests() { return diamondRequests; },
    async waitForDiamondRequests(count) { for (let i = 0; i < 100 && diamondRequests < count; i++) await new Promise(resolve => setTimeout(resolve, 20)); assert.ok(diamondRequests >= count); },
  };
}

try {
  {
    const { page, context } = await setup(390, false, null);
    const fixture = await stub(context, 1, false);
    try {
      fixture.holdEntitlements(true);
      await page.goto(origin + '/dashboard');
      const card = page.getByRole('region', { name: 'Daily Chat Activity' });
      await card.getByLabel('Verifying daily chat activity').waitFor();
      await page.getByText('1,575', { exact: true }).waitFor();
      assert.equal(await page.locator('.dashboard-balance dd').last().innerText(), '1');
      assert.doesNotMatch(await card.innerText(), /temporarily unavailable/);
      fixture.releaseEntitlements();
      fixture.holdEntitlements(false);
      await card.getByText('4 of 14 chats used').waitFor();
      fixture.holdEntitlements(true);
      const before = fixture.diamondRequests;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await fixture.waitForDiamondRequests(before + 1);
      assert.match(await card.innerText(), /4 of 14 chats used/);
      assert.doesNotMatch(await card.innerText(), /temporarily unavailable/);
      const slowResponse = page.waitForResponse(response => response.url().includes('section=chat'));
      fixture.releaseEntitlements();
      await slowResponse;
      fixture.holdEntitlements(false);
      fixture.failEntitlements(true);
      const beforeFailure = fixture.diamondRequests;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await fixture.waitForDiamondRequests(beforeFailure + 1);
      assert.match(await card.innerText(), /4 of 14 chats used/);
      assert.doesNotMatch(await card.innerText(), /temporarily unavailable/);
      const retryResponse = page.waitForResponse(response => response.url().includes('section=chat'));
      fixture.failEntitlements(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await retryResponse;
      await card.getByText('4 of 14 chats used').waitFor();
      fixture.setActivePlans(2);
      const subscriptionResponse = page.waitForResponse(response => response.url().includes('section=chat'));
      await page.evaluate(() => window.dispatchEvent(new Event('subscription-entitlements-changed')));
      await card.getByLabel('Verifying daily chat activity').waitFor();
      await subscriptionResponse;
      await card.getByText('4 of 27 chats used').waitFor();
      const nextDay = new Date(Date.parse(`${utcDate}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
      fixture.failSection('balance', true);
      fixture.failSection('plans', true);
      fixture.holdEntitlements(true);
      const beforeReload = fixture.diamondRequests;
      await page.reload();
      await fixture.waitForDiamondRequests(beforeReload + 1);
      await page.getByText('4 of 27 chats used').waitFor();
      await page.getByText('1,575', { exact: true }).waitFor();
      assert.equal(await page.locator('.dashboard-balance dd').last().innerText(), '2');
      for (const link of ['Wallet', 'Earn More', 'Plans']) {
        const navigation = link === 'Earn More'
          ? page.locator('.dashboard-actions').getByRole('link', { name: link, exact: true })
          : page.locator('.mobile-nav').getByRole('link', { name: link, exact: true });
        await navigation.click();
        await page.locator('.mobile-nav').getByRole('link', { name: 'Home', exact: true }).click();
        await page.getByText('4 of 27 chats used').waitFor();
      }
      assert.equal(fixture.diamondRequests, beforeReload + 1, 'navigation shares the pending allowance read');
      fixture.holdEntitlements(false);
      fixture.releaseEntitlements();
      fixture.failSection('balance', false);
      fixture.failSection('plans', false);
      fixture.setServerDay(nextDay, 0);
      await page.clock.setFixedTime(new Date(`${nextDay}T12:00:00Z`));
      await page.reload();
      const nextDayCard = page.getByRole('region', { name: 'Daily Chat Activity' });
      await nextDayCard.getByText('0 of 27 chats used').waitFor();
      assert.doesNotMatch(await nextDayCard.innerText(), /4 of/);
      await page.locator('.dashboard-balance dd').first().getByText('+0 ◆', { exact: true }).waitFor();
      fixture.setSpinLive();
      await page.goto(origin + '/earn-more');
      const spinButton = page.getByRole('link', { name: 'Play Diamond Spin' });
      await spinButton.waitFor();
      assert.match(await spinButton.getAttribute('class'), /btn-primary/);
      fixture.resetSpin();
    } finally { await context.close(); }
  }
  {
    const { page, context } = await setup(390, false, null);
    const fixture = await stub(context, 1, false);
    fixture.failEntitlements(true);
    try {
      await page.goto(origin + '/dashboard');
      const card = page.getByRole('region', { name: 'Daily Chat Activity' });
      await card.getByText('Chat allowance is temporarily unavailable.').waitFor();
    } finally { await context.close(); }
  }
  {
    const { page, context } = await setup(1024, true, null);
    const fixture = await stub(context, 0, false);
    fixture.holdEntitlements(true);
    try {
      await page.goto(origin + '/dashboard');
      const card = page.getByRole('region', { name: 'Daily Chat Activity' });
      await card.getByLabel('Verifying daily chat activity').waitFor();
      await page.getByText('1,575', { exact: true }).waitFor();
      assert.equal(await page.locator('.dashboard-balance dd').last().innerText(), '0');
      await card.getByRole('button', { name: 'Retry' }).waitFor({ timeout: 20_000 });
      fixture.holdEntitlements(false);
      fixture.releaseEntitlements();
      await card.getByRole('button', { name: 'Retry' }).click();
      await card.getByText('4 of 8 chats used').waitFor();
      console.log('Dashboard chat timeout, independent balance and Free plan count, and retry passed');
    } finally { await context.close(); }
  }
  {
    const { page, context } = await setup(1024, false, null);
    const fixture = await stub(context, 1, false);
    try {
      await page.goto(origin + '/dashboard');
      await page.getByText('4 of 14 chats used').waitFor();
      await page.getByText('1,575', { exact: true }).waitFor();
      const before = fixture.diamondRequests;
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
      });
      await page.waitForTimeout(200);
      assert.equal(fixture.diamondRequests, before);
      fixture.holdEntitlements(true);
      await page.evaluate(() => {
        delete document.visibilityState;
        window.dispatchEvent(new Event('online'));
      });
      await fixture.waitForDiamondRequests(before + 1);
      await context.route('**/api/diamonds?*', route => {
        const authorization = route.request().headers().authorization;
        return authorization?.includes('.other-account') ? route.fulfill({ status: 503, json: {} }) : route.fallback();
      });
      await page.evaluate(() => {
        const key = 'sb-fixture-project-auth-token';
        const session = JSON.parse(localStorage.getItem(key));
        const [header, payload] = session.access_token.split('.');
        const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
        const nextId = '99999999-9999-4999-8999-999999999999';
        const nextPayload = btoa(JSON.stringify({ ...claims, sub: nextId })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
        const next = { ...session, access_token: `${header}.${nextPayload}.other-account`, user: { ...session.user, id: nextId } };
        localStorage.setItem(key, JSON.stringify(next));
        const channel = new BroadcastChannel(key);
        channel.postMessage({ event: 'SIGNED_IN', session: next });
        channel.close();
      });
      await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
      fixture.releaseEntitlements();
      assert.equal(await page.getByText('1,575', { exact: true }).count(), 0);
      assert.equal(await page.getByText('4 of 14 chats used').count(), 0);
      assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key =>
        key.startsWith('aiearn:dashboard-display:v2:33333333-3333-4333-8333-333333333333:')).length), 0);
      console.log('Hidden-tab suppression, reconnect, cross-tab account change and stale response rejection passed');
    } finally { await context.close(); }
  }
  for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440]) {
    for (const dark of [false, true]) {
      const { page, context, state } = await setup(width, dark, null);
      const fixture = await stub(context, width === 320 ? 0 : width === 375 ? 1 : width === 390 ? 2 : 3, dark);
      try {
        await page.goto(origin + '/dashboard');
        await page.getByRole('heading', { name: '@campaign_ui' }).waitFor();
        await page.getByText('11 ◆', { exact: true }).waitFor();
        await page.getByText('3 left', { exact: true }).waitFor();
        await page.getByRole('link', { name: 'Prompt Library' }).waitFor();
        assert.equal(await page.locator('html').evaluate(node => node.classList.contains('dark-mode')), dark);
        await fits(page);
        if (width === 390) {
          await page.getByRole('textbox', { name: 'Message AI EARN' }).fill('Hello from the dashboard');
          await page.getByRole('button', { name: 'Send message' }).click();
          if (dark) await page.getByText(/Fixture: chat request declined/).waitFor();
          else await page.getByText('Fixture chat reply.', { exact: true }).waitFor();
          assert.equal(fixture.chatRequests, 1);
          await page.getByRole('link', { name: 'Open full chat', exact: true }).click();
          await page.waitForURL('**/chat');
          if (!dark) await page.locator('.messages').getByText(/Fixture chat reply/).first().waitFor();
        }

        await page.goto(origin + '/wallet');
        await page.getByText('Estimated value ≈ $12.60 USDC').waitFor();
        await page.getByText('Pending Review', { exact: false }).waitFor();
        await page.getByText('3.70 USDC', { exact: true }).waitFor();
        assert.equal(await page.getByRole('link', { name: 'Deposit', exact: true }).last().getAttribute('href'), '/deposit');
        await fits(page);
        if (width === 430) {
          await page.getByRole('link', { name: 'Deposit', exact: true }).last().click();
          await page.waitForURL('**/deposit');
          await page.getByRole('heading', { name: 'Subscribe with USDC' }).waitFor();
          await page.goBack();
        }
        await page.getByRole('link', { name: 'Withdraw', exact: true }).last().click();
        await page.getByRole('button', { name: 'MAX' }).click();
        assert.equal(await page.getByLabel('Diamonds to withdraw').inputValue(), '900');
        await page.getByText('6.66 USDC', { exact: true }).waitFor();
        assert.equal(await page.getByText(/conversion rate/i).count(), 0);
        await fits(page);
        if (width === 320 || width === 1280) {
          const wallet = page.getByLabel('Destination Solana wallet');
          await wallet.fill('invalid');
          await page.getByRole('button', { name: 'Review withdrawal' }).click();
          await page.getByRole('alert').filter({ hasText: 'Enter a valid Solana wallet address' }).waitFor();
          await wallet.fill(address);
          await page.getByRole('button', { name: 'Review withdrawal' }).click();
          const dialog = page.getByRole('dialog', { name: 'Confirm withdrawal' });
          await dialog.getByText(address, { exact: true }).waitFor();
          await dialog.getByText('900 ◆', { exact: true }).waitFor();
          await fits(page);
          await dialog.getByRole('button', { name: 'Confirm and reserve' }).click();
          await dialog.getByRole('alert').filter({ hasText: 'cannot receive native USDC' }).waitFor();
          assert.equal(fixture.submissions.length, 1);
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          await page.getByRole('button', { name: 'MAX' }).click();
          await page.getByRole('button', { name: 'Review withdrawal' }).click();
          await dialog.getByRole('button', { name: 'Confirm and reserve' }).click();
          await dialog.getByRole('alert').filter({ hasText: 'cannot receive native USDC' }).waitFor();
          assert.equal(fixture.submissions.length, 2);
          assert.equal(fixture.submissions[0].idempotencyKey, fixture.submissions[1].idempotencyKey);
          fixture.exhaustAllowance();
          await page.reload();
          await page.getByText('Your remaining daily allowance is below the minimum withdrawal.').waitFor();
          assert.equal(await page.getByRole('button', { name: 'MAX' }).isEnabled(), false);
        }

        await page.goto(origin + '/earn-more');
        await page.getByRole('link', { name: 'Explore Stake' }).waitFor();
        assert.deepEqual(await page.locator('.earn-hub > section > h3').allTextContents(), ['Stake', 'Games', 'Community Tasks']);
        await page.getByText('Coming soon', { exact: true }).waitFor();
        await page.getByText('Paused', { exact: true }).waitFor();
        assert.equal(await page.locator('.earn-hub a[href^="/prompts"]').count(), 0);
        await page.getByRole('button', { name: 'Games', exact: true }).focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.getByRole('button', { name: 'Games', pressed: true }).count(), 1);
        assert.equal(await page.getByRole('heading', { name: 'Stake', exact: true }).isVisible(), false);
        await page.getByRole('button', { name: 'Tasks', exact: true }).click();
        await page.getByRole('heading', { name: 'Follow & Promote AI EARN' }).waitFor();
        await page.getByRole('button', { name: 'All', exact: true }).click();
        await fits(page);

        await page.goto(origin + '/premium');
        const basic = page.locator('.membership-plan').filter({ has: page.getByRole('heading', { name: 'Basic', exact: true }) });
        await basic.getByText('13 Basic + 8 Free').waitFor();
        await basic.getByText('23 Basic + 10 Free').waitFor();
        await basic.getByText('33 ◆', { exact: true }).waitFor();
        const combined = width === 320 ? 8 : width === 375 ? 14 : width === 390 ? 27 : 47;
        await page.locator('.membership-summary').getByText(String(combined), { exact: true }).waitFor();
        await page.getByText('11 ◆', { exact: true }).waitFor();
        await page.getByText('Previous subscription expired.').waitFor();
        assert.equal(await page.getByRole('button', { name: 'Active subscription', exact: true }).count(), width === 320 ? 0 : width === 375 ? 1 : width === 390 ? 2 : 3, dark);
        assert.equal(await page.getByRole('button', { name: 'Add subscription', exact: true }).count(), width === 320 ? 5 : width === 375 ? 4 : width === 390 ? 3 : 0);
        await fits(page);

        await page.goto(origin + '/leaderboard');
        await page.getByRole('heading', { name: 'Platform statistics' }).waitFor();
        await page.getByText('Estimate ≈ $50.00 USDC').waitFor();
        await page.getByText('Estimate ≈ $15.00 USDC').waitFor();
        await page.getByText('378 lifetime Diamonds').waitFor();
        await page.getByRole('button', { name: 'Live Payouts' }).click();
        await page.getByText('A*** received 3.70 USDC').waitFor();
        await fits(page);
        if (width === 390) {
          fixture.setRate(250);
          await page.reload();
          await page.getByText('Estimate ≈ $25.00 USDC').waitFor();
        }
        assert.deepEqual(state.errors, []);
        console.log(`Six account pages passed at ${width}px in ${dark ? 'dark' : 'light'} mode`);
      } catch (error) {
        console.error(`Failed at ${width}px in ${dark ? 'dark' : 'light'} mode at ${page.url()}`);
        console.error((await page.locator('body').innerText()).slice(0, 2200));
        throw error;
      } finally { await context.close(); }
    }
  }
} finally { await browser.close(); }
