'use client';

import { useEffect, useRef, useState } from 'react';
import { getAccessToken } from '@/lib/supabase/auth';

type Promotion = Record<string, unknown> & { id: string; name: string; planIds: string[]; redemptionCount: number };
const paidPlans = ['starter', 'basic', 'pro', 'business', 'elite'];
const statuses = ['draft', 'scheduled', 'active', 'paused', 'expired', 'cancelled'];
async function api(init?: RequestInit, query = '') {
  const token = getAccessToken();
  const response = await fetch('/api/admin/promotions' + query, { ...init, headers: { ...(init?.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(data.code || 'PROMOTIONS_UNAVAILABLE'));
  return data;
}

export function PromotionManagementPanel() {
  const [items, setItems] = useState<Promotion[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [enteredQuery, setEnteredQuery] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const metricsRevision = useRef(-1);
  const [metrics, setMetrics] = useState<Record<string, unknown>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', planIds: ['starter'], discountType: 'percentage', discountValue: '20', startAt: '', endAt: '', status: 'draft', visibility: 'public', promoCode: '', bannerText: '', maxRedemptions: '', perUserLimit: '' });
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), q: query, status });
    if (metricsRevision.current !== revision) params.set('metrics', '1');
    setLoading(true);
    void api({ signal: controller.signal }, '?' + params).then(data => {
      if (controller.signal.aborted) return;
      if (!data.promotions?.length && page > 0) {
        setPage(page - 1);
        return;
      }
      setItems(data.promotions || []);
      setHasMore(Boolean(data.hasMore));
      if (data.metrics) {
        setMetrics(data.metrics);
        metricsRevision.current = revision;
      }
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [page, query, revision, status]);
  const change = (key: string, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const selectPlans = (plan: string, checked: boolean) => setForm((current) => ({ ...current, planIds: checked ? [...new Set([...current.planIds, plan])] : current.planIds.filter((x) => x !== plan) }));
  const startEdit = (promotion: Promotion) => {
    setEditing(promotion.id);
    setForm({ name: promotion.name, description: String(promotion.description || ''), planIds: promotion.planIds, discountType: String(promotion.discount_type), discountValue: String(promotion.discount_value), startAt: String(promotion.start_at).slice(0, 16), endAt: String(promotion.end_at).slice(0, 16), status: String(promotion.status), visibility: String(promotion.visibility), promoCode: String(promotion.promo_code || ''), bannerText: String(promotion.banner_text || ''), maxRedemptions: String(promotion.max_redemptions || ''), perUserLimit: String(promotion.per_user_limit || '') });
  };
  const submit = async () => {
    if (form.planIds.length === 0 || !form.startAt || !form.endAt) { setError('Choose at least one paid plan and both dates.'); return; }
    setSaving(true); setError('');
    const payload = { ...form, discountValue: Number(form.discountValue), startAt: new Date(form.startAt).toISOString(), endAt: new Date(form.endAt).toISOString(), maxRedemptions: form.maxRedemptions || null, perUserLimit: form.perUserLimit || null };
    try { await api({ method: editing ? 'PATCH' : 'POST', body: JSON.stringify(editing ? { id: editing, payload } : payload) }); setEditing(null); setForm({ name: '', description: '', planIds: ['starter'], discountType: 'percentage', discountValue: '20', startAt: '', endAt: '', status: 'draft', visibility: 'public', promoCode: '', bannerText: '', maxRedemptions: '', perUserLimit: '' }); if (!editing) { setPage(0); setEnteredQuery(''); setQuery(''); setStatus(''); } setRevision(value => value + 1); }
    catch (e) { setError(e instanceof Error ? e.message : 'PROMOTION_SAVE_FAILED'); } finally { setSaving(false); }
  };
  const removeDraft = async (promotion: Promotion) => {
    if (promotion.status !== 'draft' || promotion.redemptionCount > 0) return;
    if (!window.confirm(`Delete unused draft “${promotion.name}”? This is recorded in the audit trail.`)) return;
    try { await api({ method: 'DELETE', body: JSON.stringify({ id: promotion.id }) }); setRevision(value => value + 1); }
    catch (e) { setError(e instanceof Error ? e.message : 'PROMOTION_DELETE_FAILED'); }
  };
  const metric = (key: string) => Number(metrics[key] || 0);
  const metricBig = (key: string) => { const value = String(metrics[key] || '0'); return /^\d+$/.test(value) ? BigInt(value) : 0n; };
  const totalDiscount = metricBig('discountGrantedCents');
  const revenueBaseUnits = metricBig('promotionRevenueBaseUnits');
  const usdCents = (cents: bigint) => `$${(cents / 100n).toLocaleString()}.${String(cents % 100n).padStart(2, '0')}`;
  const usdBaseUnits = (base: bigint) => `$${(base / 1_000_000n).toLocaleString()}.${String(base % 1_000_000n).padStart(6, '0')}`;
  return <div className="subscription-list">
    <div className="management-metrics"><article className="mini-card"><small>Total promotions</small><b>{metric('totalPromotions')}</b></article><article className="mini-card"><small>Active</small><b>{metric('activePromotions')}</b></article><article className="mini-card"><small>Scheduled</small><b>{metric('scheduledPromotions')}</b></article><article className="mini-card"><small>Expired</small><b>{metric('expiredPromotions')}</b></article><article className="mini-card"><small>Redemptions</small><b>{metric('totalRedemptions')}</b></article><article className="mini-card"><small>Discount value · actual revenue</small><b>{usdCents(totalDiscount)} · {usdBaseUnits(revenueBaseUnits)}</b></article></div>
    <section className="card form-card" style={{ maxWidth: 'none' }}><h3 className="section-title">{editing ? 'Edit promotion' : 'Create promotion'}</h3><div className="grid2"><label className="field">Name<input className="input" value={form.name} onChange={(e) => change('name', e.target.value)}/></label><label className="field">Description<input className="input" value={form.description} onChange={(e) => change('description', e.target.value)}/></label><label className="field">Discount type<select className="input" value={form.discountType} onChange={(e) => change('discountType', e.target.value)}><option value="percentage">Percentage</option><option value="fixed_usd">Fixed USD</option></select></label><label className="field">Discount value<input className="input" type="number" min="0.01" step="0.01" value={form.discountValue} onChange={(e) => change('discountValue', e.target.value)}/></label><label className="field">Starts (local time; stored UTC)<input className="input" type="datetime-local" value={form.startAt} onChange={(e) => change('startAt', e.target.value)}/></label><label className="field">Ends (local time; stored UTC)<input className="input" type="datetime-local" value={form.endAt} onChange={(e) => change('endAt', e.target.value)}/></label><label className="field">Status<select className="input" value={form.status} onChange={(e) => change('status', e.target.value)}>{statuses.map((x) => <option key={x}>{x}</option>)}</select></label><label className="field">Visibility<select className="input" value={form.visibility} onChange={(e) => change('visibility', e.target.value)}><option value="public">Public</option><option value="code_only">Code only</option></select></label><label className="field">Coupon code<input className="input" value={form.promoCode} onChange={(e) => change('promoCode', e.target.value.toUpperCase())} placeholder="Optional public code"/></label><label className="field">Banner text<input className="input" value={form.bannerText} onChange={(e) => change('bannerText', e.target.value)}/></label><label className="field">Maximum redemptions<input className="input" type="number" min="1" value={form.maxRedemptions} onChange={(e) => change('maxRedemptions', e.target.value)}/></label><label className="field">Per-user limit<input className="input" type="number" min="1" value={form.perUserLimit} onChange={(e) => change('perUserLimit', e.target.value)}/></label></div><fieldset className="field"><legend>Paid tiers</legend><div className="actions">{paidPlans.map((plan) => <label className="checkrow" key={plan}><input type="checkbox" checked={form.planIds.includes(plan)} onChange={(e) => selectPlans(plan, e.target.checked)}/>{plan}</label>)}</div></fieldset><div className="actions"><button className="btn btn-primary" disabled={saving || !form.name.trim()} onClick={() => void submit()}>{saving ? 'Saving…' : editing ? 'Save new version' : 'Create promotion'}</button>{editing && <button className="btn" onClick={() => setEditing(null)}>Cancel</button>}</div>{error && <p role="status">{error}</p>}</section>
    <section className="card"><h3 className="section-title">Discount promotions</h3>
      <form className="actions" onSubmit={event => { event.preventDefault(); setError(''); setPage(0); setQuery(enteredQuery.trim()); }}>
        <label className="field">Search promotions<input className="input" value={enteredQuery} maxLength={120} onChange={event => setEnteredQuery(event.target.value)}/></label>
        <button className="btn" type="submit">Search</button>
        <label className="field">Filter by status<select className="input" value={status} onChange={event => { setError(''); setPage(0); setStatus(event.target.value); }}>
          <option value="">All statuses</option>{statuses.map(value => <option key={value}>{value}</option>)}
        </select></label>
      </form>
      <div className="tablewrap"><table className="table"><thead><tr><th>Name</th><th>Plans</th><th>Discount</th><th>Window</th><th>Status</th><th>Redemptions</th><th>Action</th></tr></thead><tbody>{items.map((item) => { const count = item.redemptionCount; return <tr key={item.id}><td>{item.name}</td><td>{item.planIds.join(', ')}</td><td>{item.discount_type === 'percentage' ? `${item.discount_value}%` : `$${item.discount_value}`}</td><td>{new Date(String(item.start_at)).toLocaleString()} – {new Date(String(item.end_at)).toLocaleString()}</td><td>{String(item.status)}</td><td>{count}</td><td><div className="actions"><button className="btn" onClick={() => startEdit(item)}>Edit / status</button><button className="btn" disabled={item.status !== 'draft' || count > 0} onClick={() => void removeDraft(item)}>Delete draft</button></div></td></tr>; })}</tbody></table></div>
      <PromotionPager page={page} hasMore={hasMore} loading={loading} onPage={setPage}/>
    </section>
    <section className="card">
      <h3 className="section-title">Promotion activity</h3>
      <PromotionHistory revision={revision} section="redemptions"/>
      <PromotionHistory revision={revision} section="audit"/>
    </section>
  </div>;
}

function PromotionPager({ page, hasMore, loading, onPage }: {
  page: number; hasMore: boolean; loading: boolean; onPage: (value: number) => void;
}) {
  return <div className="actions">
    <button className="btn" disabled={loading || page === 0} onClick={() => onPage(page - 1)}>Previous</button>
    <span aria-live="polite">{loading ? 'Loading…' : `Page ${page + 1}`}</span>
    <button className="btn" disabled={loading || !hasMore || page >= 4000} onClick={() => onPage(page + 1)}>Next</button>
  </div>;
}

function PromotionHistory({ revision, section }: { revision: number; section: 'redemptions' | 'audit' }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void api({ signal: controller.signal }, `?section=${section}&page=${page}`).then(data => {
      if (controller.signal.aborted) return;
      setRows(data.rows);
      setHasMore(data.hasMore);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, page, revision, section]);

  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{section === 'redemptions' ? 'Recent redemptions' : 'Audit trail'}</summary>
    {error && <p role="status">{error}</p>}
    {section === 'redemptions' ? <div className="tablewrap"><table className="table">
      <thead><tr><th>When</th><th>User</th><th>Plan</th><th>Regular</th><th>Discount</th><th>Paid</th></tr></thead>
      <tbody>{rows.map(row => <tr key={String(row.id)}>
        <td>{String(row.redeemed_at)}</td><td>{String(row.user_id)}</td><td>{String(row.plan_id)}</td>
        <td>${(Number(row.regular_price_usd_cents) / 100).toFixed(2)}</td>
        <td>${(Number(row.discount_amount_usd_cents) / 100).toFixed(2)}</td>
        <td>${(Number(row.final_price_usd_cents) / 100).toFixed(2)}</td>
      </tr>)}</tbody>
    </table></div> : rows.map(row => <div className="subscription-row" key={String(row.id)}>
      <span>{String(row.action)} · {String(row.actor_user_id)} · {String(row.created_at)}</span>
    </div>)}
    <PromotionPager page={page} hasMore={hasMore} loading={loading} onPage={setPage}/>
  </details>;
}
