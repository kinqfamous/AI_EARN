'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';
import { combinedRewardImpact, policyDateToUtc, rewardPlanIds, selectRewardPolicies, validRewardPolicyDrafts, type RewardPolicyDraft, type RewardPolicyVersion } from '@/lib/plans/reward-policy';

type Plan = { id: string; name: string; price_usdc: number; daily_chat_limit: number; diamonds_per_chat: number; monthly_diamond_cap: number };
type PolicyRow = RewardPolicyVersion & { change_reason: string; schedule_id: string | null };
type Schedule = { id: string; effective_at: string; lifecycle: string; change_reason: string };
type State = { plans: Plan[]; versions: Array<Record<string, unknown>>; policies: PolicyRow[]; rewardPolicies: PolicyRow[]; schedules: Schedule[]; activationAt: string; serverTime: string; sentinel: string };
const draft = (row: PolicyRow): RewardPolicyDraft => ({ planId: row.plan_id, dailyChatSlots: row.daily_chat_slots, dailyDiamondBudget: row.daily_diamond_budget, thirtyDayDiamondCap: row.thirty_day_diamond_cap });
const ids = (rows: PolicyRow[]) => Object.fromEntries(rows.map((row) => [row.plan_id, String(row.id)]));
function baseline(state: State) {
  const active = selectRewardPolicies(state.policies, Date.parse(state.serverTime), state.sentinel).current;
  return rewardPlanIds.flatMap((id) => {
    const row = active.get(id) ?? state.rewardPolicies.find((row) => row.plan_id === id && Date.parse(row.effective_at) === Date.parse(state.sentinel));
    return row ? [row] : [];
  });
}
async function api(init?: RequestInit): Promise<State & { effectiveAt: string }> {
  const token = getAccessToken();
  const response = await fetch('/api/admin/plans', { ...init, headers: { ...(init?.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(data.message || data.code || 'Plan settings are unavailable.'));
  return data;
}

export function PlanEconomicsPanel() {
  const [state, setState] = useState<State | null>(null);
  const [baseRows, setBaseRows] = useState<PolicyRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, RewardPolicyDraft>>({});
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [initialDate, setInitialDate] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | null>(null);
  const load = useCallback(async (reset = false) => {
    const next = await api();
    const rows = baseline(next);
    setState(next);
    setBaseRows((previous) => reset || !previous.length ? rows : previous);
    setDrafts((previous) => reset || !Object.keys(previous).length ? Object.fromEntries(rows.map((row) => [row.plan_id, draft(row)])) : previous);
    if (reset) { setConfirmed(false); requestId.current = null; }
  }, []);
  useEffect(() => {
    void load().catch((cause) => setError(cause.message));
    const refresh = () => { if (document.visibilityState === 'visible') void load().catch((cause) => setError(cause.message)); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [load]);
  useEffect(() => {
    if (!state) return;
    const now = Date.parse(state.serverTime);
    const next = selectRewardPolicies(state.policies, now, state.sentinel).upcomingAt;
    if (!next) return;
    const timer = window.setTimeout(() => void load().catch((cause) => setError(cause.message)), Math.min(2147483647, Math.max(100, Date.parse(next) - now + 100)));
    return () => window.clearTimeout(timer);
  }, [load, state]);
  const invalidate = () => { setConfirmed(false); requestId.current = null; };
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(''); setStatus('');
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'The change could not be saved.'); }
    finally { setBusy(false); }
  };
  if (!state) return <p className="notice" role="status">{error || 'Loading plan economics…'}</p>;
  const now = Date.parse(state.serverTime);
  const currentRows = baseline(state);
  const stale = JSON.stringify(ids(currentRows)) !== JSON.stringify(ids(baseRows));
  const active = Date.parse(state.activationAt) <= now;
  const initialScheduled = Date.parse(state.activationAt) !== Date.parse(state.sentinel);
  const scheduled = selectRewardPolicies(state.policies, now, state.sentinel).scheduled;
  const policies = rewardPlanIds.flatMap((id) => drafts[id] ? [drafts[id]] : []);
  const valid = validRewardPolicyDrafts(policies);
  const effectiveAt = policyDateToUtc(date, now);
  const minimum = new Date(now); minimum.setUTCHours(0, 0, 0, 0); minimum.setUTCDate(minimum.getUTCDate() + 2);
  const oldFree = baseRows.find((row) => row.plan_id === 'free');
  const free = drafts.free;
  const beforeFree = oldFree ? draft(oldFree) : null;
  const reduction = (before: number, after: number) => before ? `${(Math.abs(before - after) / before * 100).toFixed(1)}% ${after <= before ? 'reduction' : 'increase'}` : '—';
  const publish = () => void run(async () => {
    if (!confirmed || !valid || !effectiveAt || stale || !active || scheduled.size) throw new Error('Refresh and review the policy, date, and confirmation.');
    requestId.current ??= crypto.randomUUID();
    const result = await api({ method: 'POST', body: JSON.stringify({ policies, effectiveDate: date, expectedVersions: ids(baseRows), reason, requestId: requestId.current, confirmed: true }) });
    setStatus(`Policy published for ${result.effectiveAt}. It has not activated yet.`);
    await load(true); setReason(''); setDate('');
  });
  return <div className="subscription-list">
    <p className="help">Reward policies are immutable. Each user receives Free once plus their active paid buckets. Publishing schedules a future change; it does not activate rewards immediately.</p>
    {error && <p className="notice" role="alert">{error}</p>}{status && <p className="notice" role="status">{status}</p>}
    <button className="subtle-link" disabled={busy} onClick={() => void run(async () => { await load(true); setStatus('Current policy reloaded. Draft changes were reset.'); })}>Reload current policy / reset draft</button>
    {stale && <p className="notice" role="alert">The active policy changed while this form was open. Reload and review before publishing.</p>}
    <p className="notice">Versioned rewards: {active ? 'Active' : initialScheduled ? `Initial activation scheduled for ${state.activationAt}` : 'Not activated'}. {active ? 'The active policy continues until the selected UTC midnight.' : 'Free changes can be scheduled after the separate initial versioned rollout becomes active.'}</p>
    <label className="field">Audit reason<input className="input" value={reason} onChange={(event) => { setReason(event.target.value); invalidate(); }} placeholder="At least 8 characters"/></label>
    {!initialScheduled && <section className="card"><h3>Initial versioned rollout</h3><p className="help">This separate action schedules the existing initial policy, not a Free reduction. Review the initial six-tier economics before proceeding.</p><label className="field">Initial activation date (UTC)<input className="input" type="date" min={minimum.toISOString().slice(0, 10)} value={initialDate} onChange={(event) => setInitialDate(event.target.value)}/></label><button className="btn" disabled={busy || reason.trim().length < 8 || !policyDateToUtc(initialDate, now)} onClick={() => {
      const timestamp = policyDateToUtc(initialDate, now);
      if (!timestamp || !window.confirm(`Schedule the existing initial versioned reward policy for ${timestamp}? This enables Free inheritance across paid plans at that time.`)) return;
      void run(async () => { await api({ method: 'POST', body: JSON.stringify({ activationAt: initialDate, reason, confirmed: true }) }); await load(true); setStatus(`Initial rollout scheduled for ${timestamp}.`); });
    }}>Schedule initial rollout</button></section>}
    <div className="tablewrap economics-desktop-table"><table className="table"><thead><tr><th>Plan</th><th>Price · USDC</th><th>Reward slots/day</th><th>Diamonds/day</th><th>30-day cap</th><th>Price change</th></tr></thead><tbody>{state.plans.map((plan) => {
      const row = drafts[plan.id];
      return <tr key={plan.id}><td>{plan.name}</td><td><input aria-label={`${plan.name} price`} className="input" type="number" min={plan.id === 'free' ? 0 : 1} step="1" readOnly={plan.id === 'free'} value={plan.id === 'free' ? 0 : prices[plan.id] ?? plan.price_usdc} onChange={(event) => setPrices((current) => ({ ...current, [plan.id]: Number(event.target.value) }))}/></td>{(['dailyChatSlots', 'dailyDiamondBudget', 'thirtyDayDiamondCap'] as const).map((key) => <td key={key}><input aria-label={`${plan.name} ${key}`} className="input" type="number" min="1" step="1" readOnly={plan.id !== 'free'} value={row?.[key] ?? ''} onChange={(event) => { setDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], [key]: Number(event.target.value) } })); invalidate(); }}/></td>)}<td>{plan.id === 'free' ? 'Always $0' : <button className="btn" disabled={busy || reason.trim().length < 8 || (prices[plan.id] ?? plan.price_usdc) === plan.price_usdc} onClick={() => void run(async () => {
        await api({ method: 'POST', body: JSON.stringify({ planId: plan.id, priceUsdc: prices[plan.id] ?? plan.price_usdc, dailyChatLimit: plan.daily_chat_limit, diamondsPerChat: plan.diamonds_per_chat, monthlyCap: plan.monthly_diamond_cap, reason }) }); await load(); setStatus('Price published. Reward buckets were not changed.');
      })}>Publish price</button>}</td></tr>;
    })}</tbody></table></div>
    <div className="economics-mobile-cards" aria-label="Plan economics">
      {state.plans.map((plan) => {
        const row = drafts[plan.id];
        const fields = [
          { key: 'dailyChatSlots' as const, label: 'Reward slots per day', value: row?.dailyChatSlots ?? '', readOnly: plan.id !== 'free' },
          { key: 'dailyDiamondBudget' as const, label: 'Diamonds per day', value: row?.dailyDiamondBudget ?? '', readOnly: plan.id !== 'free' },
          { key: 'thirtyDayDiamondCap' as const, label: '30-day cap', value: row?.thirtyDayDiamondCap ?? '', readOnly: plan.id !== 'free' },
        ];
        return <article className="card economics-plan-card" key={plan.id}>
          <div className="economics-plan-heading"><h4>{plan.name}</h4><span>{plan.id === 'free' ? 'Free plan' : 'Paid plan'}</span></div>
          <label className="field">Price · USDC<input aria-label={`${plan.name} price`} className="input" type="number" min={plan.id === 'free' ? 0 : 1} step="1" readOnly={plan.id === 'free'} value={plan.id === 'free' ? 0 : prices[plan.id] ?? plan.price_usdc} onChange={(event) => setPrices((current) => ({ ...current, [plan.id]: Number(event.target.value) }))}/></label>
          <div className="economics-plan-fields">{fields.map(({ key, label, value, readOnly }) => <label className="field" key={key}>{label}<input aria-label={`${plan.name} ${key}`} className={`input ${readOnly ? 'economics-readonly' : 'economics-editable'}`} type="number" min="1" step="1" readOnly={readOnly} value={value} onChange={(event) => { setDrafts((current) => ({ ...current, [plan.id]: { ...current[plan.id], [key]: Number(event.target.value) } })); invalidate(); }}/><small>{readOnly ? 'Read only' : 'Editable draft'}</small></label>)}</div>
          {plan.id === 'free' ? <p className="economics-price-note">Price is fixed at $0 USDC.</p> : <button className="btn economics-publish-price" disabled={busy || reason.trim().length < 8 || (prices[plan.id] ?? plan.price_usdc) === plan.price_usdc} onClick={() => void run(async () => {
            await api({ method: 'POST', body: JSON.stringify({ planId: plan.id, priceUsdc: prices[plan.id] ?? plan.price_usdc, dailyChatLimit: plan.daily_chat_limit, diamondsPerChat: plan.diamonds_per_chat, monthlyCap: plan.monthly_diamond_cap, reason }) }); await load(); setStatus('Price published. Reward buckets were not changed.');
          })}>Publish price</button>}
        </article>;
      })}
    </div>
    <p className="help">{active ? 'Current active' : 'Initial baseline'} Free: {currentRows.find((row) => row.plan_id === 'free')?.daily_chat_slots} slots/day · {currentRows.find((row) => row.plan_id === 'free')?.daily_diamond_budget} diamonds/day · {currentRows.find((row) => row.plan_id === 'free')?.thirty_day_diamond_cap} rolling 30-day cap.</p>
    <p className="help">Reward values must be positive integers. Daily diamonds must cover every reward slot; the 30-day cap must equal 30 × the daily diamond budget. Paid reward fields remain unchanged in this Free adjustment.</p>
    <label className="field">Free policy activation date (UTC)<input className="input" type="date" min={minimum.toISOString().slice(0, 10)} value={date} onChange={(event) => { setDate(event.target.value); invalidate(); }}/></label>
    <p className="help">Choose a date at least two UTC midnights ahead. {effectiveAt ? `Effective: ${effectiveAt} · your local time: ${new Date(effectiveAt).toLocaleString()}.` : 'No activation date selected. Dates are interpreted as 00:00 UTC.'}</p>
    {beforeFree && free && <section className="card"><h3>Review Free reward change</h3><p>Free slots: {beforeFree.dailyChatSlots} → {free.dailyChatSlots} ({reduction(beforeFree.dailyChatSlots, free.dailyChatSlots)}). Daily diamonds: {beforeFree.dailyDiamondBudget} → {free.dailyDiamondBudget} ({reduction(beforeFree.dailyDiamondBudget, free.dailyDiamondBudget)}). Rolling cap: {beforeFree.thirtyDayDiamondCap} → {free.thirtyDayDiamondCap} ({reduction(beforeFree.thirtyDayDiamondCap, free.thirtyDayDiamondCap)}).</p><p className="help">Existing balances remain untouched. Users already at or above the new rolling cap wait until earlier earnings leave the 30-day window. Purchased paid reward buckets are unchanged.</p><div className="tablewrap"><table className="table"><thead><tr><th>Membership</th><th>Combined chats/day</th><th>Combined diamonds/day</th><th>Nominal 30-day capacity</th></tr></thead><tbody>{[...rewardPlanIds.map((id) => ({ label: id, paid: id === 'free' ? [] : [drafts[id]].filter(Boolean) })), { label: 'Starter + Basic + Pro', paid: ['starter', 'basic', 'pro'].flatMap((id) => drafts[id] ? [drafts[id]] : []) }].map(({ label, paid }) => {
      const before = combinedRewardImpact(paid, beforeFree), after = combinedRewardImpact(paid, free);
      return <tr key={label}><td>{label}</td><td>{before.chats} → {after.chats}</td><td>{before.diamonds} → {after.diamonds}</td><td>{before.thirtyDayCap} → {after.thirtyDayCap}</td></tr>;
    })}</tbody></table></div></section>}
    {!valid && <p className="notice" role="alert">Enter a coherent Free reward policy before publication.</p>}
    <label className="checkrow"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)}/> I reviewed the before/after values, unchanged paid buckets, rolling cap transition, and activation at {effectiveAt ?? 'a selected future UTC midnight'}.</label>
    <button className="btn btn-primary" disabled={busy || !active || Boolean(scheduled.size) || stale || !valid || !effectiveAt || !confirmed || reason.trim().length < 8} onClick={publish}>Publish scheduled Free policy</button>
    {scheduled.size > 0 && <p className="notice">A policy is already scheduled for {Array.from(scheduled.values())[0].effective_at}. Cancel a cancellable schedule before choosing another date.</p>}
    <details open><summary>Scheduled policy history</summary>{state.schedules.map((schedule) => <div className="subscription-row" key={schedule.id}><span>{schedule.lifecycle} · {schedule.effective_at} · {schedule.change_reason}</span>{schedule.lifecycle === 'scheduled' && <button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => {
      if (!window.confirm(`Cancel the policy scheduled for ${schedule.effective_at}? Historical versions will be retained.`)) return;
      void run(async () => { await api({ method: 'POST', body: JSON.stringify({ cancelScheduleId: schedule.id, reason, confirmed: true }) }); await load(true); setDate(''); setStatus('Scheduled policy cancelled. Historical versions were retained.'); });
    }}>Cancel scheduled change</button>}</div>)}</details>
    <details><summary>Immutable reward policy history</summary>{state.rewardPolicies.map((row) => <div className="subscription-row" key={row.id}><span>{row.plan_id} · {row.lifecycle} · {row.change_reason} · {row.effective_at}</span><b>{row.daily_chat_slots} slots · {row.daily_diamond_budget} diamonds/day · {row.thirty_day_diamond_cap} per 30 days</b></div>)}</details>
    <details><summary>Purchase term versions ({state.versions.length})</summary>{state.versions.map((version) => <div className="subscription-row" key={String(version.id)}><span>{String(version.plan_id)} · {String(version.change_reason)} · {String(version.effective_at)}</span><b>{String(version.price_usdc_cents)} cents</b></div>)}</details>
  </div>;
}
