import { unavailableSupply, validateSupply, type SupplyResponse } from './supply';

type SupplyConfig = { supabaseUrl: string; serviceKey: string; configured: boolean };
export type SupplyDiagnostic = {
  code: 'CONFIGURATION_MISSING' | 'REPORTING_RPC_MISSING' | 'REPORTING_PERMISSION_DENIED' |
    'UPSTREAM_TIMEOUT' | 'UPSTREAM_UNAVAILABLE' | 'INVALID_REPORTING_RESPONSE' | 'RECONCILIATION_FAILED';
  httpStatus?: number;
};

// This module is used only by the server route. Its result contains no credentials.
// Diagnostics are explicitly constructed; never forward backend messages or URLs.
export async function loadSupply(
  config: SupplyConfig,
  fetcher: typeof fetch = fetch,
  diagnose: (event: SupplyDiagnostic) => void = event => console.warn('[roadmap-supply]', event),
): Promise<SupplyResponse> {
  if (!config.configured) {
    diagnose({ code: 'CONFIGURATION_MISSING' });
    return unavailableSupply();
  }
  try {
    const response = await fetcher(`${config.supabaseUrl}/rest/v1/rpc/get_public_roadmap_supply`, {
      method: 'POST', headers: { apikey: config.serviceKey, Authorization: `Bearer ${config.serviceKey}`, 'Content-Type': 'application/json' },
      body: '{}', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null) as { code?: unknown } | null;
      const code = error?.code === 'PGRST202' ? 'REPORTING_RPC_MISSING'
        : [401, 403].includes(response.status) || error?.code === '42501' ? 'REPORTING_PERMISSION_DENIED'
        : 'UPSTREAM_UNAVAILABLE';
      diagnose({ code, httpStatus: response.status });
      return unavailableSupply();
    }
    const raw: unknown = await response.json();
    const result = validateSupply(raw);
    if (result.status !== 'verified') {
      diagnose({ code: raw && typeof raw === 'object' && 'status' in raw && raw.status === 'unreconciled'
        ? 'RECONCILIATION_FAILED' : 'INVALID_REPORTING_RESPONSE' });
    }
    return result;
  } catch (error) {
    diagnose({ code: error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)
      ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE' });
    return unavailableSupply();
  }
}
