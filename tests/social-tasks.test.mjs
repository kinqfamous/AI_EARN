import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseXPostUrl } from '../src/lib/social-tasks/x-post.ts';

test('X status URLs normalize supported hosts and share queries', () => {
 for (const input of [
  'https://x.com/AiearnChat/status/123456789',
  'https://mobile.x.com/AiearnChat/status/123456789?s=20',
  'https://twitter.com/AiearnChat/status/123456789?ref_src=twsrc',
  'https://www.twitter.com/AiearnChat/status/000123456789#fragment',
 ]) assert.deepEqual(parseXPostUrl(input), { username: 'AiearnChat', postId: '123456789', url: 'https://x.com/AiearnChat/status/123456789' });
});

test('share links without a username are accepted' , () => {
 for (const input of ['https://x.com/i/status/123?s=20', 'https://twitter.com/i/web/status/123']) assert.deepEqual(parseXPostUrl(input), { username: null, postId: '123', url: 'https://x.com/i/status/123' });
});

test('profile, spoofed, non-HTTPS and non-status links are rejected', () => {
 for (const input of [
  'https://x.com/AiearnChat', 'https://x.com/AiearnChat/status/',
  'https://x.com/AiearnChat/status/not-a-number', 'https://x.com/AiearnChat/status/0',
  'https://x.com.evil.test/AiearnChat/status/123', 'https://evil.test/x.com/AiearnChat/status/123',
  'http://x.com/AiearnChat/status/123', 'https://x.com@evil.test/AiearnChat/status/123',
  'https://x.com/AiearnChat/status/123/extra', 'https://x.com/i/status/nope',
 ]) assert.equal(parseXPostUrl(input), null, input);
});

test('database enforces one submission, unique post, immutable evidence and atomic review', async () => {
 const sql = await readFile(new URL('../supabase/migrations/202611090001_x_social_task.sql', import.meta.url), 'utf8');
 assert.match(sql, /unique\(task_id,user_id\)/);
 assert.match(sql, /unique\(task_id,post_id\)/);
 assert.match(sql, /Social submission evidence is immutable/);
 assert.match(sql, /Task currently closed/);
 assert.match(sql, /for update;[\s\S]+Submission already reviewed/);
 assert.match(sql, /admin_adjust_diamonds\(p_actor,v_submission\.user_id,v_submission\.reward_diamonds/);
 assert.match(sql, /v_submission\.id\);/);
 assert.match(sql, /status='approved'[\s\S]+reward_adjustment_id=v_adjustment/);
 assert.match(sql, /users read own social submissions/);
 assert.match(sql, /grant execute on function public\.social_review\(uuid,uuid,text,text\) to service_role/);
});


test('social admin route requires verified Super Admin and MFA for writes', async () => {
 const route = await readFile(new URL('../src/app/api/admin/social-tasks/route.ts', import.meta.url), 'utf8');
 assert.match(route, /getManagementContext\(request\)/);
 assert.match(route, /isSuperAdmin\(context\)/);
 assert.match(route, /write && !context\.aal2/);
 assert.match(route, /social_set_open/);
 assert.match(route, /social_review/);
 const participant = await readFile(new URL('../src/app/api/social-tasks/route.ts', import.meta.url), 'utf8');
 assert.match(participant, /requireUser\(request\)/);
 assert.match(participant, /getFinancialOperationBlockResponse\(userId\)/);
 assert.match(participant, /parseXPostUrl\(body\.postUrl\)/);
});
