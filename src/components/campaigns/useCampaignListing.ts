"use client";
import { useCallback, useEffect, useState } from 'react';
import { getAccessToken, initializeAuthSession, subscribeAuthState } from '@/lib/supabase/auth';
import { campaignApi, type Snapshot } from './client';
import { createListingCache, revalidateAfter } from './listing-cache';

const cache = createListingCache<Snapshot>();
export function useCampaignListing(community: boolean, page: number) {
  const [token, setToken] = useState(getAccessToken);
  const [attempt, setAttempt] = useState(0);
  const path = `/api/campaigns?kind=${community ? 'community' : 'official'}&page=${page}`;
  const key = `${token ?? ''}:${path}`;
  const [result, setResult] = useState<{ key: string; data?: Snapshot; loading: boolean; error: string }>({ key, data: cache.read(key)?.data, loading: true, error: '' });
  useEffect(() => subscribeAuthState(() => setToken(getAccessToken())), []);
  useEffect(() => {
    let active = true;
    const load = async () => {
      const session = await initializeAuthSession();
      if (!active) return;
      const restoredToken = getAccessToken() ?? session?.access_token ?? null;
      if (restoredToken !== token) {
        setToken(restoredToken);
        return;
      }
      if (!token) {
        setResult({ key, loading: false, error: 'Sign in to load tasks and quests.' });
        return;
      }
      setResult({ key, data: cache.read(key)?.data, loading: true, error: '' });
      try {
        const data = await cache.load(key, async () => {
          // Bind the response to the session used by this cache key, even if
          // auth rotates between the effect and the queued fetcher.
          const snapshot = await campaignApi(path, undefined, token);
          if (!Array.isArray(snapshot?.campaigns) || typeof snapshot.serverTime !== 'string') throw new Error('The campaign list response was invalid.');
          return snapshot as Snapshot;
        });
        if (active) setResult({ key, data, loading: false, error: '' });
      } catch {
        if (active) setResult({ key, data: cache.read(key)?.data, loading: false, error: 'Tasks could not be refreshed. Please retry.' });
      }
    };
    const visible = () => {
      if (document.visibilityState === 'visible' && Date.now() - (cache.read(key)?.updatedAt ?? 0) >= revalidateAfter) void load();
    };
    // Hidden mounts wait until visible. No polling or automatic error retry.
    if (document.visibilityState === 'visible') void load();
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; document.removeEventListener('visibilitychange', visible); };
  }, [key, path, token, attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { ...(result.key === key ? result : { data: cache.read(key)?.data, loading: true, error: '' }), retry };
}
