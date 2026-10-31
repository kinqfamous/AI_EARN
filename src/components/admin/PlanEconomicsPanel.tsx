'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type Plan = { id: string; name: string; price_usdc: number; daily_chat_limit: number; diamonds_per_chat: number; monthly_diamond_cap: number };
async function api(init?: RequestInit) {
  const token = getAccessToken(); const response = await fetch('/api/admin/plans', { ...init, headers: { ...(init?.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store' });
  const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(String(data.code || 'PLAN_SETTINGS_UNAVAILABLE')); return data;
}
export function PlanEconomicsPanel() {
  const [plans, setPlans] = useState<Plan[]>([]); const [versions, setVersions] = useState<Array<Record<string, unknown>>>([]);
  const [drafts, setDrafts] = useState<Record<string, Plan>>({}); const [reason, setReason] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState('');
  const load = useCallback(async () => { const data = await api(); setPlans(data.plans || []); setVersions(data.versions || []); }, []);
  useEffect(() => { void load().catch((e) => setError(e.message)); }, [load]);
  const draft = (plan: Plan) => drafts[plan.id] || plan;
  const update = (plan: Plan, key: keyof Plan, value: number) => setDrafts((current) => ({ ...current, [plan.id]: { ...draft(plan), [key]: value } }));
  const save = async (plan: Plan) => {
    const value = draft(plan); const dailyCap = value.daily_chat_limit * value.diamonds_per_chat * 30;
    if (reason.trim().length < 8) { setError('Enter an audit reason of at least 8 characters.'); return; }
    setBusy(plan.id); setError('');
    try { await api({ method: 'POST', body: JSON.stringify({ planId: plan.id, priceUsdc: value.price_usdc, dailyChatLimit: value.daily_chat_limit, diamondsPerChat: value.diamonds_per_chat, monthlyCap: dailyCap, reason }) }); setReason(''); setDrafts((current) => { const next = { ...current }; delete next[plan.id]; return next; }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'PLAN_SETTINGS_SAVE_FAILED'); } finally { setBusy(''); }
  };
  return <div className="subscription-list"><p className="help">Publishing new plan economics creates an immutable version. Existing subscriptions keep their stored terms and caps.</p><label className="field">Change reason for audit<input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Required for each change (at least 8 characters)"/></label>
    <div className="tablewrap"><table className="table"><thead><tr><th>Plan</th><th>Price · USD</th><th>Rewarded chats/day</th><th>Diamonds/chat</th><th>30-day cap</th><th>Change</th></tr></thead><tbody>{plans.map((plan) => { const value = draft(plan); return <tr key={plan.id}><td>{plan.name}</td><td><input className="input" type="number" min={plan.id === 'free' ? 0 : 1} step="1" value={value.price_usdc} onChange={(e) => update(plan, 'price_usdc', Number(e.target.value))}/></td><td><input className="input" type="number" min="1" step="1" value={value.daily_chat_limit} onChange={(e) => update(plan, 'daily_chat_limit', Number(e.target.value))}/></td><td><input className="input" type="number" min="1" step="1" value={value.diamonds_per_chat} onChange={(e) => update(plan, 'diamonds_per_chat', Number(e.target.value))}/></td><td>{(value.daily_chat_limit * value.diamonds_per_chat * 30).toLocaleString()}</td><td><button className="btn" disabled={busy === plan.id || reason.trim().length < 8} onClick={() => void save(plan)}>{busy === plan.id ? 'Publishing…' : 'Publish version'}</button></td></tr>; })}</tbody></table></div>
    {error && <p role="status">{error}</p>}<details><summary>Recent version audit ({versions.length})</summary>{versions.map((version) => <div className="subscription-row" key={String(version.id)}><span>{String(version.plan_id)} · {String(version.change_reason)} · {String(version.effective_at)}</span><b>{String(version.daily_chat_limit)} × {String(version.diamonds_per_chat)} × 30 = {String(version.monthly_diamond_cap)}</b></div>)}</details>
  </div>;
}
