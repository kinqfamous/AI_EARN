'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KnowledgeReleasePanel } from '@/components/admin/KnowledgeReleasePanel';
import { getAccessToken } from '@/lib/supabase/auth';
import { articlePreview, sensitiveContent, TOPICS, type PublicArticle } from '@/lib/knowledge/core';

type Entry = PublicArticle & { id?: string; content: string; keywords: string; status: 'draft' | 'published' | 'archived'; updated_at?: string; source_version?: number; last_synced_at?: string; manual_override?: boolean };
const empty = (): Entry => ({ slug: '', title: '', category: 'about', summary: '', content: '', keywords: '', source: '/earn-more', version: 0, status: 'draft' });
async function api(suffix = '', init: RequestInit = {}) {
  const token = getAccessToken();
  const response = await fetch(`/api/admin/knowledge${suffix}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, cache: 'no-store' });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || result.code || 'Knowledge request failed');
  return result;
}
export function KnowledgeManagementPanel() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [entry, setEntry] = useState<Entry>(empty);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const loadVersion = useRef(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState<Array<{ id: number; changed_at: string; snapshot: Entry }>>([]);
  const load = useCallback(async () => { const version = ++loadVersion.current; const data = await api(`?page=${page}&status=${filter}&q=${encodeURIComponent(query)}`); if (version === loadVersion.current) { setEntries(data.entries); setHasMore(Boolean(data.hasMore)); } }, [page, filter, query]);
  useEffect(() => { void load().catch(error => setMessage(error.message)); }, [load]);
  const edit = (next: Entry) => { setEntry(next); setConfirm(false); setHistory([]); setMessage(''); };
  const field = <K extends keyof Entry>(key: K, value: Entry[K]) => { setEntry(previous => ({ ...previous, [key]: value })); setConfirm(false); };
  const flags = sensitiveContent([entry.title,entry.summary,entry.content,entry.keywords,entry.source].join(' '));
  async function save(status: Entry['status']) {
    setBusy(true); setMessage('');
    try {
      const { id, slug, title, category, summary, content, keywords, source, version } = entry;
      const values = { ...(id ? { id } : {}), slug, title, category, summary, content, keywords, source };
      const result = await api('', { method: 'POST', body: JSON.stringify({ entry: { ...values, status }, expectedVersion: entry.id ? version : null, confirmPublic: confirm }) });
      edit(result.entry); await load(); setMessage('Knowledge entry saved. Published changes apply on the next platform question.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Save failed'); }
    finally { setBusy(false); }
  }
  const visible = entries;
  return <section className="card"><h3>AI Knowledge</h3><p className="help">Only published titles, approved summaries and source links can reach the assistant. Drafts and full editorial content remain private. Writes require primary admin MFA. Review every fact before publication.</p>
    <div className="actions"><button className="btn" disabled={busy} onClick={() => edit(empty())}>New entry</button><button className="btn" disabled={busy} onClick={() => void load().catch(e => setMessage(e.message))}>Refresh list</button></div>
    <div className="grid2"><div className="form"><label>Search title, slug or keywords<input className="input" maxLength={80} value={search} onChange={e => setSearch(e.target.value)}/></label><button className="btn" onClick={() => { setPage(0); setQuery(search); }}>Search</button><label>Publication state<select className="input" value={filter} onChange={e => { setPage(0); setFilter(e.target.value); }}>{['all','draft','published','archived'].map(s => <option key={s}>{s}</option>)}</select></label>
      <div style={{ maxHeight: 480, overflowY: 'auto' }}>{visible.map(e => <div key={e.id} style={{ marginBottom: 12 }}><button className="btn" disabled={busy} onClick={() => edit(e)}>{e.title} · {e.status}</button><small className="help" style={{ display: 'block' }}>Version {e.version}{e.source_version ? ` · Source v${e.source_version} · Synced ${e.last_synced_at}` : ''}{e.manual_override ? ' · Manual override' : ''} · {e.updated_at ? new Date(e.updated_at).toLocaleString() : ''}</small></div>)}</div><div className="actions"><button className="btn" disabled={page === 0 || busy} onClick={() => setPage(p => p - 1)}>Previous</button><span>Page {page + 1}</span><button className="btn" disabled={!hasMore || busy} onClick={() => setPage(p => p + 1)}>Next</button></div></div>
      <fieldset className="form" disabled={busy} style={{ border: 0, minWidth: 0 }}><legend>{entry.id ? 'Edit entry' : 'Create entry'}</legend>
        <label>Slug<input className="input" maxLength={80} disabled={Boolean(entry.id)} value={entry.slug} onChange={e => field('slug', e.target.value)}/></label>
        <label>Title<input className="input" maxLength={100} value={entry.title} onChange={e => field('title',e.target.value)}/></label>
        <label>Category<select className="input" value={entry.category} onChange={e => field('category', e.target.value as Entry['category'])}>{TOPICS.map(t => <option key={t}>{t}</option>)}</select></label>
        <label>Approved public summary ({entry.summary.length}/850)<textarea className="input" rows={5} maxLength={850} value={entry.summary} onChange={e => field('summary',e.target.value)}/></label>
        <label>Full public article<textarea className="input" rows={6} maxLength={12000} value={entry.content} onChange={e => field('content',e.target.value)}/></label>
        <label>Search keywords<input className="input" maxLength={500} value={entry.keywords} onChange={e => field('keywords',e.target.value)}/></label>
        <label>Public source (app route or official link)<input className="input" maxLength={300} value={entry.source} onChange={e => field('source',e.target.value)}/></label>
        <h4>Exact article reference preview</h4><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{articlePreview(entry)}</pre><small className="help">The assistant receives at most two such references within its context budget, plus verified current settings when relevant.</small>
        {flags.length > 0 && <p role="alert">Publication blocked: {flags.join('; ')}</p>}
        <label><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)}/> I reviewed all fields and confirm they contain only approved public information.</label>
        <div className="actions"><button className="btn" onClick={() => void save('draft')}>Save draft</button><button className="btn btn-primary" disabled={!confirm || flags.length > 0} onClick={() => void save('published')}>Publish</button><button className="btn" disabled={!entry.id} onClick={() => void save('archived')}>Archive</button></div>
        <p className="help">Saving a published entry as a draft removes it from AI retrieval immediately.</p>
        {entry.id && <button className="btn" onClick={() => void api(`?history=${entry.id}`).then(data => setHistory(data.history)).catch(e => setMessage(e.message))}>View publication history</button>}
        {history.map(h => <details key={h.id}><summary>{new Date(h.changed_at).toLocaleString()} · {h.snapshot.status} · v{h.snapshot.version}</summary><pre style={{ whiteSpace: 'pre-wrap' }}>{articlePreview(h.snapshot)}</pre></details>)}
      </fieldset></div>{message && <p role="status">{message}</p>}<KnowledgeReleasePanel onChange={load}/></section>;
}
