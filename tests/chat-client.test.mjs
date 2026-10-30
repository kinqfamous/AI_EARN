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
