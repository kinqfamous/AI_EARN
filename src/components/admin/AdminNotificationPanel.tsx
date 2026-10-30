'use client';

import { useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

export function AdminNotificationPanel() {
  const [userId, setUserId] = useState(''); const [title, setTitle] = useState(''); const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false); const [status, setStatus] = useState('');
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('userId'); if (id) setUserId(id); }, []);
  const send = async () => {
    const token = getAccessToken(); if (!token) { setStatus('Sign in as Super Admin first.'); return; }
    setBusy(true); setStatus('');
    try {
      const response = await fetch('/api/admin/notifications', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ userId: userId.trim(), title: title.trim(), message: message.trim() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.code || 'Notification could not be sent');
      setStatus('Notification delivered to the user’s in-app inbox.'); setTitle(''); setMessage('');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Notification could not be sent.'); }
    finally { setBusy(false); }
  };
  return <section className="card form-card" style={{ maxWidth: 760 }}>
    <h3 className="section-title">Send an in-app notification</h3>
    <p className="help" style={{ lineHeight: 1.7 }}>Send a private message to one registered user. It appears in their notification bell. This does not send email or push notifications. Super Admin access and a completed MFA challenge are required.</p>
    <label className="field">Recipient user ID<input className="input" value={userId} onChange={(event) => setUserId(event.target.value)} placeholder="Open Users and choose Notify user to fill this in"/></label>
    <label className="field">Title<input className="input" maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Notification title"/></label>
    <label className="field">Message<textarea className="input" rows={5} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Write the message for this user"/></label>
    <button className="btn btn-primary" disabled={busy || !userId.trim() || !title.trim() || !message.trim()} onClick={() => void send()}>{busy ? 'Sending…' : 'Send notification'}</button>
    {status && <p className="help" role="status">{status}</p>}
  </section>;
}
