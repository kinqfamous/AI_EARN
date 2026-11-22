import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('Games & Staking exposes all six admin sections and keeps legacy paths mapped', async () => {
  const [panel, management, app] = await Promise.all([
    read('../src/components/admin/GamesStakingManagementPanel.tsx'),
    read('../src/components/admin/ManagementPage.tsx'),
    read('../src/components/App.tsx'),
  ]);
  for (const label of ['Overview', 'Prediction Game', 'Diamond Flip', 'Diamond Spin', 'Staking', 'Free Spin Promotions']) {
    assert.match(panel, new RegExp(`label: '${label.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}'`));
  }
  for (const [path, section] of [['/admin/prediction', 'prediction'], ['/admin/diamond-flip', 'flip'], ['/admin/diamond-spin', 'promotions']]) {
    assert.match(panel, new RegExp(`'${path}': '${section}'`));
    assert.ok(management.includes(`path === '${path}'`));
    assert.ok(app.includes(`'${path}'`));
  }
  assert.match(management, /\['Games & Staking', '\/admin\/games-staking'\]/);
  assert.match(app, /\['Games & Staking', '\/admin\/games-staking'\]/);
  assert.doesNotMatch(management, /\['Prediction game', '\/admin\/prediction'\]|\['Diamond Flip', '\/admin\/diamond-flip'\]|\['Free Spin Management', '\/admin\/diamond-spin'\]/);
  assert.doesNotMatch(app, /\['Prediction game', '\/admin\/prediction'\]|\['Diamond Flip', '\/admin\/diamond-flip'\]|\['Free Spin Management', '\/admin\/diamond-spin'\]/);
});

test('Prediction Game panel keeps its existing admin APIs and remains independent of Stake', async () => {
  const [prediction, adminRoute, roundsRoute, entriesRoute, playerRoute, stakeRoute] = await Promise.all([
    read('../src/components/admin/PredictionManagementPanel.tsx'),
    read('../src/app/api/admin/prediction/route.ts'),
    read('../src/app/api/admin/prediction/rounds/route.ts'),
    read('../src/app/api/admin/prediction/entries/route.ts'),
    read('../src/app/api/earn-more/entries/route.ts'),
    read('../src/app/api/stake/route.ts'),
  ]);
  for (const endpoint of ['/api/admin/prediction', '/api/admin/prediction/entries', '/api/admin/prediction/cancel', '/api/admin/prediction/retry', '/api/admin/prediction/rounds']) {
    assert.ok(prediction.includes(endpoint), `missing existing admin endpoint ${endpoint}`);
  }
  assert.match(adminRoute, /prediction_config/);
  assert.match(roundsRoute, /prediction_create_round/);
  assert.match(entriesRoute, /prediction_entries/);
  assert.match(playerRoute, /prediction_enter/);
  assert.doesNotMatch(playerRoute, /stake_(?:manage|reserve|settle)/i);
  assert.doesNotMatch(stakeRoute, /prediction_(?:enter|tick|settle)/i);
});
