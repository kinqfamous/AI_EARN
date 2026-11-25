/**
 * Reporting RPCs are disabled on all non-production Netlify contexts because
 * this project currently shares one Supabase database across staging and prod.
 * Local Supabase is allowed only when no Netlify context is set.
 */
export function isOperationsReportingEnabled(
  env: NodeJS.ProcessEnv = process.env,
  buildContext = process.env.AI_EARN_OPERATIONS_BUILD_CONTEXT,
): boolean {
  const runtimeContext = env.CONTEXT?.trim();
  if (runtimeContext && runtimeContext !== 'production') return false;
  const context = buildContext || runtimeContext;
  if (context) return context === 'production' && env.AI_EARN_OPERATIONS_REPORTING_ENABLED === 'true';

  const databaseUrl = env.SUPABASE_URL?.trim() || env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '';
  try {
    const hostname = new URL(databaseUrl).hostname.toLowerCase();
    return ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(hostname);
  } catch {
    return false;
  }
}
