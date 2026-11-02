import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiRetryFetch, parseRetryAfter } from '../src/lib/chat/gemini-fetch.ts';

test('retries a 429 within the bounded delay and honors Retry-After', async () => {
  let calls = 0;
  const delays = [];
  const fetch = createGeminiRetryFetch({
    attempts: 3, initialDelayMs: 10, maxDelayMs: 100, random: () => 0.5,
    sleep: async (ms) => delays.push(ms),
    fetcher: async () => ++calls === 1
      ? Response.json({}, { status: 429, headers: { 'Retry-After': '0.02' } })
      : Response.json({ ok: true }),
  });
  const response = await fetch('https://gemini.test');
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(delays, [20]);
});

test('retries a transient 503 with jitter, but never retries client or access errors', async () => {
  let calls = 0;
  const fetch = createGeminiRetryFetch({
    attempts: 3, initialDelayMs: 10, maxDelayMs: 100, random: () => 0,
    sleep: async () => {},
    fetcher: async () => ++calls === 1 ? Response.json({}, { status: 503 }) : Response.json({ ok: true }),
  });
  assert.equal((await fetch('https://gemini.test')).status, 200);
  assert.equal(calls, 2);

  for (const status of [400, 401, 403, 404]) {
    calls = 0;
    const noRetry = createGeminiRetryFetch({ attempts: 3, fetcher: async () => { calls += 1; return Response.json({}, { status }); } });
    assert.equal((await noRetry('https://gemini.test')).status, status);
    assert.equal(calls, 1, `HTTP ${status} should not retry`);
  }
});

test('respects long Retry-After and caps total attempts', async () => {
  let calls = 0;
  const fetch = createGeminiRetryFetch({
    attempts: 10, initialDelayMs: 1, maxDelayMs: 5,
    fetcher: async () => { calls += 1; return Response.json({}, { status: 429, headers: { 'Retry-After': '60' } }); },
  });
  assert.equal((await fetch('https://gemini.test')).status, 429);
  assert.equal(calls, 1);
  assert.equal(parseRetryAfter('2'), 2000);
});

test('stops promptly when the caller aborts during a retry delay', async () => {
  const controller = new AbortController();
  const fetch = createGeminiRetryFetch({
    attempts: 3, initialDelayMs: 1000, maxDelayMs: 1000,
    fetcher: async () => Response.json({}, { status: 503 }),
  });
  const pending = fetch('https://gemini.test', { signal: controller.signal });
  setTimeout(() => controller.abort(new Error('cancelled')), 5);
  await assert.rejects(pending, /cancelled/);
});
