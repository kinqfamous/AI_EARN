import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readGameTerms, acceptGameTerms } from '../src/lib/earn-more/game-terms.ts';

test('entry checks each game independently and does not submit participation requests', async () => {
  const calls = [];
  const request = async path => {
    calls.push(path);
    return path === '/api/diamond-flip'
      ? { terms: { version: 'flip-v2', body: 'Flip risks' }, termsAccepted: false }
      : { terms: { version: 'predict-v1', body: 'Prediction risks' }, termsAccepted: true };
  };
  assert.deepEqual(await readGameTerms('diamond_flip', request), { terms: { version: 'flip-v2', body: 'Flip risks' }, termsAccepted: false });
  assert.deepEqual(await readGameTerms('predict_number', request), { terms: { version: 'predict-v1', body: 'Prediction risks' }, termsAccepted: true });
  assert.deepEqual(calls, ['/api/diamond-flip', '/api/earn-more']);
});

for (const game of ['predict_number', 'diamond_flip']) {
  test(`${game} acceptance posts only explicit terms consent and rechecks current server state`, async () => {
    const calls = [];
    const request = async (path, init) => {
      calls.push({ path, ...(init ? { method: init.method, body: JSON.parse(init.body) } : {}) });
      return init ? { accepted: true } : { terms: { version: 'v1', body: 'Game specific terms' }, termsAccepted: true };
    };
    assert.equal((await acceptGameTerms(game, 'v1', request)).termsAccepted, true);
    assert.deepEqual(calls, game === 'diamond_flip' ? [
      { path: '/api/diamond-flip', method: 'POST', body: { action: 'terms', version: 'v1' } },
      { path: '/api/diamond-flip' },
    ] : [
      { path: '/api/earn-more/terms', method: 'POST', body: { accepted: true, version: 'v1' } },
      { path: '/api/earn-more' },
    ]);
  });
}

test('a newly published version remains unaccepted even after saving the previous version', async () => {
  const status = await acceptGameTerms('diamond_flip', 'v1', async (_, init) => init ? { ok: true } : {
    terms: { version: 'v2', body: 'New risks' }, termsAccepted: false,
  });
  assert.equal(status.termsAccepted, false);
  assert.equal(status.terms.version, 'v2');
});

test('missing terms and authentication or save failures never report acceptance', async () => {
  for (const snapshot of [null, {}, { terms: null }, { terms: { version: 1, body: 'Wrong version' }, termsAccepted: true }]) {
    await assert.rejects(readGameTerms('predict_number', async () => snapshot), /terms are unavailable/);
  }
  await assert.rejects(readGameTerms('diamond_flip', async () => { throw new Error('AUTH_REQUIRED'); }), /AUTH_REQUIRED/);
  let calls = 0;
  await assert.rejects(acceptGameTerms('predict_number', 'v1', async () => { calls++; throw new Error('Acceptance failed'); }), /Acceptance failed/);
  assert.equal(calls, 1);
});

test('card modal requires an unchecked checkbox, navigates only on server acceptance and cancels without an API call', () => {
  const button = readFileSync(new URL('../src/components/GameAccessButton.tsx', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('../src/components/GameAccessButton.module.css', import.meta.url), 'utf8');
  assert.match(button, /useState\(false\).*\[busy/);
  assert.match(button, /disabled=\{busy \|\| !checked\}/);
  assert.match(button, /if \(next\.termsAccepted\) \{ router\.push\(href\)/);
  assert.match(button, /I have read and agree to the Terms &amp; Conditions\./);
  assert.match(button, /scrollTo\(\{ top: 0 \}\)/);
  assert.match(button, /className=\{styles\.error\} role="alert"/);
  assert.match(styles, /\.body \{[^}]*overflow:auto/);
  assert.match(styles, /\.dialog \{[^}]*max-height:calc\(100dvh/);
  assert.match(styles, /\.error \{[^}]*overflow-wrap:anywhere/);
  const close = button.match(/const close =[^\n]+/)?.[0] || '';
  assert.ok(close);
  assert.doesNotMatch(close, /flipApi|router\.push|acceptGameTerms/);
  const listing = readFileSync(new URL('../src/components/EarnMorePage.tsx', import.meta.url), 'utf8');
  assert.match(listing, /activity\.id === 'predict_number' \|\| activity\.id === 'diamond_flip' \? <GameAccessButton/);
});

test('decorative rotation has no financial actions and retains the existing card slot', () => {
  const coin = readFileSync(new URL('../src/components/diamond-flip/GoldCoin.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/components/diamond-flip/GoldCoin.module.css', import.meta.url), 'utf8');
  const cards = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8');
  assert.doesNotMatch(coin, /fetch\(|flipPost|flipApi|wager|settlement\(/);
  assert.match(css, /\.showcase \{ animation: showcase 8s linear infinite/);
  assert.match(css, /@keyframes showcase.*rotateY\(0deg\).*rotateY\(360deg\)/);
  assert.match(css, /prefers-reduced-motion: reduce.*\.showcase.*animation: none/);
  assert.match(cards, /\.diamond-flip-activity \.earn-activity-icon\{[^}]*width:42px;height:42px/);
  assert.match(cards, /\.diamond-flip-activity \.earn-activity-icon>span\{position:absolute/);
});
