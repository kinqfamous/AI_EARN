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

test('original processing animation and safe unresolved wager recovery are restored', () => {
  assert.match(page, /type FlipPhase = 'idle'\|'processing'\|'uncertain'/);
  assert.match(page, /setFlipPhase\('processing'\);setStatusCheckReady\(false\)/);
  assert.match(page, /motion=\{animating\?'settled':flipPhase==='processing'\?'showcase':'select'\}/);
  assert.match(page, /pending&&flipPhase==='uncertain'&&/);
  assert.match(page, /pending\?'Processing your flip…':'Submitting your flip…'/);
  assert.match(page, /response\.status==='completed'&&response\.flip/);
  assert.match(page, /response\.status==='accepted'[\s\S]*?attempts<6/);
  assert.match(page, /response\.status==='not_found'&&attempts<6/);
  assert.match(page, /pollTimer\.current=setTimeout\(check,1200\)/);
  assert.match(page, /pollTimer\.current=setTimeout\(check,2000\)/);
  assert.match(page, /next\.flips\.find\(f=>f\.status==='accepted'&&!confirmedFlipIds\.current\.has\(f\.id\)\)/);
  assert.match(page, /sequence!==statusSequence\.current/);
  assert.match(page, /pending&&flipPhase==='uncertain'&&[\s\S]*Recover the same flip/);
  assert.match(page, /document\.addEventListener\('visibilitychange',onVisibility\)/);
  assert.match(page, /checking\|\|document\.visibilityState!=='visible'/);
  assert.match(page, /state\.pendingFlips\.length>0/);
  assert.doesNotMatch(page, /pendingNotice|pendingStable|backendAccepted/);
});

