import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentConfigurationIssues, paymentServiceReady, logPaymentConfigurationFailure } from '../src/lib/payments/config.ts';

const keys = [
  'PAYMENTS_ENABLED', 'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
  'SOLANA_NETWORK', 'SOLANA_USDC_MINT', 'SOLANA_USDC_RECEIVING_WALLET',
  'SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT', 'SOLANA_RPC_URL', 'HELIUS_API_KEY', 'HELIUS_WEBHOOK_SECRET',
];
const valid = {
  PAYMENTS_ENABLED: ' true ',
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-secret',
  SOLANA_NETWORK: 'mainnet-beta',
  SOLANA_USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  SOLANA_USDC_RECEIVING_WALLET: 'DRcfJZGgnJm2dHRVjj88DeEfrBNqzJArEC9EF2uB9eKc',
  SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT: 'DWsunJ1XLHbJTemkVRHq2MVq5TXaaVWxDBrf4JaUmW4R',
  HELIUS_API_KEY: 'test-helius-key',
  HELIUS_WEBHOOK_SECRET: 'test-webhook-secret',
};

function withEnv(values, run) {
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values);
  try { return run(); }
  finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('payment readiness accepts trimmed true and the configured official USDC ATA', () => {
  withEnv(valid, () => {
    assert.deepEqual(paymentConfigurationIssues(), []);
    assert.equal(paymentServiceReady(), true);
  });
});

test('readiness diagnostics name missing configuration without exposing values', () => {
  withEnv({ ...valid, PAYMENTS_ENABLED: 'false', SUPABASE_SERVICE_ROLE_KEY: '', SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT: '' }, () => {
    assert.deepEqual(paymentConfigurationIssues(), [
      'PAYMENTS_ENABLED_NOT_TRUE',
      'SUPABASE_SERVICE_ROLE_KEY_MISSING',
      'SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT_MISSING',
    ]);
    assert.equal(paymentServiceReady(), false);
  });
});

test('a configured but invalid explicit RPC URL does not silently fall back to the Helius key', () => {
  withEnv({ ...valid, SOLANA_RPC_URL: 'http://rpc.example.test' }, () => {
    assert.deepEqual(paymentConfigurationIssues(), ['SOLANA_RPC_URL_NOT_HTTPS']);
  });
});

test('diagnoses wrong network, mint, and missing webhook secret', () => {
  withEnv({
    ...valid,
    SOLANA_NETWORK: 'devnet',
    SOLANA_USDC_MINT: '11111111111111111111111111111111',
    HELIUS_WEBHOOK_SECRET: '',
  }, () => {
    assert.deepEqual(paymentConfigurationIssues(), [
      'SOLANA_NETWORK_NOT_MAINNET',
      'SOLANA_USDC_MINT_NOT_OFFICIAL',
      'HELIUS_WEBHOOK_SECRET_MISSING',
    ]);
  });
});

test('diagnoses an ATA that does not match the configured receiving wallet', () => {
  withEnv({ ...valid, SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT: '11111111111111111111111111111111' }, () => {
    assert.deepEqual(paymentConfigurationIssues(), ['SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT_MISMATCH']);
  });
});

test('diagnostic logs contain only route and reason codes', () => {
  withEnv(valid, () => {
    const originalError = console.error;
    let output = '';
    console.error = (message) => { output = String(message); };
    try { logPaymentConfigurationFailure('/api/payments/create-intent', ['PAYMENTS_ENABLED_NOT_TRUE']); }
    finally { console.error = originalError; }
    assert.deepEqual(JSON.parse(output), {
      event: 'payment_configuration_not_ready',
      route: '/api/payments/create-intent',
      reasonCodes: ['PAYMENTS_ENABLED_NOT_TRUE'],
    });
    assert.equal(output.includes('test-service-role-secret'), false);
    assert.equal(output.includes('test-helius-key'), false);
  });
});
