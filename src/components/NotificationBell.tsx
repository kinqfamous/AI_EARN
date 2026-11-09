'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { getAccessToken } from '@/lib/supabase/auth';

type Notification = { id: string; title: string; message: string; created_at: string; read_at: string | null };

export function NotificationBell() {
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
      const response = await fetch('/api/notifications', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.code || 'Could not load notifications');
      if (version !== loadVersion.current) return;
      setItems(data.notifications || []); setError('');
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
  const unread = items.reduce((count, item) => count + (item.read_at ? 0 : 1), 0);
  const markRead = async (item: Notification) => {
    if (item.read_at) return;
    const token = getAccessToken(); if (!token) return;
    ++loadVersion.current;
    const readAt = new Date().toISOString();
    setItems((current) => current.map((notification) => notification.id === item.id ? { ...notification, read_at: readAt } : notification));
    try {
      const response = await fetch('/api/notifications', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ id: item.id }) });
      if (!response.ok) throw new Error('Could not mark notification as read.');
    } catch {
      await load();
      setError('Could not mark notification as read. Please try again.');
    }
  };
  return <div style={{ position: 'relative' }}>
    <button className="iconbtn" onClick={() => { setOpen((value) => !value); void load(); }} aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open}>
      <Bell size={17}/>{unread > 0 && <span aria-hidden="true" style={{ position: 'absolute', right: -4, top: -4, minWidth: 17, height: 17, borderRadius: 10, padding: '0 4px', background: '#dc2626', color: 'white', fontSize: 10, fontWeight: 700, display: 'grid', placeItems: 'center' }}>{unread > 9 ? '9+' : unread}</span>}
    </button>
    {open && <section role="region" aria-label="Notifications" style={{ position: 'absolute', right: 0, top: 48, width: 'min(360px, calc(100vw - 32px))', maxHeight: 430, overflowY: 'auto', zIndex: 30, background: 'white', border: '1px solid #eaeaea', borderRadius: 14, boxShadow: '0 12px 36px #0002', padding: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}><strong>Notifications</strong><button className="subtle-link" onClick={() => setOpen(false)}>Close</button></div>
      {error ? <p className="help">{error}</p> : items.length === 0 ? <p className="help">You’re all caught up.</p> : items.map((item) => <button key={item.id} onClick={() => void markRead(item)} style={{ display: 'block', width: '100%', border: 0, borderRadius: 10, background: item.read_at ? 'white' : '#fff8df', textAlign: 'left', padding: 12, marginTop: 6, cursor: 'pointer' }}><strong style={{ display: 'block', fontSize: 13 }}>{item.title}</strong><span style={{ display: 'block', whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.5, color: '#555', marginTop: 4 }}>{item.message}</span><small style={{ display: 'block', fontSize: 10, color: '#888', marginTop: 7 }}>{new Date(item.created_at).toLocaleString()}{item.read_at ? ' · Read' : ' · Unread'}</small></button>)}
    </section>}
  </div>;
}
