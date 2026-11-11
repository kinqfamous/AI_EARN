/** Read-only connection checks. Never return credentials or environment values. */
export function flipDeploymentChecks(environment: Record<string, string | undefined>) {
 const canonical = (value: string | undefined) => {
  try {
   const url = new URL(value?.trim() || '');
   return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/' ? url.origin : null;
  } catch { return null; }
 };
 const server = canonical(environment.SUPABASE_URL || environment.NEXT_PUBLIC_SUPABASE_URL);
 const browser = canonical(environment.NEXT_PUBLIC_SUPABASE_URL);
 const databaseConfigured = Boolean(server && environment.SUPABASE_SERVICE_ROLE_KEY?.trim());
 const browserProjectMatchesServer = Boolean(server && browser === server);
 const browserAuthConfigured = Boolean((environment.NEXT_PUBLIC_SUPABASE_ANON_KEY || environment.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)?.trim());
 return {
  participationEnabled: environment.DIAMOND_FLIP_ENABLED === 'true',
  databaseConfigured,
  browserProjectMatchesServer,
  browserAuthConfigured,
  sharedDatabaseReady: databaseConfigured && browserProjectMatchesServer && browserAuthConfigured,
 };
}
