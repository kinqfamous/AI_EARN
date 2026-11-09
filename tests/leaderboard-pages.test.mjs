import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/app/api/leaderboard/route.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function routeFor(users) {
  const calls = [];
  const exports = {};
  const mockRpc = async (name, args) => {
    assert.equal(name, 'get_public_leaderboard');
    calls.push(args);
    const ranked = users
      .filter(user => args.p_period === 'all_time' || user.periods.includes(args.p_period))
      .sort((a, b) => b.diamonds - a.diamonds || a.id.localeCompare(b.id))
      .map((user, index) => ({ rank: index + 1, username: `${user.username.slice(0, 2)}***`, diamonds: user.diamonds }));
    return ranked.slice(args.p_offset, args.p_offset + args.p_limit);
  };
  const require = () => ({ databaseRpc: mockRpc, supabasePublicApiConfig: () => ({ configured: true }) });
  new Function('require', 'exports', 'Response', compiled)(require, exports, Response);
  return { get: exports.GET, calls };
}

const users = Array.from({ length: 65 }, (_, index) => ({
  id: String(index).padStart(3, '0'), username: `User${index + 1}`,
  diamonds: 1000 - Math.floor(index / 2), periods: index < 30 ? ['daily', 'weekly'] : ['weekly'],
}));

test('65 users paginate into stable 20, 20, 20, 5 pages with private fields excluded', async () => {
  const { get, calls } = routeFor(users);
  const pages = [];
  for (const offset of [0, 20, 40, 60]) {
    const response = await get(new Request(`https://example.test/api/leaderboard?period=all_time&limit=20&offset=${offset}`));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    pages.push(await response.json());
  }
  assert.deepEqual(pages.map(page => page.items.map(row => row.rank)), [
    Array.from({ length: 20 }, (_, i) => i + 1),
    Array.from({ length: 20 }, (_, i) => i + 21),
    Array.from({ length: 20 }, (_, i) => i + 41),
    Array.from({ length: 5 }, (_, i) => i + 61),
  ]);
  assert.deepEqual(pages.map(page => page.hasMore), [true, true, true, false]);
  assert.deepEqual(calls.map(call => [call.p_offset, call.p_limit]), [[0, 21], [20, 21], [40, 21], [60, 21]]);
  assert.equal(new Set(pages.flatMap(page => page.items.map(row => row.username))).size, 1);
  assert.ok(pages.flatMap(page => page.items).every(row => Object.keys(row).sort().join(',') === 'diamonds,rank,username' && row.username.endsWith('***')));
  const previous = await (await get(new Request('https://example.test/api/leaderboard?period=all_time&limit=20&offset=40'))).json();
  assert.deepEqual(previous.items, pages[2].items);
});

test('time filters, empty results, and invalid offsets remain bounded', async () => {
  const { get } = routeFor(users);
  const daily = await (await get(new Request('https://example.test/api/leaderboard?period=daily&limit=20&offset=20'))).json();
  assert.deepEqual(daily.items.map(row => row.rank), Array.from({ length: 10 }, (_, i) => i + 21));
  assert.equal(daily.hasMore, false);
  const empty = await (await routeFor([]).get(new Request('https://example.test/api/leaderboard?limit=20&offset=0'))).json();
  assert.deepEqual(empty.items, []);
  assert.equal(empty.hasMore, false);
  assert.equal((await get(new Request('https://example.test/api/leaderboard?offset=-1'))).status, 400);
});
