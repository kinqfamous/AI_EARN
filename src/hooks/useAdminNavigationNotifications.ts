'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

export type AdminNotificationCategory = 'withdrawals' | 'payments' | 'socialTasks' | 'prediction' | 'communityTasks' | 'fraud' | 'feedback';
export type AdminNotificationCounts = Record<AdminNotificationCategory, number>;
const emptyCounts: AdminNotificationCounts = { withdrawals: 0, payments: 0, socialTasks: 0, prediction: 0, communityTasks: 0, fraud: 0, feedback: 0 };

function categoryForPath(path: string): AdminNotificationCategory | null {
  if (path.endsWith('/withdrawals')) return 'withdrawals';
  if (path.endsWith('/payments')) return 'payments';
  if (path.endsWith('/social-tasks')) return 'socialTasks';
  if (path.endsWith('/community-tasks')) return 'communityTasks';
  if (path.endsWith('/prediction')) return 'prediction';
  if (path.endsWith('/feedback')) return 'feedback';
  return null;
}

export function useAdminNavigationNotifications(role: 'super_admin' | 'moderator' | null, path: string) {
  const [counts, setCounts] = useState<AdminNotificationCounts>(emptyCounts);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const openedPathRef = useRef<string | null>(null);
  const roleRef = useRef(role);
  roleRef.current = role;

  const refresh = useCallback(async (category?: AdminNotificationCategory) => {
    if (!role) { setCounts(emptyCounts); return; }
    if (inFlightRef.current) {
      await inFlightRef.current.catch(() => undefined);
      if (category) await refresh(category);
      return;
    }
    const request = (async () => {
      const requestedRole = role;
      const token = getAccessToken();
      if (!token) return;
      const response = await fetch('/api/admin/navigation-notifications', {
        ...(category ? { method: 'POST', body: JSON.stringify({ category }) } : {}),
        headers: { Authorization: `Bearer ${token}`, ...(category ? { 'Content-Type': 'application/json' } : {}) },
        cache: 'no-store',
      });
      if (!response.ok) return;
      const data = await response.json() as { counts?: Partial<AdminNotificationCounts> };
      if (!data.counts || roleRef.current !== requestedRole) return;
      setCounts({
        withdrawals: Number(data.counts.withdrawals) || 0,
        payments: Number(data.counts.payments) || 0,
        socialTasks: Number(data.counts.socialTasks) || 0,
        prediction: Number(data.counts.prediction) || 0,
        communityTasks: Number(data.counts.communityTasks) || 0,
        fraud: Number(data.counts.fraud) || 0,
        feedback: Number(data.counts.feedback) || 0,
      });
    })();
    inFlightRef.current = request;
    try { await request; }
    catch { /* Keep the latest server counts while the notification service is unavailable. */ }
    finally { if (inFlightRef.current === request) inFlightRef.current = null; }
  }, [role]);

  useEffect(() => {
    if (!role) { openedPathRef.current = null; setCounts(emptyCounts); return; }
    if (!path.startsWith('/admin') && !path.startsWith('/moderator')) { openedPathRef.current = null; return; }
    if (openedPathRef.current === path) return;
    openedPathRef.current = path;
    void refresh(categoryForPath(path) ?? undefined);
  }, [role, path, refresh]);

  useEffect(() => {
    if (!role || (!path.startsWith('/admin') && !path.startsWith('/moderator'))) return;
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const timer = window.setInterval(refreshWhenVisible, 60_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [role, path, refresh]);

  return counts;
}
