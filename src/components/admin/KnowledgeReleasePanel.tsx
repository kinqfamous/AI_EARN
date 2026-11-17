'use client';
import { useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';
type Release = { release_id: string; state: string; last_synced_at: string | null; migration_version: string; features?: unknown; roadmap?: unknown };
type State = { revision: string; releases: Release[]; selected: Release | null };
async function api(suffix = '', init: RequestInit = {}) {
  const response = await fetch(`/api/admin/knowledge/releases${suffix}`, { ...init, cache: 'no-store', headers: { Authorization: `Bearer ${getAccessToken()}`, 'Content-Type': 'application/json' } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || body.code || 'Release request failed');
  return body;
}
export function KnowledgeReleasePanel({ onChange }: { onChange: () => Promise<void> }) {
  const [state, setState] = useState<State | null>(null), [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  async function inspect(id?: string) {
    setBusy(true); setConfirm(false); setMessage('');
    try { setState(await api(id ? `?release=${encodeURIComponent(id)}` : '')); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not load releases'); }
    finally { setBusy(false); }
  }
  async function act(action: 'approve_sync' | 'rollback') {
    if (!state?.selected || !confirm) return;
    setBusy(true); setMessage('');
    try {
      await api('', { method: 'POST', body: JSON.stringify({ action, releaseId: state.selected.release_id, confirmPublic: true, expectedRevision: state.revision }) });
      setConfirm(false); setState(await api(`?release=${state.selected.release_id}`)); await onChange(); setMessage('Release action completed. Public revisions now apply to subsequent requests.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Release action failed'); }
    finally { setBusy(false); }
  }
  return <section style={{ marginTop: 24 }}><h3>Public release synchronization</h3><p className="help">Migrations stage explicit metadata privately. After the database change is applied, the primary admin reviews its public suitability and feature statuses here. Manual edits are protected. Roadmap content is shared with the public page.</p>
    <button className="btn" disabled={busy} onClick={() => void inspect()}>Review releases with MFA</button>
    {state && <div className="actions">{state.releases.map(release => <button className="btn" key={release.release_id} disabled={busy} onClick={() => void inspect(release.release_id)}>{release.release_id} · {release.state}</button>)}</div>}
    {state?.selected && <div><p>Source migration: {state.selected.migration_version} · Last synchronization: {state.selected.last_synced_at ?? 'Never'}</p><details><summary>Exact staged public metadata</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 450, overflowY: 'auto' }}>{JSON.stringify({ features: state.selected.features, roadmap: state.selected.roadmap }, null, 2)}</pre></details>
      <label><input type="checkbox" checked={confirm} disabled={busy} onChange={e => setConfirm(e.target.checked)}/> I reviewed the metadata for public suitability and verified its stated release statuses. For rollback, I approve withdrawal of this publication.</label>
      <div className="actions"><button className="btn btn-primary" disabled={busy || !confirm || state.selected.state !== 'applied' || Boolean(state.selected.last_synced_at)} onClick={() => void act('approve_sync')}>Approve and synchronize</button><button className="btn" disabled={busy || !confirm || state.selected.state === 'rolled_back'} onClick={() => void act('rollback')}>Roll back publication</button></div></div>}
    {message && <p role="status">{message}</p>}</section>;
}
