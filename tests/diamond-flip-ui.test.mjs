import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const page = read('../src/components/diamond-flip/DiamondFlipPage.tsx');
const css = read('../src/components/diamond-flip/DiamondFlip.module.css');
const routes = read('../src/components/App.tsx');
const earnMore = read('../src/components/EarnMorePage.tsx');
const migration = read('../supabase/migrations/202611100006_diamond_flip_ui_terms_and_global_stats.sql');
const consolidation = read('../supabase/migrations/202611210009_universal_stake_pool.sql');

test('legacy Flip liquidity routes and links open the universal Stake dashboard', () => {
  assert.match(routes, /pathname === '\/earn-more\/diamond-flip\/liquidity' && <StakePage\/>/);
  assert.match(page, /href="\/earn-more\/stake">Stake/);
  assert.match(page, /href="\/earn-more\/diamond-flip" className=\{styles\.backLink\}|← Back to Game/);
  assert.match(page, /aria-label="Global Diamond Flip statistics"/);
  for (const label of ['Available Liquidity','Total Diamonds Wagered','Total Diamonds Burned']) assert.ok(page.includes(label));
  assert.match(migration, /'availableLiquidity',\(p\.equity-p\.exposure\)::text/);
  assert.match(migration, /sum\(wager\).*status in \('accepted','completed'\)/);
  assert.match(migration, /sum\(burned_delta\).*event_type='settlement'/);
  assert.match(consolidation, /update game_private\.stake_pools set title='Stake'/);
  assert.match(consolidation, /Only the universal Stake pool accepts new operations/);
  assert.match(consolidation, /diamond_spin_admin_pre_consolidation/);
});

