'use client';

import { useEffect, useRef, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';
import { NotificationMessage } from '@/components/NotificationMessage';

type RecipientType = 'specific' | 'all';

export function AdminNotificationPanel() {
  const [recipientType, setRecipientType] = useState<RecipientType>('specific');
  const [userId, setUserId] = useState(''); const [title, setTitle] = useState(''); const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false); const [status, setStatus] = useState(''); const [error, setError] = useState('');
  const [recipientCount, setRecipientCount] = useState<number | null>(null); const [previewBusy, setPreviewBusy] = useState(false);
  const [confirmBroadcast, setConfirmBroadcast] = useState(false); const [idempotencyKey, setIdempotencyKey] = useState('');
  const dialogRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('userId'); if (id) setUserId(id); }, []);
  useEffect(() => {
    if (!confirmBroadcast) return;
    const previousOverflow = document.body.style.overflow;
    if (!dialogRef.current?.contains(document.activeElement)) returnFocusRef.current = document.activeElement as HTMLElement;
    document.body.style.overflow = 'hidden';
    cancelRef.current?.focus();
    return () => { document.body.style.overflow = previousOverflow; };
  }, [confirmBroadcast]);
  useEffect(() => {
    if (confirmBroadcast || busy || !returnFocusRef.current) return;
    if (returnFocusRef.current.isConnected && !returnFocusRef.current.matches(':disabled')) returnFocusRef.current.focus();
    else panelRef.current?.focus();
    returnFocusRef.current = null;
  }, [confirmBroadcast, busy]);
  useEffect(() => {
    if (!confirmBroadcast) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) { event.preventDefault(); setConfirmBroadcast(false); }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('[tabindex="0"], button:not(:disabled)') ?? []);
      if (!focusable.length) { event.preventDefault(); dialogRef.current?.focus(); return; }
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current || !dialogRef.current?.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current || !dialogRef.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmBroadcast, busy]);

  const loadRecipientCount = async () => {
    const token = getAccessToken(); if (!token) { setError('Sign in as Super Admin and complete MFA first.'); return; }
    setPreviewBusy(true); setError('');
    try {
      const response = await fetch('/api/admin/notifications', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) {
        const messages: Record<string, string> = {
          BROADCAST_MIGRATION_REQUIRED: 'Broadcast notifications are not set up in this database yet. Apply migration 202611020001_broadcast_notifications.sql, then refresh the count.',
          BROADCAST_PREVIEW_FAILED: 'Could not load the recipient count. Refresh and try again. If it continues, contact support with the reference ID.',
          SUPER_ADMIN_REQUIRED: 'Only a Super Admin can send a broadcast.',
          MFA_REQUIRED: 'Complete MFA verification, then refresh the recipient count.',
        };
        throw new Error(`${messages[data.code] || 'Could not count registered users.'}${data.requestId ? ` (Reference: ${data.requestId})` : ''}`);
      }
      const count = Number(data.recipientCount);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('The recipient count response was invalid. Refresh and try again.');
      setRecipientCount(count);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not count registered users'); setRecipientCount(null); }
    finally { setPreviewBusy(false); }
  };

  const submit = async (broadcast: boolean) => {
    const token = getAccessToken(); if (!token) { setError('Sign in as Super Admin and complete MFA first.'); return; }
    setBusy(true); setStatus(''); setError('');
    try {
      const response = await fetch('/api/admin/notifications', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ recipientType: broadcast ? 'all' : 'specific', ...(broadcast ? { idempotencyKey, expectedRecipientCount: recipientCount } : { userId: userId.trim() }), title: title.trim(), message: message.trim() }),
      });
      const data = await response.json(); if (!response.ok) throw new Error(data.code || 'Notification could not be sent');
      if (broadcast) {
        setStatus(`Broadcast delivered to ${Number(data.recipientCount).toLocaleString()} registered users.`);
        setConfirmBroadcast(false); setIdempotencyKey(''); setRecipientCount(Number(data.recipientCount));
      } else setStatus('Notification delivered to the user’s in-app inbox.');
      setTitle(''); setMessage('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Notification could not be sent'); }
    finally { setBusy(false); }
  };

  const requestSend = () => {
    if (recipientType === 'all') {
      if (recipientCount === null) { void loadRecipientCount(); return; }
      setIdempotencyKey((current) => current || crypto.randomUUID()); setConfirmBroadcast(true);
    } else void submit(false);
  };

  return <section ref={panelRef} className="card form-card" style={{ maxWidth: 760 }} tabIndex={-1}>
    <h3 className="section-title">Send an in-app notification</h3>
    <p className="help" style={{ lineHeight: 1.7 }}>Send a private message or a broadcast to users registered at send time. Notifications appear in the in-app bell; no email or push message is sent. Super Admin access and completed MFA are required.</p>
    <label className="field">Recipients<select className="input" value={recipientType} disabled={busy} onChange={(event) => { const next = event.target.value as RecipientType; setRecipientType(next); setError(''); setStatus(''); if (next === 'all') { setRecipientCount(null); void loadRecipientCount(); } }}><option value="specific">Specific user</option><option value="all">All registered users</option></select></label>
    {recipientType === 'specific' ? <label className="field">Recipient user ID<input className="input" value={userId} onChange={(event) => setUserId(event.target.value)} placeholder="Open Users and choose Notify user to fill this in"/></label> : <div className="notice" role="status">{previewBusy ? 'Counting registered users…' : recipientCount === null ? 'Recipient count unavailable. Refresh the count before sending.' : `${recipientCount.toLocaleString()} registered users will receive this broadcast.`} <button className="subtle-link" type="button" disabled={previewBusy || busy} onClick={() => void loadRecipientCount()}>Refresh count</button></div>}
    <label className="field">Title<input className="input" maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Notification title"/></label>
    <label className="field">Message<textarea className="input" rows={5} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Write the notification message"/></label>
    <button className="btn btn-primary" disabled={busy || previewBusy || !title.trim() || !message.trim() || (recipientType === 'specific' ? !userId.trim() : recipientCount === null || recipientCount === 0)} onClick={requestSend}>{busy ? 'Sending…' : recipientType === 'all' ? 'Review broadcast' : 'Send notification'}</button>
    {error && <p className="error" role="alert">{error}</p>}{status && <p className="help" role="status">{status}</p>}
    {confirmBroadcast && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setConfirmBroadcast(false); }}><section ref={dialogRef} className="dialog broadcast-dialog" role="dialog" aria-modal="true" aria-labelledby="broadcast-confirm-title" aria-describedby="broadcast-confirm-description" tabIndex={-1}><header className="broadcast-dialog-header"><h3 id="broadcast-confirm-title">Confirm broadcast</h3><p id="broadcast-confirm-description">This will send the following notification to <strong>{recipientCount?.toLocaleString()} registered users</strong>. Users who register later will not receive it.</p></header><div className="broadcast-dialog-preview notice" tabIndex={0} aria-label="Notification preview"><strong>{title.trim()}</strong><NotificationMessage className="broadcast-notification-message" message={message.trim()}/></div><footer className="actions broadcast-dialog-footer"><button ref={cancelRef} className="btn" type="button" disabled={busy} onClick={() => setConfirmBroadcast(false)}>Cancel</button><button className="btn btn-primary" type="button" disabled={busy} onClick={() => void submit(true)}>{busy ? 'Sending…' : `Send to ${recipientCount?.toLocaleString()} users`}</button></footer></section></div>}
  </section>;
}
