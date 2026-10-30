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
let databaseAttempts = 0;
Module._resolveFilename = function (specifier, ...args) {
  return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.ts' : specifier, ...args);
};
Module._load = function (specifier, ...args) {
  if (specifier === 'server-only') return {};
  if (specifier === '@/lib/public-api') return { databaseRpc: async () => { databaseAttempts++; if (databaseAttempts === 1) throw new Error('temporary database failure'); return 'recorded'; } };
  if (specifier === '@/lib/payments/server') return { verifyFinalizedUsdcSignature: async () => ({ ok: true, amountBaseUnits: 3_000_000n, slot: 12, blockTime: 1_800_000_000 }) };
  return originalLoad.call(this, specifier, ...args);
};
require.extensions['.ts'] = (module, filename) => {
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(compiled.outputText, filename);
};

const mint = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const wallet = Keypair.generate().publicKey;
Object.assign(process.env, {
  SUPABASE_URL: 'http://local-supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'local-test-service-key',
  SOLANA_NETWORK: 'mainnet-beta', SOLANA_USDC_MINT: mint.toBase58(),
  SOLANA_USDC_RECEIVING_WALLET: wallet.toBase58(),
  SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT: getAssociatedTokenAddressSync(mint, wallet).toBase58(),
  SOLANA_RPC_URL: 'https://example.invalid/rpc', HELIUS_WEBHOOK_SECRET: 'local-test-secret', PAYMENTS_ENABLED: 'true',
});
const handler = require('../src/app/api/webhooks/helius/route.ts').POST;

test('webhook returns retryable 503 on temporary persistence failure and accepts a later retry', async (t) => {
  t.after(() => {
    Module._resolveFilename = originalResolve;
    Module._load = originalLoad;
    require.extensions['.ts'] = originalTsLoader;
  });
  databaseAttempts = 0;
  const makeRequest = () => new Request('http://localhost/api/webhooks/helius', {
    method: 'POST', headers: { Authorization: 'local-test-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify([{ signature: '5'.repeat(88) }]),
  });
  const first = await handler(makeRequest());
  assert.equal(first.status, 503);
  assert.equal((await first.json()).code, 'WEBHOOK_PROCESSING_RETRY');
  const retry = await handler(makeRequest());
  assert.equal(retry.status, 200);
  assert.equal(databaseAttempts, 2);
});
