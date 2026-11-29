import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { browser, origin, setup } from './helpers/campaign-browser.mjs';

const baseline = process.env.ACCOUNT_UI_BASELINE === '1';
const screenshots = process.env.ACCOUNT_UI_SCREENSHOTS;
const address = '9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y9y';
const amount = '8.125407';
const invoice = {
  id: '11111111-1111-4111-8111-111111111111',
  receiving_wallet: address,
  amount_usdc_base_units: '8125407',
  status: 'pending',
  expires_at: new Date(Date.now() + 3600000).toISOString(),
};
const notice = 'Using multiple accounts to manipulate Free rewards or referral commissions is strictly prohibited. Accounts involved in such activities may be suspended or permanently banned.';

async function check(width, dark) {
  const { page, context, state } = await setup(width, dark, null);
  const folder = screenshots && join(screenshots, baseline ? 'before' : 'after');
  const screenshot = async name => {
    if (!folder) return;
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: join(folder, `${width}-${dark ? 'dark' : 'light'}-${name}.jpg`), type: 'jpeg', quality: 88 });
  };
  let paid = false;
  await context.route('**/api/chat/history', route => route.fulfill({ json: { conversations: [], messages: [] } }));
  await context.route('**/api/notifications', route => route.fulfill({ json: {
    notifications: [],
    announcements: [{ id: 'fixture-announcement', title: 'Discover what’s new on AI EARN',
      message: 'Synthetic announcement for layout verification.', created_at: new Date().toISOString(), read_at: null }],
  } }));
  await context.route('**/api/referrals', route => route.fulfill({ json: {
    code: 'EARN23456789', referralCount: 3, limit: paid ? 20 : 5, unlimited: false,
    remaining: paid ? 17 : 2, newReferralsLocked: false, activeEarningReferrals: 2,
    pendingFractionalUnits: '45', claimableDiamonds: '10', claimedDiamonds: '8',
    claimEligible: true, lifetimeCommissionFractionalUnits: '225', referrals: [], settlements: [],
  } }));
  await context.route('**/api/plans', route => route.fulfill({ json: {
    plans: [{ id: 'starter', name: 'Starter', enabled: true, monthlyPriceUsdc: 8, referralLimit: 20,
      diamondsPerEligibleChat: 2, maxChatsPerUtcDay: 10, monthlyDiamondCap: 200 }],
  } }));
  await context.route('**/api/payments/**', route => route.fulfill({ json: { intent: invoice } }));
  try {
    await page.goto(origin + '/dashboard');
    await page.getByRole('heading', { name: '@campaign_ui', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Open announcement: Discover what’s new on AI EARN' }).waitFor();
    await page.getByRole('heading', { name: 'Total Diamond balance' }).waitFor();
    const username = page.getByRole('heading', { name: '@campaign_ui', exact: true });
    if (!baseline) {
      assert.equal(await page.getByText('Welcome back,', { exact: true }).count(), 0);
      assert.equal(await page.getByText('Your AI EARN dashboard overview', { exact: true }).count(), 0);
      assert.equal(await username.evaluate(node => getComputedStyle(node).fontSize), width < 768 ? '20px' : '22px');
    }
    await screenshot('dashboard');

    await page.goto(origin + '/referrals');
    await page.getByText('3 / 5 used · 2 remaining', { exact: true }).waitFor();
    await screenshot('referrals');
    if (!baseline) {
      const policy = page.getByRole('complementary', { name: 'Referral Policy' });
      assert.equal(await policy.locator('p').innerText(), notice);
      assert.ok(await policy.evaluate(node => node.previousElementSibling?.textContent?.includes('Share your link')));
      paid = true;
      await page.reload();
      await page.getByText('3 / 20 used · 17 remaining', { exact: true }).waitFor();
      await policy.waitFor();
    }

    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.goto(origin + '/deposit');
    await page.getByRole('button', { name: 'Create Starter payment request' }).click();
    const copy = page.getByRole('button', { name: 'Copy deposit address', exact: true });
    await copy.waitFor();
    if (!baseline) {
      const field = page.getByLabel('Deposit address', { exact: true });
      assert.equal(await field.inputValue(), address);
      assert.ok(await field.isEnabled());
      assert.ok(await copy.evaluate(node => node.previousElementSibling?.matches('input[readonly]')));
      assert.equal(await page.getByRole('button', { name: 'Copy deposit address', exact: true }).count(), 1);
      const bounds = await copy.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await page.getByText('Deposit address', { exact: true }).evaluate(label => label.scrollIntoView({ block: 'center' }));
    await page.getByText('Payment request created. Send the exact USDC amount shown.', { exact: true }).waitFor({ state: 'hidden' });
    await screenshot('deposit');
    await copy.click();
    if (!baseline) {
      await page.getByText('Copied', { exact: true }).waitFor();
      assert.equal(await copy.getAttribute('title'), 'Copied');
      assert.equal(await page.getByText('Copied to clipboard.', { exact: true }).count(), 0);
      if (dark) await screenshot('deposit-copied');
    }
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), address);
    await page.getByRole('button', { name: 'Copy exact USDC amount' }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), amount);
    assert.deepEqual(state.errors, []);
    console.log(`${baseline ? 'Before' : 'After'} ${width}px ${dark ? 'dark' : 'light'} passed`);
  } finally { await context.close(); }
}

try {
  for (const width of [320, 1440]) for (const dark of [false, true]) await check(width, dark);
} finally { await browser.close(); }
