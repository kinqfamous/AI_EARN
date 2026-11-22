'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AccessibleDialog } from '@/components/AccessibleDialog';
import { DiamondLoader } from '@/components/DiamondLoader';
import { flipApi, FlipApiError } from '@/components/diamond-flip/client';
import { getAuthSession } from '@/lib/supabase/auth';
import styles from '@/components/diamond-spin/DiamondSpin.module.css';

type Recipient = { id: string; email: string; username?: string };
type Game = { id: string; liquidity: string; exposure: string; capacity: string; pnl: string };
type Pool = { id: string; title: string; equity: string; exposure: string; capacity: string; protected: string; pending: string; pnl: string };
type Promotion = { id: string; title: string; claimed: number; capacity: number; enabled: boolean; ends_at: string; starts_at: string };
type Entry = Record<string, string | number | boolean | null>;
type Overview = {
  reconciled?: boolean;
  settings: { state: string; launch_at?: string; revision: string; model_version: number }; enabled: boolean;
  games: Game[]; pools: Pool[]; promotions: Promotion[]; stats: Record<string, string>;
  outstanding: Record<string, number>; audit: Entry[]; claims: Entry[]; redemptions: Entry[];
};
type Operation = { key: string; action: string; values: Record<string, unknown> };
const endpoint = '/api/admin/diamond-spin';
const storageKey = () => `spin-admin-pending:${getAuthSession()?.user.id ?? 'signed-out'}`;
const label = (value: string) => value === 'diamond_flip' ? 'Diamond Flip' : value === 'diamond_spin' ? 'Diamond Spin' : value.replaceAll('_', ' ');
const toUtc = (value: FormDataEntryValue | null) => typeof value === 'string' && value ? new Date(value).toISOString() : null;

export type DiamondSpinAdminView = 'spin' | 'staking' | 'promotions' | 'all';

