'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type NotificationSummary = { hasUnreadEarnMore: boolean; activities: Array<{ activityId: string; unreadCount: number }> };
const notificationChangedEvent = 'earn-more-notifications-changed';

export function announceEarnMoreNotificationChange() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(notificationChangedEvent));
}

export function useEarnMoreNotifications(enabled = true) {
  const [summary, setSummary] = useState<NotificationSummary>({ hasUnreadEarnMore: false, activities: [] });
  const requestVersion = useRef(0);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (inFlight.current || document.visibilityState !== 'visible') return;
    const token = getAccessToken();
    if (!token) {
      ++requestVersion.current;
      setSummary({ hasUnreadEarnMore: false, activities: [] });
      return;
    }
    const version = ++requestVersion.current;
    inFlight.current = true;
    try {
      const response = await fetch('/api/earn-more/notifications', {
        headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
      });
      if (response.status === 401) {
        if (version === requestVersion.current) setSummary({ hasUnreadEarnMore: false, activities: [] });
        return;
      }
      if (!response.ok) return;
      const result = await response.json() as NotificationSummary;
      if (version === requestVersion.current) setSummary(result);
    } catch { /* Keep the last known count and retry on focus or the next poll. */ }
    finally { inFlight.current = false; }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const onFocus = () => void refresh();
    const onVisibility = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener(notificationChangedEvent, onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 30_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(notificationChangedEvent, onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [enabled, refresh]);

  return summary;
}
