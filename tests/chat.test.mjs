import test from 'node:test';
import assert from 'node:assert/strict';
import { localChatStorage, DEVELOPMENT_USER_ID } from '../src/lib/chat/local-storage.ts';
import { completedPromptCount, contextForChatRequest, latestTwoMessages } from '../src/lib/chat/selectors.ts';

const store = new Map();
globalThis.window = {};
globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const conversation = (id, date) => ({ id, userId: DEVELOPMENT_USER_ID, title: id, utcDate: date, createdAt: `${date}T10:00:00.000Z`, updatedAt: `${date}T10:00:00.000Z` });
const message = (id, conversationId, role, content, status = 'complete') => ({ id, conversationId, role, content, createdAt: `${today}T10:00:00.000Z`, status });

test('daily storage shows only current-day conversations and messages', () => {
  store.clear();
  localChatStorage.upsertConversation(conversation('old', yesterday));
  localChatStorage.upsertConversation(conversation('today', today));
  localChatStorage.upsertMessage(message('old-message', 'old', 'user', 'Yesterday'));
  localChatStorage.upsertMessage(message('new-message', 'today', 'user', 'Hello'));
  const current = localChatStorage.getDay(DEVELOPMENT_USER_ID, today);
  assert.deepEqual(current.conversations.map((item) => item.id), ['today']);
  assert.deepEqual(current.messages.map((item) => item.content), ['Hello']);
  assert.equal(localChatStorage.getDay(DEVELOPMENT_USER_ID, yesterday).messages[0]?.content, 'Yesterday');
});

test('dashboard preview returns the latest two individual messages', () => {
  const items = [message('1', 'today', 'user', 'Hello'), message('2', 'today', 'assistant', 'Hi'), message('3', 'today', 'user', 'Follow-up')];
  assert.deepEqual(latestTwoMessages(items).map((item) => item.content), ['Hi', 'Follow-up']);
  assert.equal(latestTwoMessages(items).length, 2);
});

test('daily usage counts completed user prompts only', () => {
  const items = [message('1', 'today', 'user', 'Hello'), message('2', 'today', 'assistant', 'Hi'), message('3', 'today', 'user', 'Failed', 'failed')];
  assert.equal(completedPromptCount(items), 1);
});

test('Gemini context excludes failed messages and retains long completed assistant replies', () => {
  const items = [
    message('u1', 'today', 'user', 'First question'),
    message('a1', 'today', 'assistant', 'A'.repeat(3_500)),
    message('u2', 'today', 'user', 'Failed question', 'failed'),
    message('a2', 'today', 'assistant', 'Failed partial answer', 'failed'),
    message('u3', 'today', 'user', 'Retry question', 'pending'),
  ];
  assert.deepEqual(contextForChatRequest(items, 'u3'), [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'A'.repeat(3_500) },
    { role: 'user', content: 'Retry question' },
  ]);
});

test('deleting a conversation removes its local messages', () => {
  store.clear();
  localChatStorage.upsertConversation(conversation('delete-me', today));
  localChatStorage.upsertMessage(message('m', 'delete-me', 'user', 'Remove'));
  localChatStorage.deleteConversation('delete-me');
  assert.deepEqual(localChatStorage.getDay(DEVELOPMENT_USER_ID, today), { conversations: [], messages: [] });
});
