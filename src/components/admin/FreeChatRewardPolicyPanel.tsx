'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type PolicyAction = {
  actorUserId: string;
  reason: string;
  actionEffectiveAt: string;
  effectiveAt: string | null;
  policyVersion: number;
  operationId?: string;
  previousEnabled?: boolean;
  enabled?: boolean;
};

type PolicyHistory = PolicyAction & {
  id: string;
  previousEnabled: boolean;
  enabled: boolean;
};

type PolicyState = {
  enabled: boolean;
  policyVersion: number;
  effectiveAt: string | null;
  updatedAt: string;
  proposedEffectiveAt: string;
  lastActivation: PolicyAction | null;
  lastDeactivation: PolicyAction | null;
  mostRecentAction: PolicyAction | null;
  history: PolicyHistory[];
};

type PendingOperation = { action: 'activate' | 'deactivate'; reason: string; id: string };

function displayDate(value?: string | null) {
  if (!value) return '—';
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : value;
}

export function FreeChatRewardPolicyPanel() {
  const [state, setState] = useState<PolicyState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [action, setAction] = useState<'activate' | 'deactivate' | null>(null);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const operation = useRef<PendingOperation | null>(null);

  const loadState = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const token = getAccessToken();
      if (!token) throw new Error('Sign in again to view the policy control.');
      const response = await fetch('/api/admin/subscriptions/free-chat-reward-policy', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body.enabled !== 'boolean' || !Array.isArray(body.history)) {
        throw new Error(typeof body.code === 'string' ? body.code : 'Policy status is unavailable.');
      }
      setState(body as PolicyState);
    } catch (error) {
      setState(null);
      setLoadError(error instanceof Error ? error.message : 'Policy status is unavailable.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadState(); }, [loadState]);

  function openAction(nextAction: 'activate' | 'deactivate') {
    operation.current = null;
    setAction(nextAction);
    setReason('');
    setConfirmed(false);
    setActionError('');
  }

  function changeReason(value: string) {
    operation.current = null;
    setReason(value);
    setActionError('');
  }

  async function submitAction() {
    if (!action || !state || reason.trim().length < 8 || reason.trim().length > 1000 || !confirmed || saving) return;
    let pending = operation.current;
    if (!pending || pending.action !== action || pending.reason !== reason.trim()) {
      pending = { action, reason: reason.trim(), id: crypto.randomUUID() };
      operation.current = pending;
    }
    setSaving(true);
    setActionError('');
    try {
      const token = getAccessToken();
      if (!token) throw new Error('Sign in again to change the policy.');
      const response = await fetch('/api/admin/subscriptions/free-chat-reward-policy', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason: pending.reason, operationId: pending.id, confirmed: true }),
        cache: 'no-store',
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof body.message === 'string' ? body.message : typeof body.code === 'string' ? body.code : 'The policy action failed.');
      setAction(null);
      setReason('');
      setConfirmed(false);
      operation.current = null;
      await loadState();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The policy action failed.');
    } finally {
      setSaving(false);
    }
  }

  return <div className="form-card">
    <p className="help">Controls the Free AI Chat Reward Restriction policy. This switch is separate from Versioned Plan Economics, which sets plan reward amounts and limits.</p>
    {loading ? <p className="help" role="status">Loading authoritative policy status…</p> : loadError ? <div className="notice" role="alert">
      <p>Policy status is unavailable. No active or inactive state is being assumed.</p>
      <p className="help">{loadError}</p>
      <button className="btn" type="button" onClick={() => void loadState()}>Retry status</button>
    </div> : state ? <>
      <section className="notice" aria-live="polite">
        <strong>Policy status: {state.enabled ? 'Active' : 'Inactive'}</strong>
        <div className="help">Policy version {state.policyVersion} · {state.enabled ? `Effective from ${displayDate(state.effectiveAt)}` : state.effectiveAt ? `Recorded policy boundary: ${displayDate(state.effectiveAt)}` : 'Activation requires a Super Admin action.'}</div>
        {state.lastActivation && <div className="help">Most recent activation: {displayDate(state.lastActivation.actionEffectiveAt)} · actor {state.lastActivation.actorUserId}</div>}
        {state.lastDeactivation && <div className="help">Most recent deactivation: {displayDate(state.lastDeactivation.actionEffectiveAt)} · actor {state.lastDeactivation.actorUserId}</div>}
        {state.mostRecentAction && <div className="help">Latest reason: {state.mostRecentAction.reason}</div>}
      </section>
      <p className="help">{state.enabled
        ? 'Qualifying Free withdrawals must be submitted while the policy is active and complete while it is active. Active non-Free memberships restore chat reward eligibility while active.'
        : 'No new withdrawals qualify while inactive. Restrictions already triggered by qualifying withdrawals remain until an active non-Free membership restores eligibility.'}</p>
      <div className="admin-actions">
        {!state.enabled
          ? <button className="btn btn-primary" type="button" disabled={loading || saving} onClick={() => openAction('activate')}>Activate Policy</button>
          : <button className="btn" type="button" disabled={loading || saving} onClick={() => openAction('deactivate')}>Deactivate Policy</button>}
        <button className="btn" type="button" disabled={loading || saving} onClick={() => void loadState()}>Refresh status</button>
      </div>
      <h4>Activation and deactivation history</h4>
      {state.history.length === 0 ? <p className="help">No activation or deactivation actions have been recorded.</p> : <div className="tablewrap">
        <table className="table"><thead><tr><th>Action time</th><th>Action</th><th>Actor</th><th>Reason</th><th>Policy effective from</th></tr></thead>
          <tbody>{state.history.map((item) => <tr key={item.id}>
            <td>{displayDate(item.actionEffectiveAt)}</td><td>{item.enabled ? 'Activated' : 'Deactivated'}</td>
            <td>{item.actorUserId}</td><td>{item.reason}</td><td>{displayDate(item.effectiveAt)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </> : null}

    {action && <div className="overlay" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !saving) setAction(null);
    }}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="free-chat-policy-confirm-title" aria-describedby="free-chat-policy-confirm-description">
      <button className="close" type="button" aria-label="Close confirmation" disabled={saving} onClick={() => setAction(null)}>×</button>
      <h3 id="free-chat-policy-confirm-title">Confirm {action === 'activate' ? 'policy activation' : 'policy deactivation'}</h3>
      <div id="free-chat-policy-confirm-description">
        {action === 'activate' ? <>
          <p>Proposed database action time: <strong>{displayDate(state?.proposedEffectiveAt)}</strong>. The database records the actual action time when you confirm{state?.effectiveAt ? `; the existing policy eligibility boundary remains ${displayDate(state.effectiveAt)}` : ', and this becomes the initial policy eligibility boundary'}.</p>
          <p>A Free withdrawal can qualify only if it is submitted while the policy is active on or after the effective boundary and successfully completed while the policy is active on or after that boundary. Chat access remains available. Other earning activities and existing Diamonds are unaffected. An active non-Free membership restores chat reward eligibility while active.</p>
        </> : <>
          <p>Deactivation stops pending and future withdrawals from qualifying. Restrictions already triggered by a qualifying withdrawal remain in effect until an active non-Free membership restores eligibility. Chat access, other earning activities and existing Diamonds are unaffected.</p>
        </>}
      </div>
      <label className="field">Reason for this change<textarea className="input" minLength={8} maxLength={1000} rows={3} value={reason} onChange={(event) => changeReason(event.target.value)} placeholder="Record why this policy change is needed (8–1000 characters)"/></label>
      <label className="field"><span><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)}/> I reviewed the effect of this policy change.</span></label>
      {actionError && <p className="error" role="alert">{actionError}</p>}
      {Boolean(operation.current) && <p className="help">Retry key retained for this unchanged action.</p>}
      <div className="actions">
        <button className="btn" type="button" disabled={saving} onClick={() => setAction(null)}>Cancel</button>
        <button className="btn btn-primary" type="button" disabled={saving || !confirmed || reason.trim().length < 8 || reason.trim().length > 1000} onClick={() => void submitAction()}>
          {saving ? 'Recording…' : `Confirm ${action === 'activate' ? 'activation' : 'deactivation'}`}
        </button>
      </div>
    </section></div>}
  </div>;
}
