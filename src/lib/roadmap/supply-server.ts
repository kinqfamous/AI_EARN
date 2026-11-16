import 'server-only';
import { unstable_cache } from 'next/cache';
import { supabasePublicApiConfig } from '@/lib/public-api';
import { loadSupply } from './supply-source';

// Cache-region shared snapshots, including failures, limit anonymous aggregation.
// Versioned separately from the previous route so its generic failure cache expires.
export const readSupply = unstable_cache(
  () => loadSupply(supabasePublicApiConfig()),
  ['public-roadmap-supply-v3'],
  { revalidate: 300 },
);
