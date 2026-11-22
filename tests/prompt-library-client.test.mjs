import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePromptAccount, promptAccessLabel, PromptAccountDataError } from '../src/lib/prompts/normalize.ts';

test('account normalization supplies empty unlocked and favorites lists for older or partial responses', () => {
  const account = normalizePromptAccount({ paid: false, limit: 2, day: '2026-11-21' });
  assert.deepEqual(account.unlocked, []);
  assert.deepEqual(account.favorites, []);
  assert.equal(account.limit, 2);
  assert.equal(account.paid, false);
});

test('account normalization keeps only valid unlock ids and prompt cards', () => {
  const card = { id: 'prompt-id', slug: 'prompt-slug', title: 'Prompt', description: 'Description', category: 'business',
    featured: false, publishedAt: '2026-11-21T00:00:00Z', updatedAt: '2026-11-21T00:00:00Z', indexable: true };
  const account = normalizePromptAccount({ paid: true, limit: 2, day: '2026-11-21', unlocked: ['one', null], favorites: [card, { id: 'bad' }] });
  assert.deepEqual(account.unlocked, ['one']);
  assert.deepEqual(account.favorites, [card]);
});

test('account normalization rejects a non-account response without crashing its caller', () => {
  assert.throws(() => normalizePromptAccount(undefined), PromptAccountDataError);
  assert.throws(() => normalizePromptAccount({ paid: false, limit: 'two', day: '2026-11-21' }), PromptAccountDataError);
});

test('access indicator reflects authoritative policy values without hardcoded allowance', () => {
  const free=normalizePromptAccount({paid:false,limit:5,day:'2026-11-22',unlocked:['one']});
  const paid=normalizePromptAccount({paid:true,limit:5,day:'2026-11-22'});
  assert.equal(promptAccessLabel(free,true,true,false,false),'Free plan · 1/5 used · Resets at 00:00 UTC');
  assert.equal(promptAccessLabel(paid,true,true,false,false),'Paid membership · Full prompt access');
  assert.equal(promptAccessLabel(undefined,true,true,true,false),'Library temporarily unavailable');
  assert.equal(promptAccessLabel(undefined,true,true,false,true),'Prompt access details temporarily unavailable');
  assert.equal(promptAccessLabel(undefined,true,false,false,false),'Sign in to view your prompt access');
  assert.equal(promptAccessLabel(undefined,false,false,false,false),'Checking prompt access…');
});
