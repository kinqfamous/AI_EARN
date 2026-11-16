import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createListingCache } from '../src/components/campaigns/listing-cache.ts';

test('concurrent mounts share a request; return visits retain data during revalidation', async () => {
  const cache = createListingCache();
  let resolve, calls = 0;
  const fetcher = () => { calls++; return new Promise((r) => { resolve = r; }); };
  const first = cache.load('session:official:0', fetcher);
  assert.equal(cache.load('session:official:0', fetcher), first);
  await Promise.resolve();
  resolve({ campaigns: ['saved'] });
  await first;
  assert.equal(calls, 1);
  const refresh = cache.load('session:official:0', fetcher);
  assert.deepEqual(cache.read('session:official:0').data.campaigns, ['saved']);
  await Promise.resolve();
  resolve({ campaigns: [] });
  await refresh;
  assert.deepEqual(cache.read('session:official:0').data.campaigns, []);
  assert.equal(cache.read('other-session:official:0'), undefined);
  assert.equal(cache.read('session:community:0'), undefined);
  assert.equal(cache.read('session:official:1'), undefined);
});

test('failure releases the request for Retry and preserves the prior snapshot', async () => {
  const cache = createListingCache();
  await cache.load('key', async () => ['saved']);
  await assert.rejects(cache.load('key', async () => { throw Error('offline'); }));
  assert.equal(cache.read('key').pending, undefined);
  assert.deepEqual(cache.read('key').data, ['saved']);
  assert.deepEqual(await cache.load('key', async () => ['new']), ['new']);
});

test('old snapshots expire and retained pagination is bounded', async () => {
  const cache = createListingCache();
  await cache.load('expired', async () => []);
  cache.read('expired').updatedAt = Date.now() - 300_001;
  assert.equal(cache.read('expired'), undefined);
  for (let page = 0; page < 12; page++) await cache.load(String(page), async () => [page]);
  assert.equal(cache.read('0'), undefined);
  assert.deepEqual(cache.read('11').data, [11]);
});
