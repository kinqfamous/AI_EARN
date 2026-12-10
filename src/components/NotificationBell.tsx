'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { getAccessToken } from '@/lib/supabase/auth';
import { readJson } from '@/lib/client/read-request';
import { publishAnnouncementFeed, subscribeAnnouncementFeed } from '@/lib/client/announcement-feed';
import { NotificationMessage } from '@/components/NotificationMessage';

export type Notification = { id: string; title: string; message: string; created_at: string; read_at: string | null; action_url?: string | null; category?: string };
const predictionRoundPath = /^\/earn-more\/predict-number\?roundId=[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function NotificationBell() {
  const router = useRouter();
  const [items, setItems] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const loadVersion = useRef(0);
  const loading = useRef(false);
  const load = useCallback(async () => {
    if (loading.current || document.visibilityState !== 'visible') return;
    const token = getAccessToken(); if (!token) return;
    const version = ++loadVersion.current;
    loading.current = true;
    try {
      const data = await readJson<{ notifications?: Notification[]; announcements?: Notification[] }>('/api/notifications', token);
      if (version !== loadVersion.current || token !== getAccessToken()) return;
      const notifications = data.notifications || [];
      setItems(notifications); publishAnnouncementFeed(data.announcements || []); setError('');
    } catch { if (version === loadVersion.current) setError('Notifications are temporarily unavailable.'); }
    finally { loading.current = false; }
  }, []);
  useEffect(() => {
    void load();
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = window.setInterval(refreshWhenVisible, 30000);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refreshWhenVisible); document.removeEventListener('visibilitychange', refreshWhenVisible); };
  }, [load]);
  useEffect(() => subscribeAnnouncementFeed((announcements) => {
    const readState = new Map(announcements.map((item) => [item.id, item.read_at]));
    setItems((current) => current.map((item) => readState.has(item.id) ? { ...item, read_at: readState.get(item.id) ?? item.read_at } : item));
  }), []);
  const unread = items.reduce((count, item) => count + (item.read_at ? 0 : 1), 0);
  const markRead = async (item: Notification): Promise<boolean> => {
    if (item.read_at) return true;
    const token = getAccessToken(); if (!token) return false;
    ++loadVersion.current;
    const readAt = new Date().toISOString();
    setItems((current) => current.map((notification) => notification.id === item.id ? { ...notification, read_at: readAt } : notification));
    try {
      const response = await fetch('/api/notifications', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ id: item.id }) });
      if (!response.ok) throw new Error('Could not mark notification as read.');
      return true;
    } catch {
      await load();
      setError('Could not mark notification as read. Please try again.');
      return false;
    }
  };
  const openNotification = async (item: Notification) => {
    const marked = await markRead(item);
    if (!marked || !item.action_url || !predictionRoundPath.test(item.action_url)) return;
    setOpen(false);
    router.push(item.action_url);
  };
  return <div style={{ position: 'relative' }}>
    <button className="iconbtn" onClick={() => { setOpen((value) => !value); void load(); }} aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open}>
      <Bell size={17}/>{unread > 0 && <span aria-hidden="true" style={{ position: 'absolute', right: -4, top: -4, minWidth: 17, height: 17, borderRadius: 10, padding: '0 4px', background: '#dc2626', color: 'white', fontSize: 10, fontWeight: 700, display: 'grid', placeItems: 'center' }}>{unread > 9 ? '9+' : unread}</span>}
    </button>
    {open && <section className="notification-panel" role="region" aria-label="Notifications">
      <div className="notification-panel-header"><strong>Notifications</strong><button className="notification-close" onClick={() => setOpen(false)}>Close</button></div>
      <div className="notification-items">{error ? <p className="help">{error}</p> : items.length === 0 ? <p className="help">You’re all caught up.</p> : items.map((item) => <article key={item.id} className={`notification-item ${item.read_at ? 'is-read' : 'is-unread'}`}><button type="button" className="notification-item-open" onClick={() => void openNotification(item)}><strong className="notification-title">{item.title}</strong></button><NotificationMessage className="notification-message" message={item.message}/><button type="button" className="notification-item-open notification-meta-open" onClick={() => void openNotification(item)}><small className={`notification-meta ${item.read_at ? 'is-read' : 'is-unread'}`}>{new Date(item.created_at).toLocaleString()}{item.read_at ? ' · Read' : ' · Unread'}{item.action_url ? ' · View result' : ''}</small></button></article>)}</div>
    </section>}
  </div>;
}
