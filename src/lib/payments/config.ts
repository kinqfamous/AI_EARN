/** Payment configuration is intentionally fail-closed until auth and durable storage exist. */
export function paymentConfiguration() {
  const heliusApiKey = process.env.HELIUS_API_KEY?.trim() ?? '';
  const explicitRpcUrl = process.env.SOLANA_RPC_URL?.trim() ?? '';
  return {
    // Hard disabled until authenticated sessions and transactional persistence are implemented.
    enabled: false,
    network: process.env.SOLANA_NETWORK?.trim() || 'mainnet-beta',
    mint: process.env.SOLANA_USDC_MINT?.trim() || 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    receivingWallet: process.env.SOLANA_USDC_RECEIVING_WALLET?.trim() || '',
    receivingTokenAccount: process.env.SOLANA_USDC_RECEIVING_TOKEN_ACCOUNT?.trim() || '',
    heliusApiKey,
    heliusWebhookId: process.env.HELIUS_WEBHOOK_ID?.trim() || '',
    heliusWebhookSecret: process.env.HELIUS_WEBHOOK_SECRET?.trim() || '',
    rpcUrl: explicitRpcUrl || (heliusApiKey ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusApiKey)}` : ''),
    intentExpiryMinutes: 60,
    approvalMode: 'manual' as const,
    storageConfigured: false,
    authenticationConfigured: false,
    adminAuthorizationConfigured: false,
  };
}

export function paymentServiceReady() {
  const config = paymentConfiguration();
  return config.enabled && config.storageConfigured && config.authenticationConfigured && config.adminAuthorizationConfigured && Boolean(config.receivingTokenAccount && config.rpcUrl);
}