test('wager confirmation retains the original identifier and server-result sequence', () => {
  const start = page.indexOf('const submitFlip=');
  const end = page.indexOf('const liquidity=', start);
  const submit = page.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(submit.indexOf("setFlipPhase('processing')") < submit.indexOf('await flipPost'));
  assert.ok(submit.indexOf('setPending(payload)') < submit.indexOf('await flipPost'));
  assert.match(submit, /const acknowledgement=await flipPost<\{id:string;pending:boolean\}>\(payload\)/);
  assert.match(submit, /setStatusCheckReady\(acknowledgement\.id===payload\.id&&acknowledgement\.pending===false\?'settled':true\)/);
  assert.match(page, /if\(statusCheckReady==='settled'\)void check\(\);\s*else pollTimer\.current=setTimeout\(check,1200\)/);
  assert.doesNotMatch(submit, /accepted\.flip|setResult\(accepted/);
  assert.ok(submit.indexOf('await flipPost') < submit.indexOf('void load()'));
  assert.match(page, /motion=\{animating\?'settled':flipPhase==='processing'\?'showcase':'select'\}/);
});

test('only the tracked wager can resolve from a snapshot and late status responses are ignored', () => {
  assert.match(page, /if\(!trackedFlipId&&accepted\)/);
  assert.match(page, /next\.flips\.find\(f=>f\.id===trackedFlipId&&f\.status==='completed'&&!confirmedFlipIds\.current\.has\(f\.id\)\)/);
  assert.match(page, /const response=await flipApi[\s\S]*?if\(confirmedFlipIds\.current\.has\(id\)\)return;\s*if\(response\.status==='completed'/);
});

test('verified results alone set the final face and both win and loss use the same server outcome', () => {
  assert.match(page, /response\.status==='completed'&&response\.flip[\s\S]*?setResult\(response\.flip\)/);
  assert.match(page, /face=\{result\?\.outcome\|\|choice\}/);
  assert.match(page, /result\.outcome===result\.choice\?/);
  assert.match(page, /result\?\.status==='completed'&&result\.outcome&&!animating/);
  assert.doesNotMatch(page, /Math\.random\(\).*outcome|outcome\s*=\s*choice/);
  assert.match(page, /setTimeout\(\(\)=>\{timer\.current=null;setAnimating\(false\);\},2400\)/);
});

test('rejection, lost acknowledgement, duplicate taps, stale responses, and refresh keep the same wager safe', () => {
  assert.match(page, /if\(inFlight\.current\)return/);
  assert.match(page, /if\(cause instanceof FlipApiError&&cause\.requestRejected\)[\s\S]*?setFlipPhase\('idle'\)[\s\S]*?throw cause/);
  assert.match(page, /setStatusCheckReady\(true\);throw cause/);
  assert.match(page, /localStorage\.setItem\(storageKey\(pendingKey\),JSON\.stringify\(payload\)\)/);
  assert.match(page, /const payload:PendingFlip=body\|\|\{action:'flip',id:prepared!\.id/);
  assert.match(page, /sequence!==statusSequence\.current/);
  assert.match(page, /if\(stopped\|\|sequence!==statusSequence\.current\|\|!mounted\.current\)return/);
  assert.match(page, /localStorage\.getItem\(storageKey\(pendingKey\)\)\|\|sessionStorage\.getItem\(storageKey\(pendingKey\)\)/);
  assert.match(page, /if\(timer\.current\)clearTimeout\(timer\.current\)/);
  assert.match(page, /return\(\)=>\{stopped=true;document\.removeEventListener\('visibilitychange',onVisibility\);if\(pollTimer\.current\)clearTimeout\(pollTimer\.current\);\}/);
  assert.match(page, /prefers-reduced-motion: reduce/);
});

test('fairness verification notification is absent while settlement and recovery statuses remain', () => {
  assert.doesNotMatch(page, /Fairness verified: proof, payout and original saved commitment receipt match\./);
  assert.doesNotMatch(page, /verificationNotice|setVerificationNotice|verifyAcceptedFlip/);
  assert.doesNotMatch(page, /<th>Fairness<\/th>|>Verify<\/button>/);
  assert.match(page, /const onVisibility=\(\)=>\{if\(document\.visibilityState==='visible'[\s\S]*?void check\(\);\}/);
  assert.match(page, /if\(response\.status==='completed'&&response\.flip\)[\s\S]*?setResult\(response\.flip\)/);
  assert.match(page, /setFlipPhase\('uncertain'\)/);
  assert.match(page, /pending&&flipPhase==='uncertain'[\s\S]*Check result/);
  assert.match(page, /pending\?'Processing your flip…':'Submitting your flip…'/);
  assert.doesNotMatch(page, /Your wager was accepted\. The result is processing\./);
  assert.doesNotMatch(page, /Settlement pending|pendingNotice|pendingStable/);
  assert.match(page, /diamond-flip-receipt/);
});

test('losing flips show only the server-recorded wager and preserve prior outcomes when selection changes',()=>{
  assert.match(page,/result\?\.status==='completed'&&result\.outcome&&!animating/);
  assert.match(page,/<b>You lost!<\/b><span>\{`Lost \$\{fmt\(result\.wager\)\} ◆`\}<\/span>/);
  assert.match(page,/result\.outcome===result\.choice\?<[\s\S]*?Fee burned: \{fmt\(result\.fee\)\} ◆/);
  assert.doesNotMatch(page,/:<><b>You lost!<\/b>[\s\S]*?Fee burned/);
  assert.match(page,/onClick=\{\(\)=>setChoice\(side\)\}/);
  assert.match(page,/onChange=\{e=>setWager\(e\.target\.value\.replace\(\/\\D\/g,''\)\)\}/);
  assert.match(page,/response\.status==='completed'&&response\.flip[\s\S]*?setResult\(response\.flip\)/);
  assert.doesNotMatch(page,/accepted\.flip/);
  assert.match(page,/void load\(\)\.catch\(\(\)=>\{\}\)/);
  assert.match(css,/\.loss \{ color:var\(--text-primary\); background:var\(--surface-raised\)/);
});
