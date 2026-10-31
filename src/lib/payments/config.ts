import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';

/** Server-only payment settings. User auth, Supabase persistence, and admin routes are enforced separately. */
export function paymentConfiguration() {
  const heliusApiKey = process.env.HELIUS_API_KEY?.trim() ?? '';
  const explicitRpcUrl = process.env.SOLANA_RPC_URL?.trim() ?? '';
  const supabaseUrl = process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  return {
    enabled: process.env.PAYMENTS_ENABLED?.trim().toLowerCase() === 'true',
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
    storageConfigured: Boolean(supabaseUrl && serviceRoleKey),
    authenticationConfigured: true,
    adminAuthorizationConfigured: true,
  };
}

export type PaymentConfigurationIssue =
  | 'PAYMENTS_ENABLED_NOT_TRUE'
  | 'SUPABASE_URL_MISSING'
  | 'SUPABASE_SERVICE_ROLE_KEY_MISSING'
  | 'SOLANA_NETWORK_NOT_MAINNET'
  | 'SOLANA_USDC_MINT_NOT_OFFICIAL'
  | 'SOLANA_USDC_RECEIVING_WALLET_MISSING'
  | 'SOLANA_USDC_RECEIVING_WALLET_INVALID'
  | 'SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT_MISSING'
  | 'SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT_MISMATCH'
  | 'SOLANA_RPC_CONFIGURATION_MISSING'
  | 'SOLANA_RPC_URL_NOT_HTTPS'
  | 'HELIUS_WEBHOOK_SECRET_MISSING';

/** Returns reason codes only; never include environment values in diagnostics. */
export function paymentConfigurationIssues(): PaymentConfigurationIssue[] {
  const config = paymentConfiguration();
  const issues: PaymentConfigurationIssue[] = [];
  if (!config.enabled) issues.push('PAYMENTS_ENABLED_NOT_TRUE');
  if (!(process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim())) issues.push('SUPABASE_URL_MISSING');
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) issues.push('SUPABASE_SERVICE_ROLE_KEY_MISSING');
  if (config.network !== 'mainnet-beta') issues.push('SOLANA_NETWORK_NOT_MAINNET');
  if (config.mint !== 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') issues.push('SOLANA_USDC_MINT_NOT_OFFICIAL');
  if (!config.receivingWallet) issues.push('SOLANA_USDC_RECEIVING_WALLET_MISSING');
  if (!config.receivingTokenAccount) issues.push('SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT_MISSING');

  let owner: PublicKey | null = null;
  let mint: PublicKey | null = null;
  if (config.receivingWallet) {
    try { owner = new PublicKey(config.receivingWallet); }
    catch { issues.push('SOLANA_USDC_RECEIVING_WALLET_INVALID'); }
  }
  if (config.mint === 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') mint = new PublicKey(config.mint);
  if (owner && mint && config.receivingTokenAccount) {
    try {
      const expectedAta = getAssociatedTokenAddressSync(mint, owner).toBase58();
      if (expectedAta !== config.receivingTokenAccount) issues.push('SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT_MISMATCH');
    } catch { issues.push('SOLANA_USDC_RECEIVING_WALLET_INVALID'); }
  }

  const rpcUrl = config.rpcUrl.trim();
  if (!rpcUrl) issues.push('SOLANA_RPC_CONFIGURATION_MISSING');
  else {
    try {
      if (new URL(rpcUrl).protocol !== 'https:') issues.push('SOLANA_RPC_URL_NOT_HTTPS');
    } catch { issues.push('SOLANA_RPC_URL_NOT_HTTPS'); }
  }
  if (!config.heliusWebhookSecret) issues.push('HELIUS_WEBHOOK_SECRET_MISSING');
  return issues;
}

export function logPaymentConfigurationFailure(route: string, issues = paymentConfigurationIssues()) {
  // Log reason codes only. Never log URLs, tokens, wallet values, headers, or request bodies.
  console.error(JSON.stringify({ event: 'payment_configuration_not_ready', route, reasonCodes: issues }));
}

export function paymentServiceReady() {
  const config = paymentConfiguration();
  return paymentConfigurationIssues().length === 0 && config.authenticationConfigured && config.adminAuthorizationConfigured;
}
