import { Connection } from '@solana/web3.js';
import { randomUUID } from 'node:crypto';
import { routeOperation, verifySupabaseAccessToken } from '@/lib/supabase/server-auth';

export type WithdrawalServerConfig = Readonly<{
  supabaseUrl: string;
  serviceKey: string;
  rpcUrl: string;
  payoutWallet: string;
  signerConfigured: boolean;
  payoutEmergencyEnabled: boolean;
  databaseConfigured: boolean;
  submissionConfigured: boolean;
  configured: boolean;
}>;

export function withdrawalServerConfig(): WithdrawalServerConfig {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL)?.trim().replace(/\/$/, '') ?? '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  const explicitRpc = process.env.SOLANA_RPC_URL?.trim() ?? '';
  const heliusKey = process.env.HELIUS_API_KEY?.trim() ?? '';
  // A no-key mainnet RPC keeps manual withdrawals usable; a dedicated provider
  // is recommended for better reliability and rate limits.
  const rpcUrl = explicitRpc || (heliusKey ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}` : 'https://api.mainnet-beta.solana.com');
  const payoutWallet = process.env.SOLANA_PAYOUT_WALLET_ADDRESS?.trim() ?? '';
  const signerConfigured = Boolean(process.env.SOLANA_PAYOUT_SIGNING_KEY?.trim());
  const mainnet = (process.env.SOLANA_NETWORK?.trim() ?? 'mainnet-beta') === 'mainnet-beta';
  const mint = (process.env.SOLANA_USDC_MINT?.trim() ?? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') === 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const databaseConfigured = Boolean(supabaseUrl && serviceKey);
  const submissionConfigured = Boolean(databaseConfigured && rpcUrl && mainnet && mint);
  return {
    supabaseUrl, serviceKey, rpcUrl, payoutWallet, signerConfigured,
    payoutEmergencyEnabled: process.env.PAYOUT_EXECUTION_ENABLED === 'true',
    databaseConfigured, submissionConfigured,
    configured: Boolean(submissionConfigured && payoutWallet),
  };
}

export function mainnetConnection(config: WithdrawalServerConfig): Connection {
  if (!config.rpcUrl || !/^https:\/\//.test(config.rpcUrl)) throw new Error('A secure Solana mainnet RPC is required');
  return new Connection(config.rpcUrl, 'finalized');
}

export async function authenticateSupabaseUser(config: WithdrawalServerConfig, authorization: string | null, correlationId: string = randomUUID(), operation = 'public_api'): Promise<string | null> {
  const bearer = authorization?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer || bearer === config.serviceKey) return null;
  const result = await verifySupabaseAccessToken(config.supabaseUrl, bearer, correlationId, operation);
  if (!result.ok || typeof result.user?.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(result.user.id)) return null;
  // Institutional identities never enter ordinary wallet, withdrawal or game routes.
  // Fail closed when the registry cannot be checked.
  const institutional = await supabaseServiceRequest<boolean>(config, 'rpc/platform_wallet_is_treasury', {
    method: 'POST', body: JSON.stringify({ p_user_id: result.user.id }),
  }).catch(() => true);
  return institutional === false ? result.user.id : null;
}

export async function supabaseServiceRequest<T>(
  config: WithdrawalServerConfig, path: string, init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    cache: 'no-store',
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(error.message || 'Withdrawal database operation failed');
  }
  return response.json() as Promise<T>;
}

export async function supabaseUserRequest<T>(
  config: WithdrawalServerConfig, bearer: string, path: string, init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Administrator action was rejected');
  return response.json() as Promise<T>;
}
