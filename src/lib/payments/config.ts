import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';

/** Server-only payment settings. User auth, Supabase persistence, and admin routes are enforced separately. */
export function paymentConfiguration() {
  const heliusApiKey = process.env.HELIUS_API_KEY?.trim() ?? '';
  const explicitRpcUrl = process.env.SOLANA_RPC_URL?.trim() ?? '';
  return {
    enabled: process.env.PAYMENTS_ENABLED === 'true',
    network: process.env.SOLANA_NETWORK?.trim() || 'mainnet-beta',
    mint: process.env.SOLANA_USDC_MINT?.trim() || 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    receivingWallet: process.env.SOLANA_USDC_RECEIVING_WALLET?.trim() || '',
    receivingTokenAccount: process.env.SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT?.trim() || '',
    heliusApiKey,
    heliusWebhookId: process.env.HELIUS_WEBHOOK_ID?.trim() || '',
    heliusWebhookSecret: process.env.HELIUS_WEBHOOK_SECRET?.trim() || '',
    rpcUrl: explicitRpcUrl || (heliusApiKey ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusApiKey)}` : ''),
    intentExpiryMinutes: Number(process.env.PAYMENT_INTENT_EXPIRY_MINUTES || 60),
    approvalMode: 'manual' as const,
    storageConfigured: Boolean((process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()) && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
    authenticationConfigured: true,
    adminAuthorizationConfigured: true,
  };
}

export function paymentServiceReady() {
  const config = paymentConfiguration();
  let receivingAccountMatchesWallet = false;
  try {
    const expectedAta = getAssociatedTokenAddressSync(new PublicKey(config.mint), new PublicKey(config.receivingWallet)).toBase58();
    receivingAccountMatchesWallet = expectedAta === config.receivingTokenAccount;
  } catch { /* Invalid wallet or mint configuration keeps payments disabled. */ }
  return config.enabled && config.storageConfigured && config.authenticationConfigured && config.adminAuthorizationConfigured &&
    config.network === 'mainnet-beta' && config.mint === 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' &&
    Boolean(config.receivingWallet && config.receivingTokenAccount && receivingAccountMatchesWallet && config.rpcUrl.startsWith('https://') && config.heliusWebhookSecret);
}