export function DiamondSpinManagementPanel({ view = 'all' }: { view?: DiamondSpinAdminView }) {
  const [data, setData] = useState<Overview>();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Recipient[]>([]);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<Operation | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => { setData(await flipApi<Overview>(endpoint)); }, []);

  useEffect(() => {
    void refresh().catch(cause => setError(cause.message));
    try { setPending(JSON.parse(localStorage.getItem(storageKey()) ?? 'null')); } catch { /* Audits remain available on the server. */ }
  }, [refresh]);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearching(true);
    setError('');
    try { setMatches(await flipApi<Recipient[]>(`${endpoint}?search=${encodeURIComponent(query.trim())}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Search unavailable'); }
    finally { setSearching(false); }
  }

  async function send(operation: Operation) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setPending(operation);
    try { localStorage.setItem(storageKey(), JSON.stringify(operation)); } catch { /* Audit entries remain available. */ }
    try {
      const result = await flipApi<{ granted?: number }>(endpoint, { method: 'POST', body: JSON.stringify(operation) });
      setPending(null);
      setConfirm(null);
      try { localStorage.removeItem(storageKey()); } catch { /* Replaying the same request remains safe. */ }
      if (operation.action === 'grant') setRecipients([]);
      setNotice(result.granted ? `${result.granted} complimentary spins issued.` : 'Changes saved.');
      await refresh();
    } catch (cause) {
      if (cause instanceof FlipApiError && cause.requestRejected) {
        setPending(null);
        setConfirm(null);
        try { localStorage.removeItem(storageKey()); } catch { /* Audit entries remain available. */ }
      }
      setError(cause instanceof Error ? cause.message : 'Admin request unavailable');
    } finally { inFlight.current = false; setBusy(false); }
  }

  function form(event: FormEvent<HTMLFormElement>, action: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const values: Record<string, unknown> = Object.fromEntries(fields);
    if (action === 'grant') values.users = recipients.map(user => user.id);
    if (action === 'promotion') {
      values.startsAt = toUtc(fields.get('startsAt'));
      values.endsAt = toUtc(fields.get('endsAt'));
      values.enabled = fields.get('enabled') === 'on';
    }
    if (action === 'settings') {
      values.launchAt = toUtc(fields.get('launchAt'));
      values.revision = data?.settings.revision;
    }
    setConfirm({ key: crypto.randomUUID(), action, values });
  }

  if (!data) return error ? <section className="card"><p role="alert">{error}</p>
    <button className="btn" onClick={() => void refresh().then(() => setError('')).catch(cause => setError(cause.message))}>Retry</button>
  </section> : <DiamondLoader mode="content" message="Loading Free Spin Management"/>;

  const blocked = busy || Boolean(pending);
  return <div className={styles.stack}>
    <header><h3 className="section-title">{view === 'spin' ? 'Diamond Spin' : view === 'staking' ? 'Staking' : view === 'promotions' ? 'Free Spin Promotions' : 'Games & Staking'}</h3><p>Manage game availability, shared liquidity, complimentary spins, and free-spin promotions.</p></header>
    {error && <p className="notice" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {pending && <button className="btn" disabled={busy} onClick={() => void send(pending)}>Recover previous admin operation</button>}
    {(view === 'promotions' || view === 'all') && <section className={`card ${styles.stack}`}>
      <h4 className="section-title">Grant free spins</h4>
      <form className={styles.actions} onSubmit={search}>
        <label>Find verified users<input className="input" placeholder="Username or email" maxLength={100} value={query} onChange={event => setQuery(event.target.value)}/></label>
        <button className="btn" disabled={searching || query.trim().length < 2}>Search</button>
      </form>
      {matches.map(recipient => <label key={recipient.id} className="earn-checkbox">
        <input type="checkbox" checked={recipients.some(item => item.id === recipient.id)} disabled={blocked}
          onChange={event => setRecipients(previous => event.target.checked ? [...previous, recipient] : previous.filter(item => item.id !== recipient.id))}/>
        {recipient.username ? `@${recipient.username} · ` : ''}{recipient.email}
      </label>)}
      {recipients.length > 0 && <div className={styles.actions} aria-label="Selected recipients">
        {recipients.map(user => <button key={user.id} type="button" className="btn" disabled={blocked}
          onClick={() => setRecipients(items => items.filter(item => item.id !== user.id))}>Remove {user.username ?? user.email}</button>)}
      </div>}
      <form className={styles.stack} onSubmit={event => form(event,'grant')}>
        <div className="earn-form-grid"><label>Denomination<input className="input" name="denomination" type="number" min="10" step="10" defaultValue="50" required/></label>
          <label>Spins per user<input className="input" name="spins" type="number" min="1" max="100" defaultValue="1" required/></label></div>
        <button className="btn btn-primary" disabled={blocked || recipients.length === 0 || recipients.length > 100}>Review Grant · {recipients.length} selected</button>
      </form>
    </section>}
    {(view === 'promotions' || view === 'all') && <section className={`card ${styles.stack}`}>
      <h4 className="section-title">Limited promotions</h4>
      <form className={styles.stack} onSubmit={event => form(event,'promotion')}>
        <label>Title<input className="input" name="title" maxLength={100} required/></label>
        <label>Description<textarea className="input" name="description" maxLength={500} required/></label>
        <div className="earn-form-grid">
          <label>Unique participants<input className="input" name="capacity" type="number" min="1" max="100000" required/></label>
          <label>Spins per participant<input className="input" name="spins" type="number" min="1" max="100" defaultValue="1" required/></label>
          <label>Denomination<input className="input" name="denomination" type="number" min="10" step="10" defaultValue="50" required/></label>
          <label>Eligibility<select className="input" name="eligibility"><option value="verified">Verified accounts</option><option value="subscribers">Active paid subscribers</option></select></label>
          <label>Starts (local time)<input className="input" name="startsAt" type="datetime-local" required/></label>
          <label>Ends (local time)<input className="input" name="endsAt" type="datetime-local" required/></label>
        </div>
        <p className="help">Verified eligible accounts can claim once. Places go to the first successful claims.</p>
        <label className="earn-checkbox"><input name="enabled" type="checkbox" defaultChecked/> Enabled</label>
        <button className="btn btn-primary" disabled={blocked}>Review Promotion</button>
      </form>
      {data.promotions.map(promotion => <div className={styles.row} key={promotion.id}>
        <span><strong>{promotion.title}</strong> · {promotion.claimed}/{promotion.capacity} claimed<br/>
          <small>{Date.parse(promotion.ends_at) <= Date.now() ? 'Expired' : promotion.enabled ? 'Enabled' : 'Disabled'} · Ends {new Date(promotion.ends_at).toLocaleString()}</small></span>
        <button className="btn" disabled={blocked || Date.parse(promotion.ends_at) <= Date.now()}
          onClick={() => setConfirm({ key: crypto.randomUUID(), action: 'toggle', values: { id: promotion.id, enabled: !promotion.enabled } })}>
          {promotion.enabled ? 'Disable' : 'Enable'}
        </button>
      </div>)}
    </section>}
    {(view === 'spin' || view === 'all') && <section className={`card ${styles.stack}`}>
      <h4 className="section-title">Diamond Spin launch</h4>
      <p className="help">Deployment switch {data.enabled ? 'enabled' : 'disabled'} · Reel model {data.settings.model_version}</p>
      <form className={styles.stack} key={data.settings.revision} onSubmit={event => form(event,'settings')}>
        <div className="earn-form-grid">
          <label>State<select className="input" name="state" defaultValue={data.settings.state}><option value="paused">Paused</option><option value="coming_soon">Coming Soon</option><option value="active">Active</option></select></label>
          <label>Scheduled launch (local time)<input className="input" name="launchAt" type="datetime-local"/></label>
        </div>
        <label>Audit reason<input className="input" name="reason" minLength={8} maxLength={500} required/></label>
        <button className="btn" disabled={blocked}>Review Launch Settings</button>
      </form>
    </section>}
    {(view === 'staking' || view === 'all') && <>
    <section className={`card ${styles.stack}`}>
      <h4 className="section-title">Stake liquidity and exposure</h4>
      {data.reconciled === false && <p className="notice" role="alert">Stake reconciliation needs review.</p>}
      {data.pools.map(pool => <div key={pool.id}>
        <h5>{pool.title}</h5><p className="help">Equity {pool.equity} ◆ · Reserved {pool.exposure} ◆ · Remaining capacity {pool.capacity} ◆ · PNL {pool.pnl} ◆ · Protected {pool.protected} ◆ · Pending {pool.pending} ◆</p>
      </div>)}
      {data.games.map(game => <div key={game.id} className={styles.stack}>
        <h5>{label(game.id)}</h5>
        <p className="help">Shared Stake {game.liquidity} ◆ · {game.exposure} ◆ currently reserved by this game · {game.capacity} ◆ combined risk capacity remains across all games · PNL contribution {game.pnl} ◆</p>
      </div>)}
    </section>
    <section className={`card ${styles.stack}`}>
      <h4 className="section-title">Financial summary</h4>
      <dl className={styles.stats}>
        {Object.entries(data.stats).map(([key, value]) => <div key={key}><dt>{key.replace(/[A-Z]/g, match => ` ${match.toLowerCase()}`)}</dt><dd>{value}</dd></div>)}
        <div><dt>Unused admin spins</dt><dd>{data.outstanding.admin}</dd></div>
        <div><dt>Unused promotion spins</dt><dd>{data.outstanding.promotion}</dd></div>
      </dl>
    </section>
    </>}
    {view !== 'staking' && [['Admin activity',data.audit],['Promotion claims',data.claims],['Promo and grant redemptions',data.redemptions]].map(([title, rows]) =>
      <section className={`card ${styles.stack}`} key={title as string}><h4 className="section-title">{title as string}</h4>
        {(rows as Entry[]).map((row, index) => <p className="help" key={index}>
          {String(row.action_type ?? row.outcome ?? row.source)} · {String(row.target_id ?? row.promotion_id ?? row.source_id ?? '—')} · {new Date(String(row.created_at)).toLocaleString()}
          {row.user_id ? ` · User ${row.user_id}` : ''}{row.player_credit ? ` · Payout ${row.player_credit} ◆ · Burn ${row.fee} ◆` : ''}
        </p>)}
        {!(rows as Entry[]).length && <p className="help">No activity recorded.</p>}
      </section>)}
    {confirm && <AccessibleDialog titleId="spin-admin-confirm" busy={busy} onClose={() => setConfirm(null)} className={styles.dialog}>
      <h3 id="spin-admin-confirm">Confirm {confirm.action === 'grant' ? 'free spin grant' : confirm.action === 'promotion' ? 'promotion creation' : 'changes'}</h3>
      {confirm.action === 'grant' && <p>{String(confirm.values.spins)} spin(s) worth {String(confirm.values.denomination)} ◆ each for {recipients.length} verified user(s).</p>}
      {confirm.action === 'promotion' && <p>{String(confirm.values.title)} · {String(confirm.values.capacity)} unique claims · {String(confirm.values.spins)} spin(s) worth {String(confirm.values.denomination)} ◆ each.</p>}
      {confirm.action === 'settings' && <p>Change Diamond Spin availability to {String(confirm.values.state).replaceAll('_', ' ')} on this database.</p>}
      <div className={styles.actions}><button className="btn" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void send(confirm)}>Confirm</button></div>
    </AccessibleDialog>}
  </div>;
}
