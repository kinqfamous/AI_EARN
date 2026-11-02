import { authenticateSupabaseUser } from '@/lib/withdrawals/server';
import { requestCorrelationId, routeOperation } from '@/lib/supabase/server-auth';

export function supabasePublicApiConfig() {
  const supabaseUrl = (process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '').replace(/\/$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  return { supabaseUrl, serviceKey, configured: Boolean(supabaseUrl && serviceKey) };
}
export async function databaseRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const config = supabasePublicApiConfig();
  if (!config.configured) throw new Error('DATABASE_NOT_CONFIGURED');
  const response = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: config.serviceKey, Authorization: `Bearer ${config.serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), cache: 'no-store',
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null) as { message?: unknown } | null;
    const alreadySubscribed = details?.message === 'That plan is already active';
    const error = new Error(alreadySubscribed ? 'PLAN_ALREADY_SUBSCRIBED' : 'DATABASE_UNAVAILABLE') as Error & { status: number };
    error.status = alreadySubscribed ? 409 : response.status;
    throw error;
  }
  return response.json() as Promise<T>;
}
export async function requireUser(request: Request) {
  const publicConfig = supabasePublicApiConfig();
  const config = { ...publicConfig, rpcUrl: '', payoutWallet: '', signerConfigured: false, payoutEmergencyEnabled: false, databaseConfigured: publicConfig.configured, submissionConfigured: false, configured: publicConfig.configured };
  if (!config.configured) return null;
  return authenticateSupabaseUser(config, request.headers.get('authorization'), requestCorrelationId(request), routeOperation(request));
}
