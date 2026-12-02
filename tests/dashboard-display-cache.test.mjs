import test from 'node:test';
import assert from 'node:assert/strict';

const storage = new Map();
globalThis.window = { localStorage: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
  get length() { return storage.size; },
  key: index => [...storage.keys()][index] ?? null,
} };

const { readDashboardSection, writeDashboardSection, clearDashboardDisplaySnapshot } = await import('../src/lib/dashboard/display-cache.ts');
const { diamondSpinResultCopy } = await import('../src/lib/diamond-spin/result-display.ts');
const userId = 'user-a';
const verifiedAt = Date.now() - 1000;
const midnight = Date.parse(`${new Date(verifiedAt).toISOString().slice(0, 10)}T00:00:00Z`) + 86_400_000;

test('dashboard cache isolates accounts and expires daily data without removing balance or plans', () => {
  writeDashboardSection(userId, 'balance', { total: '173' }, verifiedAt);
  writeDashboardSection(userId, 'plans', { count: 0, validUntil: midnight + 3600000 }, verifiedAt);
  writeDashboardSection(userId, 'earned', { day: '2026-11-22', amount: 4 }, verifiedAt);
  writeDashboardSection(userId, 'chat', { day: new Date(verifiedAt).toISOString().slice(0, 10), validUntil: midnight, used: 4, limit: 10, configuredLimit: 16, remaining: 6, budget: 20, rollingCapacity: 90, policyActive: true }, verifiedAt);
  assert.equal(readDashboardSection(userId, 'chat', midnight - 1)?.value.remaining, 6);
  assert.equal(readDashboardSection(userId, 'chat', midnight - 1)?.value.configuredLimit, 16);
  assert.equal(readDashboardSection(userId, 'chat', midnight - 1)?.value.rollingCapacity, 90);
  assert.equal(readDashboardSection('user-b', 'balance', midnight), null);
  assert.equal(readDashboardSection(userId, 'chat', midnight), null);
  assert.equal(readDashboardSection(userId, 'earned', midnight), null);
  assert.equal(readDashboardSection(userId, 'balance', midnight)?.value.total, '173');
  assert.equal(readDashboardSection(userId, 'plans', midnight)?.value.count, 0);
});

test('malformed sections and older writes do not replace valid account data', () => {
  writeDashboardSection(userId, 'balance', { total: '99' }, verifiedAt - 1);
  assert.equal(readDashboardSection(userId, 'balance', midnight)?.value.total, '173');
  storage.set('aiearn:dashboard-display:v2:user-a:chat', '{');
  assert.equal(readDashboardSection(userId, 'chat', midnight), null);
  clearDashboardDisplaySnapshot(userId);
  assert.equal(storage.size, 0);
});

test('Diamond Spin result copy uses the recorded paid wager and excludes fee disclosure on losses', () => {
  for (const wager of ['10', '20', '50', '100', '200', '375']) {
    assert.deepEqual(diamondSpinResultCopy({ matches: [0, 0, 0, 0, 0], kind: 'paid', wager, fee: '1' }), {
      matched: false, loss: `Lost ${Number(wager).toLocaleString()} Diamonds.`, showFeeDisclosure: false,
    });
  }
  assert.equal(diamondSpinResultCopy({ matches: [0, 0, 0, 0, 0], kind: 'free', wager: '200', fee: '0' }).loss, null);
  assert.equal(diamondSpinResultCopy({ matches: [3, 0, 0, 0, 0], kind: 'paid', wager: '20', fee: '2' }).showFeeDisclosure, true);
  assert.equal(diamondSpinResultCopy({ matches: [0, 0, 0, 0, 0], kind: 'paid', fee: '1' }).loss, null);
});
