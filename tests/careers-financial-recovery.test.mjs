import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import scheduled, { config } from '../netlify/functions/careers-reservations-scheduled.mjs';

test('Career recovery schedule uses a bounded five minute server-side RPC', async () => {
  assert.equal(config.schedule, '*/5 * * * *');
  const previous = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, fetch: globalThis.fetch, log: console.log };
  let request;
  process.env.SUPABASE_URL = 'https://project.supabase.co/';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only-secret';
  console.log = () => {};
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return Response.json({ checked: 4, released: 2, settled: 1, skipped: 1, errors: 0 });
  };
  try {
    const response = await scheduled();
    assert.equal(response.status, 200);
    assert.equal(request.url, 'https://project.supabase.co/rest/v1/rpc/careers_reconcile_expired');
    assert.equal(request.init.method, 'POST');
    assert.equal(request.init.headers.apikey, 'server-only-secret');
    assert.deepEqual(JSON.parse(request.init.body), { p_batch: 100 });
    const body = await response.json();
    assert.deepEqual(body, { checked: 4, released: 2, settled: 1, skipped: 1, errors: 0 });
    assert.doesNotMatch(JSON.stringify(body), /CV text|profile data|server-only-secret/);
  } finally {
    globalThis.fetch = previous.fetch;
    console.log = previous.log;
    if (previous.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previous.url;
    if (previous.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.key;
  }
});

test('scheduler fails safely on RPC, invalid counts or reconciliation errors', async () => {
  const previous = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY, fetch: globalThis.fetch, log: console.log };
  process.env.SUPABASE_URL = 'https://project.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'secret';
  console.log = () => {};
  try {
    globalThis.fetch = async () => new Response('{}', { status: 503 });
    await assert.rejects(scheduled(), /CAREERS_RECOVERY_FAILED_503/);
    globalThis.fetch = async () => Response.json({ checked: 1, released: 1, settled: 1, skipped: 0, errors: 0 });
    await assert.rejects(scheduled(), /CAREERS_RECOVERY_INVALID_RESULT/);
    globalThis.fetch = async () => Response.json({ checked: 1, released: 0, settled: 0, skipped: 0, errors: 1 });
    await assert.rejects(scheduled(), /CAREERS_RECOVERY_REQUIRES_ATTENTION/);
  } finally {
    globalThis.fetch = previous.fetch;
    console.log = previous.log;
    if (previous.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previous.url;
    if (previous.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.key;
  }
});

test('financial ledger is append only, identity free and settlement is guarded by durable output', async () => {
  const migration = await readFile(new URL('../supabase/migrations/202611260007_careers_financial_reconciliation.sql', import.meta.url), 'utf8');
  assert.match(migration, /careers_private\.financial_burns\s*\(\s*reference uuid primary key/);
  assert.match(migration, /before update or delete on careers_private\.financial_burns/);
  assert.match(migration, /select count\(\*\) into saved_results from careers_private\.cvs where user_id=p_user and id=p_id/);
  assert.match(migration, /select count\(\*\) into saved_results from careers_private\.discoveries where user_id=p_user and operation_id=p_id/);
  assert.match(migration, /pg_try_advisory_xact_lock/);
  assert.match(migration, /limit p_batch/);
  assert.match(migration, /account_closure_private\.diamond_burns/);
  assert.match(migration, /careers_private\.financial_burns/);
  assert.match(migration, /'accountDeletionDiamondsBurned'/);
  assert.match(migration, /'careersDiamondsBurned'/);
  assert.doesNotMatch(migration.slice(migration.indexOf('create table careers_private.financial_burns'), migration.indexOf('alter table careers_private.financial_burns')), /user_id|operation_id|email|profile/i);
});
