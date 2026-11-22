import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEcosystemStats, unavailableEcosystemStats, validatePublicPayoutSignature } from '../src/lib/roadmap/ecosystem-stats.ts';
import { loadEcosystemStats, loadLatestPublicPayoutSignature } from '../src/lib/roadmap/ecosystem-stats-source.ts';

test('validates aggregate-only integer counts and never forwards unexpected fields', () => {
  const result = validateEcosystemStats({ registeredUsers: '12345678901234567', totalPaidUsdcBaseUnits: '1200456789', payoutCount: '45', dataTimestamp: '2026-11-19T10:00:00Z', email: 'private@example.com' });
  assert.deepEqual(result, { status: 'verified', registeredUsers: '12345678901234567', totalPaidUsdcBaseUnits: '1200456789', payoutCount: '45', dataTimestamp: '2026-11-19T10:00:00Z' });
  assert.equal(validateEcosystemStats({ registeredUsers: 2, totalPaidUsdcBaseUnits: '1', dataTimestamp: '2026-11-19' }).status, 'unavailable');
  assert.equal(validateEcosystemStats({ registeredUsers: '-1', totalPaidUsdcBaseUnits: '1', payoutCount: '2', dataTimestamp: '2026-11-19' }).status, 'unavailable');
});

test('latest explorer signature comes only from consent-filtered feed and only signature is returned', async () => {
  const config = { configured: true, supabaseUrl: 'https://db.invalid', serviceKey: 'secret' };
  let request;
  const signature = '5'.repeat(64);
  const result = await loadLatestPublicPayoutSignature(config, async (url, init) => {
    request = { url, init };
    return Response.json([{ signature, completedAt: '2026-11-19T12:00:00Z', username: 'masked', amountUsdc: '1.25', walletAddress: 'private' }]);
  });
  assert.equal(result, signature);
  assert.match(request.url, /rpc\/get_public_payout_feed$/);
  assert.deepEqual(JSON.parse(request.init.body), { p_limit: 1 });
  assert.equal(validatePublicPayoutSignature('not-a-solana-signature'), null);
  assert.equal(await loadLatestPublicPayoutSignature(config, async () => Response.json([])), null);
  assert.equal(await loadLatestPublicPayoutSignature(config, async () => Response.json([{ signature }])), null);
  assert.equal(await loadLatestPublicPayoutSignature({ ...config, configured: false }), null);
});

test('missing configuration or database failure returns no fabricated aggregates', async () => {
  assert.deepEqual(await loadEcosystemStats({ configured: false, supabaseUrl: '', serviceKey: '' }), unavailableEcosystemStats());
  const failed = await loadEcosystemStats({ configured: true, supabaseUrl: 'https://db.invalid', serviceKey: 'secret' }, async () => new Response('{}', { status: 503 }));
  assert.deepEqual(failed, unavailableEcosystemStats());
});

test('server aggregate RPC is service-role-only and deduplicates finalized verified mainnet payouts', async () => {
  const sql = (await import('node:fs')).readFileSync(new URL('../supabase/migrations/202611190003_homepage_transparency_stats.sql', import.meta.url), 'utf8');
  assert.match(sql, /grant execute on function public\.get_public_roadmap_ecosystem_stats\(\) to service_role/i);
  assert.match(sql, /revoke all on function public\.get_public_roadmap_ecosystem_stats\(\) from public, anon, authenticated/i);
  assert.match(sql, /distinct on \(w\.verified_payout_signature\)/i);
  assert.match(sql, /w\.status = 'completed'[\s\S]*w\.completed_at is not null[\s\S]*w\.network_snapshot = 'mainnet-beta'[\s\S]*w\.usdc_mint_snapshot = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'/i);
  assert.match(sql, /e\.transaction_signature = w\.verified_payout_signature[\s\S]*e\.network = 'mainnet-beta'[\s\S]*e\.finalized_at is not null/i);
  assert.match(sql, /from auth\.users/);
  assert.match(sql, /'payoutCount', \(select count\(\*\)::text from verified_payouts\)/i);
  assert.match(sql, /sum\(net_usdc_base_units\)/i);
});

test('server cache bounds Supabase reads and the client exposes no credentials', async () => {
  const fs = await import('node:fs');
  const server = fs.readFileSync(new URL('../src/lib/roadmap/ecosystem-stats-server.ts', import.meta.url), 'utf8');
  const route = fs.readFileSync(new URL('../src/app/api/public/roadmap/ecosystem-stats/route.ts', import.meta.url), 'utf8');
  const client = fs.readFileSync(new URL('../src/components/roadmap/SupplyDashboard.tsx', import.meta.url), 'utf8');
  assert.match(server, /unstable_cache/);
  assert.match(server, /revalidate: 300/);
  assert.match(route, /public, max-age=60, s-maxage=300/);
  const serverSource = fs.readFileSync(new URL('../src/lib/roadmap/ecosystem-stats-source.ts', import.meta.url), 'utf8');
  assert.match(serverSource, /p_limit: 1/);
  assert.match(serverSource, /get_public_payout_feed/);
  assert.match(serverSource, /AbortSignal\.timeout\(10_000\)/);
  assert.doesNotMatch(client, /SUPABASE_SERVICE_ROLE_KEY|serviceKey|Bearer /);
});
