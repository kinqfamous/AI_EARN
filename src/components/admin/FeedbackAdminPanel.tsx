'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type FeedbackRow = { id: string; user_id: string; email: string | null; username: string | null; category: string; title: string | null; description: string; rating: number | null; affected_area: string | null; status: string; created_at: string; notes: Array<{ note: string; actorUserId: string; createdAt: string }> };
const labels: Record<string, string> = { experience: 'My Experience', suggestion: 'Feature Suggestion', issue: 'Issue Report' };

async function request(path: string, init: RequestInit = {}) {
  const token = getAccessToken();
  const response = await fetch(path, { ...init, headers: { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.code === 'string' ? data.code : 'FEEDBACK_REQUEST_FAILED');
  return data;
}

export function FeedbackAdminPanel() {
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('submitted');
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<FeedbackRow[]>([]);
  const [total, setTotal] = useState(0);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const query = new URLSearchParams({ page: String(page) });
      if (category) query.set('category', category);
      if (status) query.set('status', status);
      const data = await request(`/api/admin/feedback?${query}`) as { items: FeedbackRow[]; total: number };
      setItems(data.items); setTotal(Number(data.total) || 0);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Feedback could not be loaded.'); }
    finally { setLoading(false); }
  }, [category, status, page]);
  useEffect(() => { void load(); }, [load]);

  const update = async (item: FeedbackRow, nextStatus: 'submitted' | 'under_review' | 'resolved') => {
    setBusyId(item.id); setError(''); setMessage('');
    try {
      await request('/api/admin/feedback', { method: 'POST', body: JSON.stringify({ feedbackId: item.id, status: nextStatus, note: notes[item.id]?.trim() || null }) });
      setNotes((current) => ({ ...current, [item.id]: '' })); setMessage('Feedback status and internal note saved to the audit trail.'); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Feedback could not be updated.'); }
    finally { setBusyId(''); }
  };

  return <section className="feedback-admin" aria-busy={loading}>
    <div className="feedback-admin-filters"><label className="field">Category<select className="input" value={category} onChange={(event) => { setPage(0); setCategory(event.target.value); }}><option value="">All categories</option><option value="experience">My Experience</option><option value="suggestion">Feature Suggestion</option><option value="issue">Report an Issue</option></select></label><label className="field">Status<select className="input" value={status} onChange={(event) => { setPage(0); setStatus(event.target.value); }}><option value="">All statuses</option><option value="submitted">Submitted</option><option value="under_review">Under Review</option><option value="resolved">Resolved</option></select></label><button className="btn" type="button" onClick={() => void load()} disabled={loading}>Refresh</button></div>
    <p className="help">{total.toLocaleString()} feedback submissions · account details are shown to super admins only.</p>
    {error && <div className="notice" role="alert">{error}</div>}{message && <div className="notice" role="status">{message}</div>}
    {loading ? <p className="help" role="status">Loading feedback…</p> : items.length === 0 ? <section className="card"><p className="help">No feedback matches these filters.</p></section> : <div className="feedback-admin-list">{items.map((item) => <article className="card feedback-admin-item" key={item.id}>
      <div className="feedback-history-head"><div><span className="eyebrow">{labels[item.category] || item.category}</span>{item.title && <h3 className="section-title">{item.title}</h3>}</div><span className={`status ${item.status === 'resolved' ? 'success' : ''}`}>{item.status === 'under_review' ? 'Under Review' : item.status === 'resolved' ? 'Resolved' : 'Submitted'}</span></div>
      <p className="feedback-admin-user"><b>{item.username ? `@${item.username}` : 'No username'}</b> · {item.email || 'Email unavailable'} · <code>{item.user_id}</code></p>
      <p className="help">{new Date(item.created_at).toLocaleString()}{item.rating ? ` · ${item.rating}/5 stars` : ''}{item.affected_area ? ` · ${item.affected_area}` : ''}</p>
      <p className="feedback-admin-description">{item.description}</p>
      {item.notes.length > 0 && <details className="feedback-admin-notes"><summary>Internal notes ({item.notes.length})</summary>{item.notes.map((note, index) => <p key={`${note.createdAt}-${index}`}>{note.note}<small>{new Date(note.createdAt).toLocaleString()} · {note.actorUserId}</small></p>)}</details>}
      <label className="field">Add internal note (optional)<textarea className="input feedback-textarea" maxLength={2000} rows={3} value={notes[item.id] || ''} onChange={(event) => setNotes((current) => ({ ...current, [item.id]: event.target.value }))}/></label>
      <div className="admin-actions">{item.status !== 'under_review' && <button className="btn" type="button" disabled={Boolean(busyId)} onClick={() => void update(item, 'under_review')}>{busyId === item.id ? 'Saving…' : 'Mark Under Review'}</button>}{item.status !== 'resolved' && <button className="btn btn-primary" type="button" disabled={Boolean(busyId)} onClick={() => void update(item, 'resolved')}>{busyId === item.id ? 'Saving…' : 'Mark Resolved'}</button>}<button className="btn" type="button" disabled={Boolean(busyId) || !(notes[item.id] || '').trim()} onClick={() => void update(item, item.status as 'submitted' | 'under_review' | 'resolved')}>{busyId === item.id ? 'Saving…' : 'Save internal note'}</button></div>
    </article>)}</div>}
    <div className="section-row"><button type="button" className="btn" disabled={loading || page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>Previous</button><span className="help">Page {page + 1}</span><button type="button" className="btn" disabled={loading || (page + 1) * 20 >= total} onClick={() => setPage((value) => value + 1)}>Next</button></div>
  </section>;
}