test('first-time terms acceptance is an unchecked modal and never resumes a wager or deposit automatically', () => {
  assert.match(page, /checked=\{termsChecked\}/);
  assert.match(page, /disabled=\{busy\|\|!termsChecked\}/);
  assert.match(page, /I Agree & Continue/);
  assert.match(page, /await flipPost\(\{action:'terms',version:data\.terms\.version\}\)/);
  assert.match(page, /setNotice\(termsIntent==='deposit'\?/);
  assert.match(page, /const beginFlip=\(\)=>\{if\(!data\?\.termsAccepted\)\{openTerms\('flip'\);return;\}void prepare\(\);\}/);
  assert.match(page, /const startDeposit=\(\)=>\{if\(!data\?\.termsAccepted\)\{openTerms\('deposit'\);return;\}setConfirm\('deposit'\);\}/);
  assert.match(page, /const saveReinvestment=\(\)=>\{if\(auto&&!data\?\.termsAccepted\)\{openTerms\('reinvest'\);return;\}/);
  assert.match(page, /onClick=\{saveReinvestment\}>Save reinvestment preference/);
  assert.match(migration, /insert into public\.diamond_flip_terms/);
  assert.match(migration, /p_action='mode' and p_auto and not exists[\s\S]*Current Diamond Flip terms required/);
  assert.match(migration, /update public\.diamond_flip_config[\s\S]*terms_version='2026-11-10-v2'/);
  assert.doesNotMatch(migration, /update public\.diamond_flip_terms_acceptances/);
});

test('mobile layout uses fluid widths and stacks liquidity actions without hiding overflow', () => {
  assert.match(css, /width:100%; max-width:980px; min-width:0/);
  assert.match(css, /grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /@media\(max-width:520px\)[\s\S]*\.liquidityActions \{ grid-template-columns:minmax\(0,1fr\)/);
  assert.doesNotMatch(css, /overflow-x:\s*hidden/);
  assert.match(css, /\.game input \{ min-width:0; font-size:16px/);
  assert.match(page, /Back to Game/);
});

test('Earn More uses a compact, flat coin icon and keeps Diamond Flip terms access', () => {
  assert.match(earnMore, /activity.id === 'diamond_flip' \? Coins/);
  assert.match(earnMore, /<GameAccessButton game=\{activity.id\}/);
  assert.match(earnMore, /earn-activity-grid/);
});

test('processing animation is bounded and accepted wagers can recover automatically', () => {
  assert.match(page, /const flipAnimationMs = 2400/);
  assert.match(page, /setAnimating\(false\);\s*\}, flipAnimationMs\)/);
  assert.match(page, /pending&&animating&&[\s\S]*Processing your flip…/);
  assert.match(page, /pending&&!animating&&[\s\S]*Your wager was accepted\. The result is pending\./);
  assert.match(page, /response\.status === 'accepted' && !recoveryAttempted[\s\S]*?await recover\(/);
  assert.match(page, /action:'recover',id:pending\.id/);
  assert.match(page, /attempts < statusAttempts[\s\S]*?else setCheckMode\(null\)/);
  assert.match(page, /onClick=\{\(\)=>\{setError\(''\);setCheckMode\('recover'\);\}\}/);
  assert.match(page, /document\.addEventListener\('visibilitychange',onVisibility\)/);
  assert.match(page, /document\.visibilityState !== 'visible'/);
  assert.match(page, /controller\.abort\(\);\s*clearTimeout\(retry\)/);
});

test('submission persists the prepared wager before sending it and recovery reuses it', () => {
  const start = page.indexOf('const submitFlip =');
  const end = page.indexOf('const liquidity=', start);
  assert.ok(start >= 0 && end > start);
  const submit = page.slice(start, end);
  assert.match(submit, /if \(!prepared \|\| pendingFlipRef\.current \|\| submitting\.current\) return/);
  assert.match(submit, /id:prepared\.id/);
  assert.match(submit, /if \(!persistPending\(payload\)\)[\s\S]*?setPending\(payload\)[\s\S]*?submitRound\(payload\)/);
  assert.match(page, /manualRecovery && response\.status === 'prepared' && pending\.originalObserved !== false[\s\S]*?submitRound\(pending, signal\)/);
  assert.match(page, /const round = readPending\(\)/);
  assert.match(page, /\['localStorage', 'sessionStorage'\] as const/);
});

test('only the tracked wager can set the result and a late response cannot replace it', () => {
  assert.match(page, /if \(!mounted\.current \|\| pendingFlipRef\.current\?\.id !== id\) return false/);
  assert.match(page, /response\.status === 'completed' && response\.flip\?\.id === id && response\.flip\.status === 'completed'/);
  assert.match(page, /response\.flip\.outcome === 'heads' \|\| response\.flip\.outcome === 'tails'[\s\S]*?setResult\(response\.flip\)/);
  assert.match(page, /if \(response\.id !== round\.id\) return/);
  assert.match(page, /controller\.signal\.aborted \|\| resolveRound\(pending\.id, response\)/);
  assert.match(page, /setResult\(response\.flip\)[\s\S]*?pendingFlipRef\.current = null/);
});

test('a rejected submission only clears after abandonment confirms expiry', () => {
  assert.match(page, /rejectionCodes\.has\(cause\.code\)[\s\S]*?action:'abandon',id:round\.id[\s\S]*?resolveRound\(round\.id, response, cause\.message\)/);
  assert.match(page, /response\.status === 'expired'[\s\S]*?clearPending\(id\)/);
  assert.match(page, /if \(result && !animating\) clearPending\(result\.id\)/);
});

test('the verified outcome controls the final face and losing flips show the recorded wager', () => {
  assert.match(page, /face=\{result\?\.outcome\|\|pending\?\.choice\|\|choice\}/);
  assert.match(page, /result\?\.status==='completed'&&result\.outcome&&!animating/);
  assert.match(page, /result\.outcome===result\.choice\?<[\s\S]*?Fee burned: \{fmt\(result\.fee\)\} ◆/);
  assert.match(page, /<b>You lost!<\/b><span>\{`Lost \$\{fmt\(result\.wager\)\} ◆`\}<\/span>/);
  assert.match(page, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(page, /Math\.random\(\).*outcome|outcome\s*=\s*choice/);
  assert.doesNotMatch(page, /verificationNotice|setVerificationNotice|verifyAcceptedFlip/);
  assert.match(page, /diamond-flip-receipt/);
});
