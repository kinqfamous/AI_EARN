'use client';

import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';

type Category = 'experience' | 'suggestion' | 'issue';
type Item = { id: string; category: Category; title: string | null; description: string; rating: number | null; affected_area: string | null; status: 'submitted' | 'under_review' | 'resolved'; created_at: string };
const titles: Record<Category, string> = { experience: 'My Experience', suggestion: 'Feature Suggestion', issue: 'Report an Issue' };
const statusLabels = { submitted: 'Submitted', under_review: 'Under Review', resolved: 'Resolved' };

export function FeedbackSettingsSection({ accessToken }: { accessToken: string | null }) {
  const [category, setCategory] = useState<Category>('experience');
  const [rating, setRating] = useState(0);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const [area, setArea] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<Item[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');

  useEffect(() => { setRating(0); setTitle(''); setDescription(''); setArea(''); setRequestKey(null); setError(''); setMessage(''); }, [category]);

  const loadHistory = async (page: number) => {
    if (!accessToken) return;
    setHistoryLoading(true); setHistoryError('');
    try {
      const response = await fetch(`/api/feedback?page=${page}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
      const data = await response.json().catch(() => ({})) as { items?: Item[]; hasMore?: boolean };
      if (!response.ok || !Array.isArray(data.items)) throw new Error('Your feedback history could not be loaded.');
      setHistory(data.items); setHistoryHasMore(data.hasMore === true); setHistoryPage(page);
    } catch (cause) { setHistoryError(cause instanceof Error ? cause.message : 'Your feedback history could not be loaded.'); }
    finally { setHistoryLoading(false); }
  };

  const submit = async () => {
    if (!accessToken || busy) return;
    setBusy(true); setError(''); setMessage('');
    const requestKeyToUse = requestKey ?? crypto.randomUUID();
    setRequestKey(requestKeyToUse);
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ requestKey: requestKeyToUse, category, title: category === 'issue' || (category === 'suggestion' && title.trim()) ? title.trim() : null,
          description, rating: category === 'experience' ? rating : null, affectedArea: category === 'issue' ? area || null : null }),
      });
      const data = await response.json().catch(() => ({})) as { message?: string; code?: string };
      if (!response.ok) throw new Error(data.message || (data.code === 'FEEDBACK_RATE_LIMITED' ? 'You have reached the feedback limit. Please try again later.' : 'Feedback could not be submitted. Please try again.'));
      setDescription(''); setTitle(''); setRating(0); setArea(''); setRequestKey(null); setMessage('Thank you. Your feedback was submitted privately.');
      if (historyOpen) await loadHistory(0);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Feedback could not be submitted. Please try again.'); }
    finally { setBusy(false); }
  };

  const ratingValid = category !== 'experience' || rating >= 1 && rating <= 5;
  const titleValid = category !== 'issue' || title.trim().length > 0 && title.trim().length <= 120;
  const descriptionLength = Array.from(description).length;
  const descriptionValid = descriptionLength > 0 && descriptionLength <= 1500 && (category !== 'experience' || descriptionLength >= 20);
  const buttonLabel = category === 'experience' ? 'Submit Review' : category === 'suggestion' ? 'Submit Suggestion' : 'Submit Issue Report';

  return <section className="card feedback-settings" aria-labelledby="feedback-settings-title">
    <h3 className="section-title" id="feedback-settings-title">Feedback &amp; Reviews</h3>
    <p className="help">Share your experience, suggest a feature, or report a problem. All feedback is private to you and authorized administrators.</p>
    <div className="feedback-category-tabs" role="group" aria-label="Feedback type">
      {(Object.keys(titles) as Category[]).map((item) => <button type="button" disabled={busy} aria-pressed={category === item} className={category === item ? 'active' : ''} key={item} onClick={() => setCategory(item)}>{titles[item]}</button>)}
    </div>
    <div className="feedback-form" aria-label={titles[category]}>
      {category === 'experience' && <fieldset className="feedback-rating" disabled={busy}><legend>Your rating</legend><div role="radiogroup" aria-label="Rating from 1 to 5 stars">{[1,2,3,4,5].map((value) => <button type="button" key={value} role="radio" aria-checked={rating === value} aria-label={`${value} ${value === 1 ? 'star' : 'stars'}`} onClick={() => { setRequestKey(null); setRating(value); }}><Star size={24} fill={rating >= value ? 'currentColor' : 'none'} aria-hidden="true"/></button>)}</div></fieldset>}
      {category !== 'experience' && <label className="field">{category === 'issue' ? 'Issue title' : 'Suggestion title (optional)'}<input className="input" disabled={busy} maxLength={120} value={title} onChange={(event) => { setRequestKey(null); setTitle(event.target.value); }} placeholder={category === 'issue' ? 'Briefly describe the problem' : 'Give your idea a short title'}/></label>}
      {category === 'experience' && !rating && <small className="help" role="status">Select a rating from 1 to 5 stars.</small>}
      {category === 'issue' && !title.trim() && <small className="help" role="status">An issue title is required.</small>}
      {category === 'issue' && <label className="field">Affected area (optional)<select className="input" disabled={busy} value={area} onChange={(event) => { setRequestKey(null); setArea(event.target.value); }}><option value="">Choose an area</option>{['Chat','Withdrawals','Subscriptions','Earn More','Account'].map((value) => <option key={value}>{value}</option>)}</select></label>}
      <label className="field">{category === 'experience' ? 'Your review' : category === 'suggestion' ? 'Describe your suggestion' : 'What happened?'}<textarea className="input feedback-textarea" disabled={busy} maxLength={3000} value={description} onChange={(event) => { if (Array.from(event.target.value).length <= 1500) { setRequestKey(null); setDescription(event.target.value); } }} rows={5} placeholder={category === 'experience' ? 'Tell us about your experience (20–1,500 characters).' : 'Please provide useful details (up to 1,500 characters).'}/></label>
      <small className="help feedback-counter">{descriptionLength}/1,500 characters{category === 'experience' ? ' · At least 20 required' : ''}</small>
      {category === 'issue' && <p className="notice feedback-privacy">Do not include passwords, private keys, recovery phrases, or other sensitive credentials.</p>}
      {error && <p role="alert" className="notice">{error}</p>}{message && <p role="status" className="notice">{message}</p>}
      {!accessToken && <p className="help" role="status">Sign in to submit feedback.</p>}
      <button type="button" className="btn btn-primary" disabled={busy || !accessToken || !ratingValid || !titleValid || !descriptionValid} onClick={() => void submit()}>{busy ? 'Submitting…' : buttonLabel}</button>
    </div>
    <div className="feedback-history">
      <div className="section-row"><h4 className="section-title">My Feedback</h4><button type="button" className="btn" onClick={() => { const open = !historyOpen; setHistoryOpen(open); if (open && history.length === 0) void loadHistory(0); }}>{historyOpen ? 'Hide history' : 'View history'}</button></div>
      {historyOpen && <div aria-busy={historyLoading}>{historyLoading ? <p className="help" role="status">Loading your feedback…</p> : historyError ? <div className="notice" role="alert">{historyError} <button type="button" className="subtle-link" onClick={() => void loadHistory(historyPage)}>Retry</button></div> : history.length === 0 ? <p className="help">You haven’t submitted feedback yet.</p> : <>
        <div className="feedback-history-list">{history.map((item) => <article className="feedback-history-item" key={item.id}><div className="feedback-history-head"><b>{titles[item.category]}</b><span className={`status ${item.status === 'resolved' ? 'success' : ''}`}>{statusLabels[item.status]}</span></div><small>{new Date(item.created_at).toLocaleString()}{item.rating ? ` · ${item.rating}/5 stars` : ''}{item.affected_area ? ` · ${item.affected_area}` : ''}</small>{item.title && <h5>{item.title}</h5>}<p>{item.description}</p></article>)}</div>
        <div className="section-row"><button type="button" className="btn" disabled={historyLoading || historyPage === 0} onClick={() => void loadHistory(historyPage - 1)}>Previous</button><span className="help">Page {historyPage + 1}</span><button type="button" className="btn" disabled={historyLoading || !historyHasMore} onClick={() => void loadHistory(historyPage + 1)}>Next</button></div>
      </>}</div>}
    </div>
  </section>;
}
