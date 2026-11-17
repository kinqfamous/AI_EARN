import { bundledRoadmap, validRoadmap, type RoadmapDocument } from './published.ts';
type Config = { url: string; key: string };
export type RoadmapResult = { document: RoadmapDocument | null; source: 'database' | 'bundled' | 'unavailable' };
export function createRoadmapReader() {
  let cached: { identity: string; revision: string; document: RoadmapDocument | null } | null = null;
  return async (config: Config, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<RoadmapResult> => {
    if (!config.url || !config.key) return { document: bundledRoadmap, source: 'bundled' };
    try {
      const identity = `${config.url}|${config.key}`;
      const known = cached?.identity === identity ? cached : null;
      const response = await fetcher(`${config.url.replace(/\/$/,'')}/rest/v1/rpc/public_ai_roadmap`, {
        method: 'POST', headers: { apikey: config.key, ...(config.key.startsWith('sb_publishable_') ? {} : { Authorization: `Bearer ${config.key}` }), 'Content-Type':'application/json' },
        body: JSON.stringify({ p_revision: known?.revision ?? null }), cache:'no-store', signal,
      });
      if (!response.ok) {
        // Compatibility only for the not-yet-installed RPC; outages must not silently
        // replace a database-managed publication with the original bundled copy.
        const error = await response.json().catch(() => null);
        if (response.status === 404 && error?.code === 'PGRST202') return { document: bundledRoadmap, source:'bundled' };
        throw new Error('ROADMAP_UNAVAILABLE');
      }
      const raw = await response.text();
      if (raw.length > 85000) throw new Error('ROADMAP_TOO_LARGE');
      const data = JSON.parse(raw);
      if (typeof data.revision !== 'string') throw new Error('INVALID_REVISION');
      if (data.unchanged === true) {
        if (!known) throw new Error('MISSING_CACHE');
        return { document: known.document, source: known.document ? 'database' : 'unavailable' };
      }
      if (data.document !== null && !validRoadmap(data.document)) throw new Error('INVALID_ROADMAP');
      cached = { identity, revision: data.revision, document: data.document };
      return { document: data.document, source: data.document ? 'database' : 'unavailable' };
    } catch { return { document: null, source: 'unavailable' }; }
  };
}
