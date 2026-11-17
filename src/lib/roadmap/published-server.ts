import 'server-only';
import { createRoadmapReader } from './published-source';
const read = createRoadmapReader();
export function readPublishedRoadmap(signal = AbortSignal.timeout(2000)) {
  return read({ url: (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim(),
    key: (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '').trim() }, signal);
}
