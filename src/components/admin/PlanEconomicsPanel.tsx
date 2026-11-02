'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type Plan = { id: string; name: string; price_usdc: number; daily_chat_limit: number; diamonds_per_chat: number; monthly_diamond_cap: number };
type Policy = { planId: string; dailyChatSlots: number; dailyDiamondBudget: number; thirtyDayDiamondCap: number };
type PolicyRow = { id: number; plan_id: string; daily_chat_slots: number; daily_diamond_budget: number; thirty_day_diamond_cap: number; effective_at: string; change_reason: string };

async function api(init?: RequestInit) {
  const token = getAccessToken();
  const response = await fetch('/api/admin/plans', { ...init, headers: { ...(init?.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(data.code || 'PLAN_SETTINGS_UNAVAILABLE'));
  return data;
}

const emptyPolicy = (planId: string): Policy => ({ planId, dailyChatSlots: 0, dailyDiamondBudget: 0, thirtyDayDiamondCap: 0 });

function earliestInitialActivationUtc() {
  const earliest = new Date();
  earliest.setUTCHours(0, 0, 0, 0);
  earliest.setUTCDate(earliest.getUTCDate() + 2);
  return earliest.toISOString().slice(0, 16);
}

function initialActivationDraftError(value: string, earliest: string) {
  if (!value) return '';
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return 'Enter a valid UTC date and time.';
  const parsed = new Date(`${value}Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 16) !== value) return 'Enter a real UTC date and time.';
  if (value.slice(11) !== '00:00') return 'The activation time must be 00:00 UTC.';
  if (value < earliest) return `That date is too soon. The earliest allowed activation is ${earliest} UTC.`;
  return '';
}

export function PlanEconomicsPanel() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [versions, setVersions] = useState<Array<Record<string, unknown>>>([]);
  const [policyRows, setPolicyRows] = useState<PolicyRow[]>([]);
  const [policyDrafts, setPolicyDrafts] = useState<Record<string, Policy>>({});
  const [priceDrafts, setPriceDrafts] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  const [activationAt, setActivationAt] = useState<string | null>(null);
  const [activationScheduled, setActivationScheduled] = useState(false);
  const [activationDraft, setActivationDraft] = useState('');
  const earliestActivationAt = earliestInitialActivationUtc();
  const activationDraftError = initialActivationDraftError(activationDraft, earliestActivationAt);
  const load = useCallback(async () => {
    const data = await api();
    setPlans(data.plans || []);
    setVersions(data.versions || []);
    setPolicyRows(data.rewardPolicies || []);
    setActivationAt(data.rewardPolicyActivationAt || null);
    setActivationScheduled(Boolean(data.rewardPolicyActivationScheduled));
    if (data.rewardPolicyActivationScheduled && data.rewardPolicyActivationAt) setActivationDraft(new Date(data.rewardPolicyActivationAt).toISOString().slice(0, 16));
    const latest = new Map<string, Policy>();
    for (const row of data.rewardPolicies as PolicyRow[]) {
      if (!latest.has(row.plan_id)) latest.set(row.plan_id, { planId: row.plan_id, dailyChatSlots: row.daily_chat_slots, dailyDiamondBudget: row.daily_diamond_budget, thirtyDayDiamondCap: row.thirty_day_diamond_cap });
    }
    setPolicyDrafts(Object.fromEntries(['free', 'starter', 'basic', 'pro', 'business', 'elite'].map((id) => [id, latest.get(id) || emptyPolicy(id)])));
  }, []);
  useEffect(() => { void load().catch((e) => setError(e.message)); }, [load]);

  const updatePolicy = (planId: string, key: keyof Omit<Policy, 'planId'>, value: number) => setPolicyDrafts((current) => ({
    ...current, [planId]: { ...(current[planId] || emptyPolicy(planId)), [key]: value },
  }));

  const publishPolicy = async () => {
    if (reason.trim().length < 8) { setError('Enter an audit reason of at least 8 characters.'); return; }
    const policies = ['free', 'starter', 'basic', 'pro', 'business', 'elite'].map((id) => policyDrafts[id] || emptyPolicy(id));
    setBusy('policy'); setError(''); setStatus('');
    try {
      const result = await api({ method: 'POST', body: JSON.stringify({ policies, reason }) });
      setReason(''); await load();
      setError(`Reward policy scheduled for ${new Date(result.effectiveAt).toLocaleString(undefined, { timeZone: 'UTC' })} UTC.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'REWARD_POLICY_SAVE_FAILED'); }
    finally { setBusy(''); }
  };

  const scheduleInitialActivation = async () => {
    if (!activationDraft || reason.trim().length < 8) { setError('Choose an activation date and enter an audit reason of at least 8 characters.'); return; }
    if (activationDraftError) { setError(activationDraftError); return; }
    setBusy('activation'); setError(''); setStatus('');
    try {
      const result = await api({ method: 'POST', body: JSON.stringify({ activationAt: activationDraft, reason }) });
      setReason('');
      setActivationAt(result.effectiveAt);
      setActivationScheduled(true);
      setActivationDraft(new Date(result.effectiveAt).toISOString().slice(0, 16));
      setStatus(`Initial reward policy scheduled for ${new Date(result.effectiveAt).toLocaleString(undefined, { timeZone: 'UTC' })} UTC.`);
      void load().catch(() => setError('The activation was saved, but the panel could not refresh. Reload this page to confirm its status.'));
    } catch (e) {
      const message = e instanceof Error ? e.message : 'REWARD_POLICY_ACTIVATION_FAILED';
      setError(message.startsWith('Initial activation must be a future UTC midnight')
        ? `The database rejected that date as too soon. No activation was scheduled. Choose ${earliestInitialActivationUtc()} UTC or later.`
        : message);
    }
    finally { setBusy(''); }
  };

  const publishPrice = async (plan: Plan) => {
    if (reason.trim().length < 8) { setError('Enter an audit reason of at least 8 characters.'); return; }
    setBusy(plan.id); setError('');
    try {
      const price = priceDrafts[plan.id] ?? plan.price_usdc;
      const monthlyCap = plan.daily_chat_limit * plan.diamonds_per_chat * 30;
      await api({ method: 'POST', body: JSON.stringify({ planId: plan.id, priceUsdc: price, dailyChatLimit: plan.daily_chat_limit, diamondsPerChat: plan.diamonds_per_chat, monthlyCap, reason }) });
      setReason(''); await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'PLAN_SETTINGS_SAVE_FAILED'); }
    finally { setBusy(''); }
  };

  return <div className="subscription-list">
    <p className="help">Reward policies are immutable versions published together for all tiers. Changes take effect at a future UTC midnight. {activationScheduled && activationAt ? `The initial policy is scheduled for ${new Date(activationAt).toLocaleString(undefined, { timeZone: 'UTC' })} UTC.` : 'The initial policy is inactive until a super-admin explicitly schedules it.'}</p>
    {status && <p className="notice" role="status">{status}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {!activationScheduled && <>
      <label className="field">Initial activation time (UTC, YYYY-MM-DDTHH:mm)<input className="input" type="text" inputMode="numeric" placeholder="YYYY-MM-DDT00:00" value={activationDraft} onChange={(e) => setActivationDraft(e.target.value)}/></label>
      <small className="help">Choose 00:00 UTC. Earliest allowed: {earliestActivationAt} UTC (two UTC midnights ahead).</small>
      {activationDraftError && <small className="error" role="alert">{activationDraftError}</small>}
      <button className="btn" disabled={busy !== '' || reason.trim().length < 8 || !activationDraft || Boolean(activationDraftError)} onClick={() => void scheduleInitialActivation()}>{busy === 'activation' ? 'Scheduling…' : 'Schedule initial activation'}</button>
    </>}
    <label className="field">Change reason for audit<input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Required for each change (at least 8 characters)"/></label>
    <div className="tablewrap"><table className="table"><thead><tr><th>Plan</th><th>Price · USDC</th><th>Reward chat slots/day</th><th>Diamond budget/day</th><th>30-day cap</th><th>Price change</th></tr></thead><tbody>
      {plans.map((plan) => { const policy = policyDrafts[plan.id] || emptyPolicy(plan.id); return <tr key={plan.id}>
        <td>{plan.name}</td>
        <td><input className="input" type="number" min={plan.id === 'free' ? 0 : 1} step="1" value={priceDrafts[plan.id] ?? plan.price_usdc} onChange={(e) => setPriceDrafts((current) => ({ ...current, [plan.id]: Number(e.target.value) }))}/></td>
        <td><input className="input" type="number" min="0" step="1" value={policy.dailyChatSlots} disabled={plan.id === 'free'} onChange={(e) => updatePolicy(plan.id, 'dailyChatSlots', Number(e.target.value))}/></td>
        <td><input className="input" type="number" min="0" step="1" value={policy.dailyDiamondBudget} disabled={plan.id === 'free'} onChange={(e) => updatePolicy(plan.id, 'dailyDiamondBudget', Number(e.target.value))}/></td>
        <td><input className="input" type="number" min="0" step="1" value={policy.thirtyDayDiamondCap} disabled={plan.id === 'free'} onChange={(e) => updatePolicy(plan.id, 'thirtyDayDiamondCap', Number(e.target.value))}/></td>
        <td><button className="btn" disabled={busy === plan.id || reason.trim().length < 8 || (priceDrafts[plan.id] ?? plan.price_usdc) === plan.price_usdc} onClick={() => void publishPrice(plan)}>{busy === plan.id ? 'Publishing…' : 'Publish price'}</button></td>
      </tr>; })}
    </tbody></table></div>
    <button className="btn" disabled={busy !== '' || !activationScheduled || reason.trim().length < 8 || plans.length !== 6} onClick={() => void publishPolicy()}>{busy === 'policy' ? 'Scheduling…' : 'Schedule reward policy'}</button>
    <details><summary>Reward policy audit ({policyRows.length})</summary>{policyRows.map((row) => <div className="subscription-row" key={row.id}><span>{row.plan_id} · {row.change_reason} · effective {new Date(row.effective_at).getUTCFullYear() > 9000 ? 'not scheduled' : `${new Date(row.effective_at).toLocaleString(undefined, { timeZone: 'UTC' })} UTC`}</span><b>{row.daily_chat_slots} chats · {row.daily_diamond_budget} diamonds/day · {row.thirty_day_diamond_cap} per 30 days</b></div>)}</details>
    <details><summary>Purchase term versions ({versions.length})</summary>{versions.map((version) => <div className="subscription-row" key={String(version.id)}><span>{String(version.plan_id)} · {String(version.change_reason)} · {String(version.effective_at)}</span><b>{String(version.price_usdc_cents)} cents</b></div>)}</details>
  </div>;
}
