import { unavailableEcosystemStats, validateEcosystemStats, validatePublicPayoutSignature, type EcosystemStats } from './ecosystem-stats.ts';

type Config = { supabaseUrl: string; serviceKey: string; configured: boolean };
export async function loadEcosystemStats(config: Config, fetcher: typeof fetch = fetch): Promise<EcosystemStats> {
  if (!config.configured) return unavailableEcosystemStats();
  try {
    const response = await fetcher(`${config.supabaseUrl}/rest/v1/rpc/get_public_roadmap_ecosystem_stats`, {
      method: 'POST', headers: { apikey: config.serviceKey, Authorization: `Bearer ${config.serviceKey}`, 'Content-Type': 'application/json' },
      body: '{}', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return unavailableEcosystemStats();
    return validateEcosystemStats(await response.json());
  } catch { return unavailableEcosystemStats(); }
}

export async function loadLatestPublicPayoutSignature(config: Config, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!config.configured) return null;
  try {
    const response = await fetcher(`${config.supabaseUrl}/rest/v1/rpc/get_public_payout_feed`, {
      method: 'POST', headers: { apikey: config.serviceKey, Authorization: `Bearer ${config.serviceKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_limit: 1 }), cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || rows.length === 0 || !rows[0] || typeof rows[0] !== 'object') return null;
    const latest = rows[0] as Record<string, unknown>;
    if (typeof latest.completedAt !== 'string' || !Number.isFinite(Date.parse(latest.completedAt))) return null;
    return validatePublicPayoutSignature(latest.signature);
  } catch { return null; }
}
