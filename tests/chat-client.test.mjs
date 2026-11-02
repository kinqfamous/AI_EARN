import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatRequestError, streamChat } from '../src/lib/chat/client.ts';

const request = { conversationId: '00000000-0000-4000-8000-000000000001', utcDate: '2026-10-30', messages: [{ role: 'user', content: 'Hello' }] };

test('stream parser handles split events and completes once', async () => {
  const originalFetch = globalThis.fetch;
  const encoder = new TextEncoder();
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: meta\ndata: {"utcDate":"2026-10-30"}\n\nevent: ch'));
      controller.enqueue(encoder.encode('unk\ndata: {"text":"Hi"}\n\nevent: done\ndata: {"utcDate":"2026-10-30"}\n\n'));
      controller.close();
    },
  }), { status: 200 });
  try {
    const seen = [];
    await streamChat(request, new AbortController().signal, (event) => seen.push(event));
    assert.deepEqual(seen.map((event) => event.event), ['meta', 'chunk', 'done']);
    assert.equal(seen[1].data.text, 'Hi');
  } finally { globalThis.fetch = originalFetch; }
});

test('day-change response asks the client to reset before retrying', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ code: 'DAY_CHANGED', utcDate: '2026-10-31', message: 'New UTC day' }, { status: 409 });
  try {
    await assert.rejects(streamChat(request, new AbortController().signal, () => {}), (error) => error instanceof ChatRequestError && error.code === 'DAY_CHANGED' && error.utcDate === '2026-10-31');
  } finally { globalThis.fetch = originalFetch; }
});

test('an incomplete stream cannot be treated as a successful response', async () => {
  const originalFetch = globalThis.fetch;
  const encoder = new TextEncoder();
  globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('event: chunk\ndata: {"text":"partial"}\n\n')); controller.close(); } }), { status: 200 });
  try {
    await assert.rejects(streamChat(request, new AbortController().signal, () => {}), (error) => error instanceof ChatRequestError && error.code === 'INCOMPLETE_STREAM');
  } finally { globalThis.fetch = originalFetch; }
});

test('a confirmed bad_jwt triggers exactly one forced refresh and one chat retry', async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  let refreshes = 0;
  globalThis.fetch = async (_url, init = {}) => {
    requests.push(new Headers(init.headers));
    if (requests.length === 1) return Response.json({ code: 'SESSION_TOKEN_REJECTED' }, { status: 401 });
    return new Response('event: done\ndata: {"utcDate":"2026-10-30","diamondsCredited":0}\n\n', {
      status: 200, headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  try {
    await streamChat(request, new AbortController().signal, () => {}, {
      refresh: async () => { refreshes += 1; return { access_token: 'fresh-access-token' }; }, clear: () => assert.fail('valid refreshed session must not be cleared'),
    });
    assert.equal(refreshes, 1);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].get('Authorization'), 'Bearer fresh-access-token');
  } finally { globalThis.fetch = originalFetch; }
});

test('a transient refresh failure does not retry chat or clear the session', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  let clears = 0;
  globalThis.fetch = async () => { requests += 1; return Response.json({ code: 'SESSION_TOKEN_REJECTED' }, { status: 401 }); };
  try {
    await assert.rejects(streamChat(request, new AbortController().signal, () => {}, {
      refresh: async () => { throw new Error('Temporary network failure'); }, clear: () => { clears += 1; },
    }), (error) => error instanceof ChatRequestError && error.code === 'AUTH_REFRESH_TEMPORARY');
    assert.equal(requests, 1);
    assert.equal(clears, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('a refreshed token rejected again clears this browser session and requires login', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  let refreshes = 0;
  let clears = 0;
  globalThis.fetch = async () => { requests += 1; return Response.json({ code: 'SESSION_TOKEN_REJECTED' }, { status: 401 }); };
  try {
    await assert.rejects(streamChat(request, new AbortController().signal, () => {}, {
      refresh: async () => { refreshes += 1; return { access_token: 'also-rejected' }; }, clear: () => { clears += 1; },
    }), (error) => error instanceof ChatRequestError && error.code === 'SESSION_REAUTH_REQUIRED');
    assert.equal(refreshes, 1);
    assert.equal(requests, 2);
    assert.equal(clears, 1);
  } finally { globalThis.fetch = originalFetch; }
});
