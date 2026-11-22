import 'server-only';
import { unstable_cache } from 'next/cache';
import { supabasePublicApiConfig } from '@/lib/public-api';
import { loadEcosystemStats, loadLatestPublicPayoutSignature } from './ecosystem-stats-source';

export const readEcosystemStats = unstable_cache(
  () => loadEcosystemStats(supabasePublicApiConfig()),
  ['public-roadmap-ecosystem-stats-v1'],
  { revalidate: 300 },
);

export const readLatestPublicPayoutSignature = unstable_cache(
  () => loadLatestPublicPayoutSignature(supabasePublicApiConfig()),
  ['public-home-latest-authorized-payout-v1'],
  { revalidate: 300 },
);
