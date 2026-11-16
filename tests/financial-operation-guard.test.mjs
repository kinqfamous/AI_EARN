import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { Keypair, PublicKey } from '@solana/web3.js';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalResolve = Module._resolveFilename;
const originalLoad = Module._load;
const originalTsLoader = require.extensions['.ts'];
Module._resolveFilename = function (specifier, ...args) {
  return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
  return originalLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (module, filename) => {
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(compiled.outputText, filename);
};

const mint = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const receivingWallet = Keypair.generate().publicKey;
Object.assign(process.env, {
  SUPABASE_URL: 'http://local-supabase.test',
  SUPABASE_SERVICE_ROLE_KEY: 'local-test-service-key',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local-test-anon-key',
  SOLANA_NETWORK: 'mainnet-beta',
  SOLANA_USDC_MINT: mint.toBase58(),
  SOLANA_USDC_RECEIVING_WALLET: receivingWallet.toBase58(),
  SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT: getAssociatedTokenAddressSync(mint, receivingWallet).toBase58(),
  SOLANA_RPC_URL: 'https://example.invalid/rpc',
  SOLANA_PAYOUT_WALLET_ADDRESS: receivingWallet.toBase58(),
  HELIUS_WEBHOOK_SECRET: 'local-test-secret',
  PAYMENTS_ENABLED: 'true',
  PAYOUT_EXECUTION_ENABLED: 'false',
});

const createIntent = require('../src/app/api/payments/create-intent/route.ts').POST;
const claimPayment = require('../src/app/api/payments/[paymentIntentId]/claim/route.ts').POST;
const requestWithdrawal = require('../src/app/api/withdrawals/route.ts').POST;
const userId = '11111111-1111-4111-8111-111111111111';
const intentId = '22222222-2222-4222-8222-222222222222';
const actions = [
  ['/api/payments/create-intent', createIntent, { planId: 'starter', idempotencyKey: '33333333-3333-4333-8333-333333333333' }],
  [`/api/payments/${intentId}/claim`, claimPayment, { signature: '5'.repeat(88) }],
  ['/api/withdrawals', requestWithdrawal, { amount: '100', destinationWallet: receivingWallet.toBase58(), idempotencyKey: '44444444-4444-4444-8444-444444444444' }],
];

test('financial POST handlers deny suspended, blocked, and maintenance accounts before side effects', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
  });
  let state = 'active';
  const unexpectedCalls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/rest/v1/rpc/platform_wallet_is_treasury') return Response.json(false);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: userId, email: 'user@example.test', email_confirmed_at: '2026-10-30T00:00:00Z' });
    if (url.pathname === '/rest/v1/terms_acceptances') return Response.json([{ user_id: userId }]);
    if (url.pathname === '/rest/v1/rpc/admin_user_is_restricted') return Response.json(state === 'suspended' || state === 'blocked');
    if (url.pathname === '/rest/v1/admin_platform_settings') return Response.json([{ setting_value: { enabled: state === 'maintenance' } }]);
    if (url.pathname === '/rest/v1/admin_staff_roles') return Response.json([]);
    unexpectedCalls.push(url.pathname);
    throw new Error(`Unexpected database or RPC call: ${url.pathname}`);
  };
  for (const currentState of ['suspended', 'blocked', 'maintenance']) {
    state = currentState;
    for (const [pathname, handler, body] of actions) {
      const request = new Request(`http://localhost${pathname}`, {
        method: 'POST', headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const response = await handler(request, { params: Promise.resolve({ paymentIntentId: intentId }) });
      const result = await response.json();
      assert.equal(response.status, currentState === 'maintenance' ? 503 : 403, `${currentState}: ${pathname}`);
      assert.equal(result.code, currentState === 'maintenance' ? 'MAINTENANCE' : 'ACCOUNT_RESTRICTED', `${currentState}: ${pathname}`);
      assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
    }
  }
  assert.deepEqual(unexpectedCalls, []);
  state = 'active';
  for (const [pathname, handler] of actions) {
    const request = new Request(`http://localhost${pathname}`, {
      method: 'POST', headers: { Authorization: 'Bearer local-test-user-token', 'Content-Type': 'application/json' }, body: '{}',
    });
    const response = await handler(request, { params: Promise.resolve({ paymentIntentId: intentId }) });
    assert.equal(response.status, 400, `Active account must reach normal input validation: ${pathname}`);
  }
  assert.deepEqual(unexpectedCalls, []);
});
