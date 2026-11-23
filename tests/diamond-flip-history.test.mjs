import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const endpoint = await readFile(new URL('../src/app/api/diamond-flip/history/route.ts', import.meta.url), 'utf8');
const migration = await readFile(new URL('../supabase/migrations/202611230003_diamond_flip_recent_history.sql', import.meta.url), 'utf8');
const page = await readFile(new URL('../src/components/diamond-flip/DiamondFlipPage.tsx', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/components/diamond-flip/DiamondFlip.module.css', import.meta.url), 'utf8');
const scheduled = await readFile(new URL('../netlify/functions/diamond-flip-scheduled.mjs', import.meta.url), 'utf8');
const api = await readFile(new URL('../src/app/api/diamond-flip/route.ts', import.meta.url), 'utf8');

test('fallback worker runs every minute while normal acceptance still finalizes immediately', () => {
  assert.match(scheduled, /schedule: '\* \* \* \* \*'/);
  assert.match(api, /diamond_flip_accept[\s\S]*?diamond_flip_finalize/);
});

test('Diamond Flip history uses stable server-side ten-row cursor pagination', () => {
  assert.match(migration, /where f\.status in \('accepted', 'completed'\)/);
  assert.match(migration, /order by f\.created_at desc, f\.id desc\s+limit 11/i);
  assert.match(migration, /select \* from page order by created_at desc, id desc limit 10/i);
  assert.match(migration, /select count\(\*\) > 10 from page/i);
  assert.match(migration, /into v_page, v_has_more, v_cursor\s+from visible/i);
  assert.match(migration, /\(f\.created_at, f\.id\) < \(p_cursor_at, p_cursor_id\)/i);
  assert.match(migration, /public\.mask_public_username\(coalesce\(p\.username, 'user'\)\)/);
  assert.match(migration, /'outcome', case when status = 'completed'/);
  assert.match(migration, /'netResult', case when status = 'completed' then \(payout - wager\)/);
  assert.doesNotMatch(migration, /'email'|'wallet'|'user_id'/i);
  assert.match(endpoint, /createHmac/);
  assert.match(endpoint, /timingSafeEqual/);
  assert.match(endpoint, /INVALID_CURSOR/);
});

test('history is lazy-loaded in an inline accordion with verified results and replace-page controls', () => {
  assert.match(page, /Recent Game History/);
  assert.match(page, /View Recent Game History/);
  assert.doesNotMatch(page, /Settlement pending[\s\S]*Your wager has been accepted/);
  assert.match(page, /row\.status==='accepted'\?\s*<strong className=\{styles\.historyPending\}>Pending settlement/);
  assert.match(page, /const trackedFlipId=pendingFlipRef\.current\?\.id/);
  assert.match(page, /if\(completed\)[\s\S]*?setResult\(completed\)/);
  assert.match(page, /Payout: \{fmt\(row\.payout/);
  assert.match(page, /Net result: \{BigInt\(row\.netResult/);
  assert.match(page, /aria-expanded=\{historyOpen\} aria-controls="diamond-flip-history-panel"/);
  assert.match(page, /Previous[\s\S]*Page \{historyPage\}[\s\S]*Next/);
  assert.match(page, /const openRecentHistory=\(\)=>\{[\s\S]*setHistoryOpen\(true\);[\s\S]*loadRecentHistory\(1,true\)/);
  assert.match(page, /if\(!historyOpen\|\|view!=='game'\)return/);
  assert.match(page, /AbortController\(\)/);
  assert.match(page, /diamond-flip-result-confirmed/);
  assert.match(page, /const visibleHistory=historyPages\[historyPage\]\?\.results\|\|\[\]/);
  assert.doesNotMatch(page, /historyDialog|AccessibleDialog titleId="flip-history-title"/);
  assert.doesNotMatch(page, /Load More/);
  assert.match(css, /\.historyPanel \{ display:grid/);
  assert.match(css, /\.historyPanel\[hidden\] \{ display:none/);
  assert.match(css, /\.historySpinner/);
});
