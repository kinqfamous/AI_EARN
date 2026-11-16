'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Clock3, CheckCircle2, X as XIcon } from 'lucide-react';
import { getAccessToken } from '@/lib/supabase/auth';
import { parseXPostUrl } from '@/lib/social-tasks/x-post';
export type SocialSubmission = { id: string; task_id: string; post_url: string; x_username: string|null; status: 'pending'|'approved'|'rejected'; reward_diamonds: string; submitted_at: string; reviewed_at: string|null; rejection_reason: string|null };
export type SocialTask = { hidden?: boolean; archived?: boolean; deleted_at?: string|null; id: string; title: string; description: string; reward_diamonds: string; minimum_followers: number; is_open: boolean; submission: SocialSubmission|null };
class SocialApiError extends Error {
 constructor(message: string, readonly status: number) { super(message); }
}
export async function socialApi(path: string, init: RequestInit = {}) {
 const token = getAccessToken();
 const response = await fetch(path, { ...init, cache: 'no-store', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers } });
 const data = await response.json().catch(() => ({}));
 if (!response.ok) throw new SocialApiError(data.message || data.code || 'Request failed', response.status);
 return data;
}
export function SocialTaskPage({ taskId }: { taskId: string }) {
 const [task, setTask] = useState<SocialTask|null>(null);
 const [loading, setLoading] = useState(true);
 const [followed, setFollowed] = useState(false);
 const [posted, setPosted] = useState(false);
 const [url, setUrl] = useState('');
 const [busy, setBusy] = useState(false);
 const [message, setMessage] = useState('');
 const [error, setError] = useState('');
 const [statusUncertain, setStatusUncertain] = useState(false);
 const load = useCallback(async () => {
  const data = await socialApi('/api/social-tasks') as { tasks: SocialTask[] };
  const current = data.tasks.find(item => item.id === taskId) ?? null;
  setTask(current); setLoading(false); setStatusUncertain(false);
  return current;
 }, [taskId]);
 useEffect(() => { void load().catch(cause => { setError(cause.message); setLoading(false); }); }, [load]);
 const submit = async () => {
  if (!task || busy || statusUncertain || task.submission || !task.is_open || !followed || !posted || !parseXPostUrl(url)) return;
  setBusy(true); setError(''); setMessage('');
  try { const data = await socialApi('/api/social-tasks', { method: 'POST', body: JSON.stringify({ taskId: task.id, postUrl: url, followed, posted }) }) as { submission: SocialSubmission; message: string }; setTask({ ...task, submission: data.submission }); setMessage(data.message); }
  catch (cause) {
   try {
    const current = await load();
    if (current?.submission) setMessage(current.submission.status === 'pending' ? 'Your X task has been submitted for manual review.' : 'Your task status is up to date.');
    else if (cause instanceof SocialApiError && cause.status < 500) setError(cause.message);
    else {
     setStatusUncertain(true);
     setError('No submission is visible yet. Check your task status again before trying to submit.');
    }
   } catch {
    setStatusUncertain(true);
    setError('Could not confirm whether your submission was saved. Check your task status before trying again.');
   }
  }
  finally { setBusy(false); }
 };
 const submission = task?.submission;
 return <div className="earn-page social-page">
  <Link className="predict-back" href="/earn-more"><ArrowLeft size={16}/> Earn More</Link>
  <header className="pagehead social-heading"><span className="earn-activity-icon"><XIcon size={24}/></span><div><p className="eyebrow">SOCIAL TASK · +10 DIAMONDS</p><h2>Follow &amp; Promote AI EARN</h2><p>Follow AI EARN on X, publish a post and earn diamonds.</p></div></header>
  {message && <p className="notice" role="status">{message}</p>}{error && <p className="notice" role="alert">{error}</p>}
  {statusUncertain && <button className="btn" type="button" disabled={busy} onClick={() => { setBusy(true); void load().then(current => { setError(''); if (current?.submission) setMessage(current.submission.status === 'pending' ? 'Your X task has been submitted for manual review.' : 'Your task status is up to date.'); }).catch(() => setError('Could not check your task status. Please try again.')).finally(() => setBusy(false)); }}>Check Task Status</button>}
  {loading ? <section className="card"><p role="status">Loading task…</p></section> : !task ? <section className="card"><p>Task unavailable.</p></section> : submission ? <section className="card social-state" aria-live="polite">
   {submission.status === 'pending' ? <><Clock3 size={32}/><h3>Submission Under Manual Review</h3><p>Your X post has been submitted successfully. Please come back within 24 hours to check your reward status. If you successfully completed all the instructions, your 10 diamonds will be credited after approval.</p></> : submission.status === 'approved' ? <><CheckCircle2 size={32}/><h3>Task Completed! 10 Diamonds Awarded.</h3><p>Your reward was added directly to your available diamond balance.</p></> : <><XIcon size={32}/><h3>Task Not Approved. Your submission did not meet the task requirements.</h3>{submission.rejection_reason && <p>Reason: {submission.rejection_reason}</p>}</>}
   <dl className="social-details"><div><dt>Submitted post</dt><dd><a href={submission.post_url} target="_blank" rel="noopener noreferrer">{submission.post_url}</a></dd></div><div><dt>Submitted</dt><dd>{new Date(submission.submitted_at).toLocaleString()}</dd></div><div><dt>Status</dt><dd>{submission.status === 'pending' ? 'Pending Review' : submission.status === 'approved' ? 'Approved / Completed' : 'Rejected'}</dd></div><div><dt>Reward</dt><dd>{submission.reward_diamonds} Diamonds</dd></div></dl>
  </section> : !task.is_open ? <section className="card social-state"><h3>Task Currently Closed</h3><p>Task Currently Closed. Please check back later.</p></section> : <section className="card social-instructions">
   <p className="social-eligibility">Your X account must have at least {task.minimum_followers} followers to qualify for this reward.</p>
   <div className="social-step"><span className="social-step-number">1</span><div><h3>Follow AI EARN on X</h3><p>Follow our official X account <a href="https://x.com/AiearnChat" target="_blank" rel="noopener noreferrer">@AiearnChat</a>.</p><label className="earn-checkbox"><input type="checkbox" checked={followed} onChange={event => setFollowed(event.target.checked)}/> I have followed AI EARN on X.</label></div></div>
   <div className="social-step"><span className="social-step-number">2</span><div><h3>Publish a post about AI EARN</h3><p>Create a post about AI EARN on X and tag @AiearnChat in your post.</p><label className="earn-checkbox"><input type="checkbox" checked={posted} onChange={event => setPosted(event.target.checked)}/> I have published my post and tagged @AiearnChat.</label></div></div>
   <div className="social-step"><span className="social-step-number">3</span><div><h3>Submit X post URL</h3><label className="field" htmlFor="social-post-url">Your X Post Link</label><input id="social-post-url" className="input" type="url" inputMode="url" autoComplete="url" value={url} onChange={event => setUrl(event.target.value)} placeholder="https://x.com/username/status/123456789" aria-invalid={url.length > 0 && !parseXPostUrl(url)}/>{url && !parseXPostUrl(url) && <p className="help" role="alert">Enter a link to a specific X post.</p>}</div></div>
   <button className="btn btn-primary social-submit" type="button" disabled={busy || statusUncertain || !followed || !posted || !parseXPostUrl(url)} onClick={() => void submit()}>{busy ? 'Submitting…' : 'Submit for Review'}</button>
   <p className="help">One submission per account. An administrator manually checks the post, follow, tag, and follower count.</p>
  </section>}
 </div>;
}
