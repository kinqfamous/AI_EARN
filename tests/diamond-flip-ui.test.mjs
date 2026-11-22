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

test('normal flip processing is separate from recovery and only unresolved status enables recovery controls', () => {
  assert.match(page, /type FlipPhase = 'idle'\|'processing'\|'uncertain'/);
  assert.match(page, /setFlipPhase\('processing'\);setStatusCheckReady\(false\)/);
  assert.match(page, /flipPhase==='processing'\?'showcase':'select'/);
  assert.match(page, /pending&&flipPhase==='uncertain'&&/);
  assert.match(page, /pending\?'Processing your flip…':'Submitting your flip…'/);
  assert.match(page, /response\.status==='completed'&&response\.flip/);
  assert.match(page, /response\.status==='accepted'&&attempts<6/);
  assert.match(page, /response\.status==='not_found'&&attempts<6/);
  assert.doesNotMatch(page, /response\.status==='expired'\|\|response\.status==='not_found'/);
  assert.match(page, /confirmedFlipIds\.current\.has\(accepted\.id\)/);
  assert.match(page, /sequence!==statusSequence\.current/);
  assert.match(page, /pending&&flipPhase==='uncertain'[\s\S]*Recover the same flip/);
});

test('losing flips show only the server-recorded wager and preserve prior outcomes when selection changes',()=>{
  assert.match(page,/result\?\.status==='completed'&&result\.outcome&&!animating/);
  assert.match(page,/<b>You lost!<\/b><span>\{`Lost \$\{fmt\(result\.wager\)\} ◆`\}<\/span>/);
  assert.match(page,/result\.outcome===result\.choice\?<[\s\S]*?Fee burned: \{fmt\(result\.fee\)\} ◆/);
  assert.doesNotMatch(page,/:<><b>You lost!<\/b>[\s\S]*?Fee burned/);
  assert.match(page,/onClick=\{\(\)=>setChoice\(side\)\}/);
  assert.match(page,/onChange=\{e=>setWager\(e\.target\.value\.replace\(\/\\D\/g,''\)\)\}/);
  assert.match(page,/response\.status==='completed'&&response\.flip[\s\S]*?setResult\(response\.flip\)/);
  assert.match(page,/settled\?\.status==='completed'[\s\S]*?setResult\(settled\)/);
  assert.match(css,/\.loss \{ color:var\(--text-primary\); background:var\(--surface-raised\)/);
});
