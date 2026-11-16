// Loopback fixtures only. Timing measurements are controlled browser observations,
// not Netlify/Supabase production latency.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { browser, setup, origin, fits } from './helpers/campaign-browser.mjs';
const baseline = process.env.EARN_LOADING_BASELINE === '1';
const measurements = [];
await mkdir('docs/earn-more-loading-evidence', { recursive: true });
async function scenario(width, dark) {
  const t = await setup(width, dark);
  const starts = [], done = [];
  let fail = false, hold = true, holdGames = true;
  const pending = [], pendingGames = [];
  let resolveSocial;
  const socialSettled = new Promise((resolve) => { resolveSocial = resolve; });
  let skeletonSize;
  t.page.on('request', (req) => {
    const url = new URL(req.url());
    if (['/api/social-tasks', '/api/earn-more', '/api/campaigns'].includes(url.pathname)) starts.push({ path: url.pathname, kind: url.searchParams.get('kind'), time: Date.now() });
  });
  await t.context.route('**/api/social-tasks', async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    done.push({ path: 'social', time: Date.now() });
    resolveSocial();
    return route.fallback();
  });
  await t.context.route('**/api/earn-more', async (route) => {
    if (holdGames) await new Promise((r) => pendingGames.push(r));
    return route.fallback();
  });
  await t.context.route('**/api/campaigns?**', async (route) => {
    if (hold) await new Promise((r) => pending.push(r));
    else await new Promise((r) => setTimeout(r, 600));
    if (fail) return route.fulfill({ status: 503, json: { message: 'Fixture unavailable' } });
    return route.fallback();
  });
  try {
    await t.page.goto(origin + '/earn-more');
    if (!baseline) {
      try { await t.page.locator('.diamond-loader').waitFor(); }
      catch (cause) { console.error('No loader diagnostic', { starts, done, gamesPending: pendingGames.length, campaignsPending: pending.length, body: (await t.page.locator('body').innerText()).slice(0, 1400) }); throw cause; }
      assert.match(await t.page.locator('.diamond-loader-message').innerText(), /^Loading activities/);
      assert.equal(await t.page.getByRole('heading', { name: 'Community Tasks', exact: true }).count(), 0, 'sections stay hidden until initial reads settle');
      await fits(t.page);
      assert.equal(await t.page.locator('.task-skeleton').count(), 0, 'Earn More does not render skeleton cards');
      await t.page.screenshot({ path: `docs/earn-more-loading-evidence/loading-${width}-${dark ? 'dark' : 'light'}.png`, fullPage: true });
      await socialSettled;
      assert.equal(done.length, 1, 'social tasks settled while other required reads remain pending');
      assert.equal(await t.page.locator('.diamond-loader').count(), 1, 'social completion alone does not end initial loading');
      hold = false;
      pending.splice(0).forEach((r) => r());
      await t.page.waitForTimeout(250);
      assert.equal(await t.page.locator('.diamond-loader').count(), 1, 'campaign completion alone does not end initial loading');
      holdGames = false;
      pendingGames.splice(0).forEach((r) => r());
    }
    await t.page.getByRole('link', { name: 'View Quest', exact: true }).waitFor();
    const renderedAt = Date.now();
    await t.page.getByRole('heading', { name: 'Follow & Promote AI EARN', exact: true }).waitFor();
    const campaigns = starts.filter((s) => s.path === '/api/campaigns');
    const first = Math.min(...starts.map((s) => s.time));
    const loadedSize = await t.page.locator('[aria-labelledby="community-tasks-heading"] .earn-activity').first().boundingBox();
    const measurement = { width, dark, campaignRequests: campaigns.length, firstCampaignStartMs: Math.min(...campaigns.map((s) => s.time)) - first, questVisibleMs: renderedAt - first, campaignBeforeSocialFinished: campaigns[0].time < done[0].time, loadedHeight: loadedSize?.height };
    measurements.push(measurement);
    assert.equal(campaigns.length, baseline ? 4 : 2);
    if (!baseline) assert.ok(campaigns.every((s) => s.time < done[0].time), 'campaigns start before social response');
    await fits(t.page);
    const card = t.page.locator('.campaign-list-card').first();
    if (!baseline) assert.ok((await card.boundingBox()).height >= 252);
    await t.page.screenshot({ path: `docs/earn-more-loading-evidence/loaded-${width}-${dark ? 'dark' : 'light'}.png`, fullPage: true });
    if (baseline) return;
    await t.page.reload();
    await t.page.locator('.diamond-loader').waitFor();
    await t.page.getByRole('link', { name: 'View Quest', exact: true }).waitFor();
    assert.equal(await t.page.locator('.task-skeleton').count(), 0, 'direct refresh keeps the branded loader and never inserts skeleton cards');
    // Navigate through the existing details/back links: exercise a real remount.
    await t.page.getByRole('link', { name: 'View Quest', exact: true }).click();
    await t.page.getByRole('button', { name: 'Join campaign', exact: true }).waitFor();
    hold = true;
    const returnedAt = Date.now();
    await t.page.locator('a[href="/earn-more"]').first().click();
    await t.page.getByRole('link', { name: 'View Quest', exact: true }).waitFor();
    assert.equal(await t.page.getByText(/Refreshing saved listings|Loading (community tasks|tasks and quests)/i).count(), 0, 'background refreshes do not replace the branded loader with text placeholders');
    measurement.cachedCardsVisibleMs = Date.now() - returnedAt;
    assert.equal(await t.page.locator('.task-skeleton').count(), 0);
    assert.equal(await t.page.getByRole('link', { name: 'View Quest', exact: true }).count(), 1);
    assert.equal(await t.page.getByText('Up to 80 ◆', { exact: false }).count(), 0, 'cached rewards hidden');
    fail = true; hold = false; pending.splice(0).forEach((r) => r());
    await t.page.getByRole('button', { name: 'Retry', exact: true }).first().waitFor();
    assert.equal(await t.page.locator('.task-skeleton').count(), 0);
    fail = false;
    const beforeRetry = starts.filter((s) => s.path === '/api/campaigns').length;
    await t.page.getByRole('button', { name: 'Retry', exact: true }).first().click();
    await t.page.getByText('Up to 80 ◆', { exact: false }).waitFor();
    assert.equal(starts.filter((s) => s.path === '/api/campaigns').length, beforeRetry + 1);
    // Visibility event while hidden must not fetch even when snapshots are old.
    const beforeHidden = starts.length;
    await t.page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await t.page.waitForTimeout(1100);
    assert.equal(starts.length, beforeHidden);
    await t.page.evaluate(() => {
      const current = Date.now;
      Date.now = () => current() + 61_000;
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await t.page.getByText('Up to 80 ◆', { exact: false }).waitFor();
    assert.equal(starts.filter((s) => s.path === '/api/campaigns').length, beforeRetry + 3, 'one revalidation per section on visible return');
    const afterVisible = starts.filter((s) => s.path === '/api/campaigns').length;
    await t.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await t.page.waitForTimeout(100);
    assert.equal(starts.filter((s) => s.path === '/api/campaigns').length, afterVisible, 'fresh visible event does not refetch');
    assert.deepEqual(t.state.errors, []);
    console.log(`PASS loading, cache, stale masking, failure/Retry, hidden tab, no overflow: ${width}px ${dark ? 'dark' : 'light'}`);
  } finally { pending.splice(0).forEach((r) => r()); pendingGames.splice(0).forEach((r) => r()); await t.context.close(); }
}
async function coldFailure(mode) {
  const t = await setup(390, true);
  let failing = true;
  await t.context.route('**/api/campaigns?**', async (route) => {
    if (mode === 'partial' && new URL(route.request().url()).searchParams.get('kind') !== 'official') return route.fallback();
    if (!failing) return route.fallback();
    if (mode === 'timeout') return; // Leave the request pending until its client deadline.
    return route.fulfill({ status: mode === 'malformed' ? 200 : 503, json: mode === 'malformed' ? { campaigns: null } : { code: 'CAMPAIGNS_UNAVAILABLE' } });
  });
  try {
    await t.page.goto(origin + '/earn-more');
    await t.page.getByRole('button', { name: 'Retry', exact: true }).first().waitFor({ timeout: 20000 });
    assert.equal(await t.page.locator('.task-skeleton').count(), 0);
    assert.equal(await t.page.getByRole('heading', { name: 'Games', exact: true }).count(), 1);
    if (mode === 'partial') assert.equal(await t.page.getByRole('link', { name: 'View Quest', exact: true }).count(), 0, 'failed official section does not fabricate a quest');
    failing = false;
    await t.page.getByRole('button', { name: 'Retry', exact: true }).first().click();
    await t.page.getByRole('link', { name: 'View Quest', exact: true }).waitFor();
    console.log(`PASS cold ${mode}: loading clears, Games survives, Retry recovers`);
  } finally { await t.context.close(); }
}
async function emptyInitial() {
  const t = await setup(390, false);
  await t.context.route('**/api/social-tasks', (route) => route.fulfill({ json: { tasks: [] } }));
  await t.context.route('**/api/campaigns?**', (route) => route.fulfill({ json: { campaigns: [], hasMore: false, serverTime: new Date().toISOString() } }));
  try {
    await t.page.goto(origin + '/earn-more');
    await t.page.getByText('No tasks or quests are available yet.', { exact: true }).waitFor();
    await t.page.getByText('No community tasks are available yet.', { exact: true }).waitFor();
    assert.equal(await t.page.locator('.diamond-loader').count(), 0);
    assert.equal(await t.page.getByRole('heading', { name: 'Games', exact: true }).count(), 1);
    console.log('PASS empty official, community and social responses resolve as ready');
  } finally { await t.context.close(); }
}
try {
  for (const width of baseline ? [1280] : [320, 390, 768, 1280]) {
    for (const dark of baseline ? [false] : [false, true]) await scenario(width, dark);
  }
  if (!baseline) for (const mode of ['error', 'malformed', 'timeout', 'partial']) await coldFailure(mode);
  if (!baseline) await emptyInitial();
  await writeFile(`docs/earn-more-loading-evidence/${baseline ? 'before' : 'after'}.json`, JSON.stringify(measurements, null, 2) + '\n');
  console.log(measurements);
} finally { await browser.close(); }
