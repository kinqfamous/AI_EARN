import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifySchedulerRequest } from '../supabase/functions/_shared/scheduler-auth.mjs';
import { isPermanentEmailFailure, retryDelaySeconds } from '../supabase/functions/_shared/email-retry.mjs';
import sendSchedule, { config as sendScheduleConfig } from '../netlify/functions/send-emails-scheduled.mjs';
import expireSchedule, { config as expireScheduleConfig } from '../netlify/functions/expire-subscriptions-scheduled.mjs';

const emailMigration = await readFile(new URL('../supabase/migrations/202611030001_email_system.sql', import.meta.url), 'utf8');
const senderSource = await readFile(new URL('../supabase/functions/send-emails/index.ts', import.meta.url), 'utf8');
const config = await readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8');

test('scheduler authentication rejects missing, malformed, wrong, and short credentials', async () => {
  const secret = 'a'.repeat(64);
  assert.equal(await verifySchedulerRequest(new Request('https://edge.test', { method: 'POST' }), secret), false);
  assert.equal(await verifySchedulerRequest(new Request('https://edge.test', { method: 'POST', headers: { authorization: `Bearer ${'b'.repeat(64)}` } }), secret), false);
  assert.equal(await verifySchedulerRequest(new Request('https://edge.test', { method: 'POST', headers: { authorization: secret } }), secret), false);
  assert.equal(await verifySchedulerRequest(new Request('https://edge.test', { method: 'POST', headers: { authorization: `Bearer ${secret}` } }), ''), false);
  assert.equal(await verifySchedulerRequest(new Request('https://edge.test', { method: 'POST', headers: { authorization: `Bearer ${'a'.repeat(31)}` } }), 'a'.repeat(31)), false);
});

test('valid dedicated scheduler credential is accepted', async () => {
  const secret = 'a'.repeat(64);
  const request = new Request('https://edge.test', { method: 'POST', headers: { authorization: `Bearer ${secret}` } });
  assert.equal(await verifySchedulerRequest(request, secret), true);
});

test('scheduled Netlify invocations use a public project key plus the dedicated secret, never a service-role key', async () => {
  const oldEnv = { ...process.env };
  const oldFetch = globalThis.fetch;
  const requests = [];
  process.env.SUPABASE_URL = 'https://project.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-key';
  process.env.EMAIL_CRON_SECRET = 'c'.repeat(64);
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    return new Response('{}', { status: 200 });
  };
  try {
    assert.equal(sendScheduleConfig.schedule, '*/5 * * * *');
    assert.equal(expireScheduleConfig.schedule, '0 * * * *');
    await sendSchedule();
    await expireSchedule();
  } finally {
    globalThis.fetch = oldFetch;
    for (const key of ['SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'EMAIL_CRON_SECRET', 'SUPABASE_SERVICE_ROLE_KEY']) delete process.env[key];
    for (const [key, value] of Object.entries(oldEnv)) process.env[key] = value;
  }
  assert.deepEqual(requests.map(({ url }) => url), [
    'https://project.supabase.co/functions/v1/send-emails',
    'https://project.supabase.co/functions/v1/expire-subscriptions',
  ]);
  for (const { init } of requests) {
    assert.equal(init.headers.apikey, 'public-key');
    assert.equal(init.headers.authorization, `Bearer ${'c'.repeat(64)}`);
    assert.equal('service_role' in init.headers, false);
  }
});

test('Edge gateway JWT verification is disabled only for handlers that enforce the dedicated secret', () => {
  assert.match(config, /\[functions\.send-emails\]\s+verify_jwt = false/);
  assert.match(config, /\[functions\.expire-subscriptions\]\s+verify_jwt = false/);
  assert.match(senderSource, /verifySchedulerRequest\(request, cronSecret\)/);
});

test('duplicate sender runs claim disjoint rows and use a stable Resend idempotency key', () => {
  assert.match(emailMigration, /for update skip locked/);
  assert.match(emailMigration, /event_key text not null unique/);
  assert.match(senderSource, /rpc\/claim_email_dispatch/);
  assert.match(senderSource, /Idempotency-Key.*aiearn-\$\{id\}/);
});

test('email retries use bounded exponential delay and stop after the existing attempt limit', () => {
  assert.deepEqual([1, 2, 3, 8].map(retryDelaySeconds), [60, 120, 240, 3600]);
  assert.equal(isPermanentEmailFailure(7), false);
  assert.equal(isPermanentEmailFailure(8), true);
});
