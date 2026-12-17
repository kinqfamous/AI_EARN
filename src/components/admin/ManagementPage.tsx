'use client';
import dynamic from 'next/dynamic';
import { CareersAdmin } from '@/components/careers/CareersAdmin';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { challengeMfaFactor, enrollMfaTotp, getAccessToken, listMfaFactors, removeMfaFactor, type SupabaseMfaFactor, type SupabaseTotpEnrollment, verifyMfaFactor } from '@/lib/supabase/auth';
import { WithdrawalAdminPanel } from '@/components/admin/WithdrawalAdminPanel';
import { PaymentReviewPanel } from '@/components/admin/PaymentReviewPanel';
import { AdminNotificationPanel } from '@/components/admin/AdminNotificationPanel';
import { EmailManagementPanel } from '@/components/admin/EmailManagementPanel';
import { PromotionManagementPanel } from '@/components/admin/PromotionManagementPanel';
import { PlanEconomicsPanel } from '@/components/admin/PlanEconomicsPanel';
import { FreeChatRewardPolicyPanel } from '@/components/admin/FreeChatRewardPolicyPanel';
import { CampaignAdminPanel } from '@/components/campaigns/CampaignAdminPanel';
import { KnowledgeManagementPanel } from '@/components/admin/KnowledgeManagementPanel';
import { SocialTasksPanel } from '@/components/admin/SocialTasksPanel';
import { PromptLibraryPanel } from '@/components/admin/PromptLibraryPanel';
import { GamesStakingManagementPanel, initialGamesStakingSection } from '@/components/admin/GamesStakingManagementPanel';
import { FraudMonitoringPanel } from '@/components/admin/FraudMonitoringPanel';
import { FeedbackAdminPanel } from '@/components/admin/FeedbackAdminPanel';
import { AdminNavBadge } from '@/components/admin/AdminNavBadge';
import { AdminOperationsCenterFrame } from '@/components/admin/AdminOperationsCenterFrame';
import { AccountDeletionAdminPanel } from '@/components/admin/AccountDeletionAdminPanel';
import type { AdminNotificationCounts } from '@/hooks/useAdminNavigationNotifications';

type Props = { promptLibraryEnabled?:boolean; path: string; role: 'super_admin' | 'moderator' | null; onBootstrap: () => Promise<void>; bootstrapAvailable: boolean; notificationCounts: AdminNotificationCounts };
type UserRow = { id: string; email: string | null; username: string | null; created_at: string; last_sign_in_at: string | null; available_diamonds: string; reserved_diamonds: string; burned_diamonds: string; legitimate_chat_diamonds: string; subscriptions: Array<{ planId: string; status: string; expiresAt: string }>; enforcement_action: string | null; enforcement_expires_at: string | null };
type Overview = Record<string, unknown>;
type ActivityMetrics = { dailyActiveUsers: number; onlineUsers: number; freeUsersActiveToday: number; paidUsersActiveToday: number };

async function api(path: string, init: RequestInit = {}) {
  const token = getAccessToken();
  const response = await fetch(path, { ...init, headers: { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store', ...(!init.method || init.method === 'GET' ? { signal: AbortSignal.timeout(15_000) } : {}) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.code || 'Request could not be completed');
  return data;
}
const fmt = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value).toLocaleString() : typeof value === 'number' ? value.toLocaleString() : '—';
const fmtUsdcBase = (value: unknown) => { if (typeof value !== 'string' || !/^\d+$/.test(value)) return '—'; const amount = BigInt(value); return `$${(amount / 1_000_000n).toLocaleString()}.${String(amount % 1_000_000n).padStart(6, '0')}`; };
const BlogAdmin = dynamic(() => import('@/components/blog/BlogAdmin').then(module => module.BlogAdmin));
const titles: Record<string, string> = { '/admin': 'Admin overview', '/admin/account-deletions': 'Account deletion requests', '/admin/operations-center': 'Operations Center', '/admin/careers': 'Careers', '/moderator': 'Moderator operations', '/admin/users': 'User directory', '/moderator/users': 'User directory', '/admin/team': 'Team management', '/admin/subscriptions': 'Subscription management', '/admin/rewards': 'Manual diamond rewards', '/admin/payments': 'Payment review', '/moderator/payments': 'Payment review', '/admin/notifications': 'User notifications', '/admin/email': 'Email management', '/admin/blog': 'Blog Management', '/admin/withdrawals': 'Withdrawal operations', '/moderator/withdrawals': 'Withdrawal operations', '/admin/maintenance': 'Maintenance mode', '/admin/games-staking': 'Games & Staking', '/admin/diamond-flip': 'Games & Staking', '/admin/diamond-spin': 'Games & Staking', '/admin/prompts': 'Prompt Library', '/admin/prediction': 'Games & Staking', '/admin/knowledge': 'AI Knowledge', '/admin/fraud': 'Fraud Detection', '/moderator/fraud': 'Fraud Detection', '/admin/social-tasks': 'AI EARN Tasks & Quests', '/admin/community-tasks': 'Community Tasks Management', '/moderator/community-tasks': 'Task Reviews', '/admin/feedback': 'Feedback management' };

export function ManagementPage({ promptLibraryEnabled=false, path, role, onBootstrap, bootstrapAvailable, notificationCounts }: Props) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [activityMetrics, setActivityMetrics] = useState<ActivityMetrics | null>(null);
  const [activityMetricsError, setActivityMetricsError] = useState('');
  const [activityMetricsLoading, setActivityMetricsLoading] = useState(false);
  const activityMetricsInFlight = useRef(false);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [team, setTeam] = useState<Array<{ user_id: string; email: string | null; assigned_at: string }>>([]);
  const [subscriptions, setSubscriptions] = useState<Array<Record<string, unknown>>>([]);
  const [plans, setPlans] = useState<Array<Record<string, unknown>>>([]);
  const [enforcementHistory, setEnforcementHistory] = useState<Array<Record<string, unknown>>>([]);
  const [historyUserId, setHistoryUserId] = useState('');
  const [subscriptionPage, setSubscriptionPage] = useState(0);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [reason, setReason] = useState('');
  const [email, setEmail] = useState('');
  const [selectedUser, setSelectedUser] = useState('');
  const [duration, setDuration] = useState(24);
  const [rewardUserId, setRewardUserId] = useState('');
  const [rewardDelta, setRewardDelta] = useState('');
  const rewardDeltaAmount = /^-?\d+$/.test(rewardDelta) ? BigInt(rewardDelta) : 0n;
  const [rewardType, setRewardType] = useState('missing_reward');
  const [rewardReason, setRewardReason] = useState('');
  const [rewardRequestKey, setRewardRequestKey] = useState('');
  const [confirmRewardOpen, setConfirmRewardOpen] = useState(false);
  const [rewardMfaOpen, setRewardMfaOpen] = useState(false);
  const [rewardMfaFactors, setRewardMfaFactors] = useState<SupabaseMfaFactor[]>([]);
  const [rewardMfaFactorId, setRewardMfaFactorId] = useState('');
  const [rewardMfaCode, setRewardMfaCode] = useState('');
  const [rewardMfaEnrollment, setRewardMfaEnrollment] = useState<SupabaseTotpEnrollment | null>(null);
  const [rewardMfaSetupCode, setRewardMfaSetupCode] = useState('');
  const [withdrawalAccessToken, setWithdrawalAccessToken] = useState<string | undefined>();
  const [rewardMfaError, setRewardMfaError] = useState('');
  const [rewardMfaLoading, setRewardMfaLoading] = useState(false);
  const [days, setDays] = useState(30);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const loadOverview = useCallback(async () => { const data = await api(`/api/admin/overview?days=${days}`); setOverview(data.overview); }, [days]);
  const loadActivityMetrics = useCallback(async () => {
    if (activityMetricsInFlight.current || document.visibilityState !== 'visible') return;
    activityMetricsInFlight.current = true;
    setActivityMetricsLoading(true);
    try {
      const data = await api('/api/admin/analytics') as ActivityMetrics;
      const values = [data.dailyActiveUsers, data.onlineUsers, data.freeUsersActiveToday, data.paidUsersActiveToday];
      if (!values.every((value) => Number.isSafeInteger(value) && value >= 0) || data.freeUsersActiveToday + data.paidUsersActiveToday !== data.dailyActiveUsers) {
        throw new Error('ACTIVITY_ANALYTICS_INVALID');
      }
      setActivityMetrics(data);
      setActivityMetricsError('');
    } catch (error) {
      setActivityMetrics(null);
      setActivityMetricsError(error instanceof Error ? `Activity metrics unavailable (${error.message}).` : 'Activity metrics unavailable.');
    } finally { activityMetricsInFlight.current = false; setActivityMetricsLoading(false); }
  }, []);
  const loadUsers = useCallback(async () => { const data = await api(`/api/admin/users?q=${encodeURIComponent(query)}&page=${page}`); setUsers(data.users || []); setTotal(data.total || 0); }, [page, query]);
  const loadTeam = useCallback(async () => { const data = await api('/api/admin/team'); setTeam(data.team || []); }, []);
  const loadSubscriptions = useCallback(async () => { const data = await api(`/api/admin/subscriptions?page=${subscriptionPage}`); setSubscriptions(data.subscriptions || []); setPlans(data.plans || []); }, [subscriptionPage]);
  const loadEnforcementHistory = useCallback(async (userId: string) => { const data = await api(`/api/admin/enforcement?userId=${encodeURIComponent(userId)}`); setHistoryUserId(userId); setEnforcementHistory(data.events || []); }, []);
  useEffect(() => { setMessage(''); if (path === '/admin' || path === '/moderator') void loadOverview().catch((e) => setMessage(e.message)); }, [path, loadOverview]);
  useEffect(() => {
    if (path !== '/admin' && path !== '/moderator') return;
    void loadActivityMetrics();
    const refresh = () => { if (document.visibilityState === 'visible') void loadActivityMetrics(); };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [path, loadActivityMetrics]);
  useEffect(() => { if (path.endsWith('/users')) void loadUsers().catch((e) => setMessage(e.message)); }, [path, loadUsers]);
  useEffect(() => { if (path === '/admin/team') void loadTeam().catch((e) => setMessage(e.message)); }, [path, loadTeam]);
  useEffect(() => { if (path === '/admin/subscriptions' && role === 'super_admin') void loadSubscriptions().catch((e) => setMessage(e.message)); }, [path, role, loadSubscriptions]);
  useEffect(() => { if (path === '/admin/rewards' && typeof window !== 'undefined') { const target = new URLSearchParams(window.location.search).get('userId'); if (target) setRewardUserId(target); } }, [path]);
  useEffect(() => { if (path.endsWith('/withdrawals')) setWithdrawalAccessToken(getAccessToken() ?? undefined); }, [path]);

  const mutate = async (operation: () => Promise<unknown>, success: string) => {
    setBusy(true); setMessage('');
    try { await operation(); setReason(''); setEmail(''); setSelectedUser(''); setMessage(success); if (path.endsWith('/users')) await loadUsers(); if (path === '/admin/team') await loadTeam(); if (path === '/admin' || path === '/moderator') await loadOverview(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Operation failed'); }
    finally { setBusy(false); }
  };
  const enforce = (userId: string, action: string) => mutate(() => api('/api/admin/enforcement', { method: 'POST', body: JSON.stringify({ userId, action, reason, durationHours: duration }) }), 'Account action recorded and audited.');
  const requestRewardMfa = async () => {
    setRewardMfaOpen(true); setRewardMfaError(''); setRewardMfaCode(''); setRewardMfaEnrollment(null); setRewardMfaSetupCode(''); setRewardMfaLoading(true);
    try {
      const token = getAccessToken();
      if (!token) throw new Error('Sign in again before verifying MFA.');
      const factors = (await listMfaFactors(token)).filter((factor) => factor.status === 'verified' && (!factor.factor_type || factor.factor_type === 'totp'));
      setRewardMfaFactors(factors);
      setRewardMfaFactorId((current) => factors.some((factor) => factor.id === current) ? current : factors[0]?.id ?? '');
      if (!factors.length) setRewardMfaError('No verified authenticator is enrolled on this admin account. Set one up here to approve admin actions.');
    } catch (error) { setRewardMfaError(error instanceof Error ? error.message : 'Authenticator factors could not be loaded.'); }
    finally { setRewardMfaLoading(false); }
  };
  const startRewardMfaEnrollment = async () => {
    const token = getAccessToken();
    if (!token) { setRewardMfaError('Your session expired. Sign in again before setting up an authenticator.'); return; }
    setRewardMfaLoading(true); setRewardMfaError('');
    try {
      const enrollment = await enrollMfaTotp(token);
      setRewardMfaEnrollment(enrollment);
      setRewardMfaSetupCode('');
    } catch (error) { setRewardMfaError(error instanceof Error ? error.message : 'Authenticator setup could not start.'); }
    finally { setRewardMfaLoading(false); }
  };
  const cancelRewardMfaEnrollment = async () => {
    const enrollment = rewardMfaEnrollment;
    if (!enrollment) return;
    setRewardMfaLoading(true); setRewardMfaError('');
    try {
      const token = getAccessToken();
      if (token) await removeMfaFactor(enrollment.id, token);
      setRewardMfaEnrollment(null); setRewardMfaSetupCode('');
    } catch (error) { setRewardMfaError(error instanceof Error ? error.message : 'Could not cancel authenticator setup.'); }
    finally { setRewardMfaLoading(false); }
  };
  const completeRewardMfaEnrollment = async () => {
    const code = rewardMfaSetupCode.trim();
    const enrollment = rewardMfaEnrollment;
    if (!enrollment || !/^\d{6,8}$/.test(code)) { setRewardMfaError('Enter the current code from the authenticator you just added.'); return; }
    const token = getAccessToken();
    if (!token) { setRewardMfaError('Your session expired. Sign in again before verifying the authenticator.'); return; }
    setBusy(true); setRewardMfaError('');
    try {
      const challengeId = await challengeMfaFactor(enrollment.id, token);
      await verifyMfaFactor(enrollment.id, challengeId, code, token);
      setRewardMfaEnrollment(null); setRewardMfaSetupCode(''); setRewardMfaOpen(false);
      setRewardMfaFactors([{ id: enrollment.id, factor_type: 'totp', status: 'verified', friendly_name: 'AI EARN Admin' }]);
      setRewardMfaFactorId(enrollment.id);
      setMessage('Authenticator enrolled and verified for this admin account.');
    } catch (error) {
      setRewardMfaError(error instanceof Error ? error.message : 'Authenticator code could not be verified.');
      setBusy(false);
      return;
    }
    setBusy(false);
    if (confirmRewardOpen) await recordRewardAdjustment();
  };
  const verifyRewardMfaAndRetry = async () => {
    const code = rewardMfaCode.replace(/\s/g, '');
    if (!rewardMfaFactorId || !/^\d{6,8}$/.test(code)) { setRewardMfaError('Enter the current 6 to 8 digit code from your authenticator app.'); return; }
    const token = getAccessToken();
    if (!token) { setRewardMfaError('Your session expired. Sign in again before retrying.'); return; }
    setBusy(true); setRewardMfaError('');
    try {
      const challengeId = await challengeMfaFactor(rewardMfaFactorId, token);
      await verifyMfaFactor(rewardMfaFactorId, challengeId, code, token);
      setRewardMfaOpen(false); setRewardMfaCode('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Authenticator code could not be verified.';
      setRewardMfaError(/mfa_verification_failed|invalid.*code/i.test(message) ? 'That authenticator code was not accepted. Check the current code and try again.' : message);
      setBusy(false);
      return;
    }
    setBusy(false);
    if (confirmRewardOpen) await recordRewardAdjustment();
    else setMessage('Authenticator verified for this admin session.');
  };
  const recordRewardAdjustment = async () => {
    const key = rewardRequestKey || crypto.randomUUID();
    setRewardRequestKey(key); setBusy(true); setMessage('');
    try {
      await api('/api/admin/rewards', { method: 'POST', body: JSON.stringify({ userId: rewardUserId, delta: rewardDelta, type: rewardType, reason: rewardReason, idempotencyKey: key }) });
      setRewardRequestKey(''); setRewardDelta(''); setRewardReason(''); setConfirmRewardOpen(false);
      setMessage('Diamond adjustment recorded in the audited ledger.');
    } catch (error) {
      if (error instanceof Error && error.message === 'MFA_REQUIRED') {
        setMessage('Verify your authenticator code to record this diamond adjustment.');
        void requestRewardMfa();
      } else if (error instanceof Error && error.message === 'INSUFFICIENT_BALANCE') setMessage('Insufficient available Diamonds. No adjustment or burn was recorded.');
      else setMessage(error instanceof Error ? error.message : 'Adjustment could not be recorded.');
    }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!confirmRewardOpen && !rewardMfaOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy) return;
      if (rewardMfaOpen && !rewardMfaEnrollment) setRewardMfaOpen(false);
      else setConfirmRewardOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [confirmRewardOpen, rewardMfaOpen, rewardMfaEnrollment, busy]);

  if (bootstrapAvailable) return <section className="card form-card" style={{ maxWidth: 640 }}><h2>Initialize AI EARN administration</h2><p className="help">This account matches the verified email configured in the server environment. Bootstrap is one-time and becomes unavailable after the primary administrator is recorded.</p><button className="btn btn-primary" disabled={busy} onClick={() => void mutate(onBootstrap, 'Primary administrator initialized.')}>Initialize primary admin</button>{message && <p role="status">{message}</p>}</section>;
  if (!role) return <section className="card" style={{ maxWidth: 640 }}><h2>Management access required</h2><p className="help">This account is not authorized for management tools. Staff permissions are checked by the server on every request.</p><Link className="subtle-link" href="/dashboard">Return to AI EARN</Link></section>;

  const nav = role === 'super_admin'
    ? [['Overview', '/admin'], ['Operations Center', '/admin/operations-center'], ['Careers', '/admin/careers'], ['Users', '/admin/users'], ['Account deletions', '/admin/account-deletions'], ['Team', '/admin/team'], ['Subscriptions', '/admin/subscriptions'], ['Manual rewards', '/admin/rewards'], ['Withdrawals', '/admin/withdrawals'], ['Payments', '/admin/payments'], ['Feedback', '/admin/feedback'], ['Notifications', '/admin/notifications'], ['Email Management', '/admin/email'], ['Blog Management', '/admin/blog'], ['Maintenance', '/admin/maintenance'], ['Games & Staking', '/admin/games-staking'], ...(promptLibraryEnabled ? [['Prompt Library','/admin/prompts']] : []), ['AI EARN Tasks & Quests', '/admin/social-tasks'], ['Community Tasks', '/admin/community-tasks'], ['AI Knowledge', '/admin/knowledge'], ['Fraud Detection', '/admin/fraud']]
    : [['Overview', '/moderator'], ['Users', '/moderator/users'], ['Withdrawals', '/moderator/withdrawals'], ['Payments', '/moderator/payments'], ['Task Reviews', '/moderator/community-tasks'], ['Fraud Detection', '/moderator/fraud']];
  const requested = path.startsWith('/moderator') && role === 'super_admin' ? path.replace('/moderator', '/admin') : path;
  const subscriptionRevenue = overview?.subscriptionRevenue as Record<string, unknown> | undefined;

  return <div className={`management-page ${path === '/admin/subscriptions' ? 'admin-subscriptions-management' : ''}`}>
    <div className="pagehead"><p className="eyebrow">{role === 'super_admin' ? 'SUPER ADMIN' : 'MODERATOR'} · VERIFIED STAFF SESSION</p><h2>{titles[path] || titles[requested] || 'Management'}</h2><p>Management actions are authenticated server-side and written to the append-only audit log.</p></div>
    <nav className="admin-nav" aria-label="Management navigation">{nav.map(([label, href]) => <Link className={path === href || (href === '/admin/games-staking' && ['/admin/prediction','/admin/diamond-flip','/admin/diamond-spin'].includes(path)) ? 'active' : ''} href={href} key={href}>{label}<AdminNavBadge href={href} counts={notificationCounts}/></Link>)}</nav>
    {message && <div className="notice" role="status" style={{ marginBottom: 16 }}>{message}</div>}
    {(path === '/admin' || path === '/moderator') && <>
      <div className="section-row"><label className="field compact-field">Activity window<select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select></label><button className="btn" onClick={() => { void loadOverview(); void loadActivityMetrics(); }}>Refresh</button></div>
      <div className="management-metrics" aria-busy={activityMetricsLoading}>
        {[
          ['Daily Active Users', activityMetrics?.dailyActiveUsers],
          ['Currently Online', activityMetrics?.onlineUsers],
          ['Free Users Active', activityMetrics?.freeUsersActiveToday],
          ['Paid Users Active', activityMetrics?.paidUsersActiveToday],
        ].map(([label, value]) => <article className="card management-metric" key={String(label)}><small>{String(label)}</small><strong>{activityMetricsLoading && !activityMetrics ? 'Loading…' : typeof value === 'number' ? value.toLocaleString() : '—'}</strong></article>)}
      </div>
      {activityMetricsLoading && activityMetrics && <p className="help" role="status">Refreshing activity metrics…</p>}
      {activityMetricsError && <div className="notice" role="alert">{activityMetricsError} <button className="subtle-link" disabled={activityMetricsLoading} onClick={() => void loadActivityMetrics()}>Retry</button></div>}
      <div className="management-metrics">{[
        ['Registered users', fmt(overview?.registeredUsers)], ['Active users · chat activity', fmt(overview?.activeUsers)], ['New registrations', fmt(overview?.newRegistrations)], ['Suspended accounts', fmt(overview?.suspendedUsers)], ['Permanently blocked', fmt(overview?.blockedUsers)], ['Active subscriptions', fmt(overview?.activeSubscriptions)], ['Pending withdrawals', fmt(overview?.pendingWithdrawals)], ['Processing withdrawals', fmt(overview?.processingWithdrawals)], ['Completed withdrawals', fmt(overview?.completedWithdrawals)], ['Verified USDC payouts', fmtUsdcBase(overview?.verifiedPayoutUsdcBaseUnits)], ...(role === 'super_admin' ? [['All-time subscription revenue', fmtUsdcBase(subscriptionRevenue?.allTimeUsdcBaseUnits)], [`Subscription revenue · last ${days} days`, fmtUsdcBase(subscriptionRevenue?.periodUsdcBaseUnits)], ['Approved subscription payments', fmt(subscriptionRevenue?.allTimePaymentCount)]] : []), ['Available diamonds', `${fmt(overview?.availableDiamonds)} ◆`], ['Reserved diamonds', `${fmt(overview?.reservedDiamonds)} ◆`], ['Burned diamonds', `${fmt(overview?.burnedDiamonds)} ◆`], ['Legitimate chat rewards', `${fmt(overview?.legitimateChatRewardDiamonds)} ◆`], ['Manual diamond adjustments', `${fmt(overview?.manualDiamondAdjustments)} ◆`], ['Referral commissions', `${fmt(overview?.referralCommissionDiamonds)} ◆`],
      ].map(([label, value]) => <article className="card management-metric" key={String(label)}><small>{String(label)}</small><strong>{String(value)}</strong></article>)}</div>
      {role === 'super_admin' && <div className="notice" style={{ marginTop: 16 }}>{subscriptionRevenue ? 'Subscription revenue includes approved, verified payment intents only. Pending, rejected, expired, and unmatched receipts are excluded until approved.' : 'Subscription revenue totals are unavailable. Apply the latest database migration and refresh this page.'}</div>}
      <section className="card" style={{ marginTop: 18 }}><h3 className="section-title">Recent administrator activity</h3>{Array.isArray(overview?.recentStaffActivity) && (overview?.recentStaffActivity as Array<Record<string, unknown>>).length ? (overview?.recentStaffActivity as Array<Record<string, unknown>>).map((event, index) => <div className="subscription-row" key={`${event.created_at}-${index}`}><div><b>{String(event.action_type)}</b><span>{String(event.reason)}</span></div><div><small>Actor role</small><b>{String(event.actor_role)}</b></div><div><small>Time</small><b>{String(event.created_at)}</b></div></div>) : <p className="help">No staff actions have been recorded.</p>}</section>
    </>}
    {path === '/admin/blog' && role === 'super_admin' && <BlogAdmin/>}
    {path === '/admin/careers' && role === 'super_admin' && <CareersAdmin/>}
    {path === '/admin/operations-center' && role === 'super_admin' && <AdminOperationsCenterFrame/>}
    {path.endsWith('/users') && <>
      <section className="card"><form className="admin-search" onSubmit={(e) => { e.preventDefault(); setPage(0); void loadUsers(); }}><input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search email, username, or user ID"/><button className="btn btn-primary">Search</button></form><p className="help">{fmt(total)} users · page {page + 1}. User records include balances and subscription status; emails are available only to staff.</p></section>
      <div className="management-user-list">{users.map((user) => { const activeSuspension = user.enforcement_action === 'suspend' && Boolean(user.enforcement_expires_at && Date.parse(user.enforcement_expires_at) > Date.now()); return <article className="card management-user" key={user.id}><div className="management-user-head"><div><strong>{user.username ? `@${user.username}` : 'No username'}</strong><span>{user.email || 'Email unavailable'} · {user.id}</span></div><span className="status">{user.enforcement_action === 'block' ? 'Blocked' : activeSuspension ? 'Suspended' : 'Active'}</span></div><div className="three"><div className="mini-card"><small>Available / reserved</small><b>{fmt(user.available_diamonds)} / {fmt(user.reserved_diamonds)} ◆</b></div><div className="mini-card"><small>Legitimate chat rewards</small><b>{fmt(user.legitimate_chat_diamonds)} ◆</b></div><div className="mini-card"><small>Registered / last sign-in</small><b>{new Date(user.created_at).toLocaleDateString()} / {user.last_sign_in_at ? new Date(user.last_sign_in_at).toLocaleDateString() : 'Never'}</b></div></div><p className="help">Plans: {user.subscriptions.length ? user.subscriptions.map((s) => `${s.planId} (${s.status})`).join(', ') : 'None'} · burned {fmt(user.burned_diamonds)} ◆</p><div className="admin-actions"><button className="btn" onClick={() => { setSelectedUser(user.id); document.getElementById(`enforce-${user.id}`)?.scrollIntoView({ behavior: 'smooth' }); }}>Enforcement options</button><button className="btn" onClick={() => void loadEnforcementHistory(user.id).catch((e) => setMessage(e.message))}>Enforcement history</button>{role === 'super_admin' && <><Link className="btn" href={`/admin/notifications?userId=${encodeURIComponent(user.id)}`}>Notify user</Link><button className="btn" disabled={busy} onClick={() => { const why = window.prompt(`Reason to reset today's chat quota for ${user.username ? `@${user.username}` : user.email}?` ) || ''; if (why.trim().length < 8) return; setBusy(true); setMessage(''); void api('/api/admin/chat-quota-reset', { method: 'POST', body: JSON.stringify({ userId: user.id, reason: why.trim(), idempotencyKey: crypto.randomUUID() }) }).then(() => setMessage(`Today's chat quota reset for ${user.username ? `@${user.username}` : user.email}.`)).catch((e) => setMessage(e.message)).finally(() => setBusy(false)); }}>Reset today’s chat quota</button><Link className="btn" href={`/admin/rewards?userId=${encodeURIComponent(user.id)}`}>Reward diamonds</Link></>}</div>{historyUserId === user.id && <div className="tablewrap"><table className="table"><thead><tr><th>When</th><th>Action</th><th>Reason</th><th>Actor</th><th>Expires</th></tr></thead><tbody>{enforcementHistory.map((event) => <tr key={String(event.id)}><td>{String(event.created_at)}</td><td>{String(event.action)}</td><td>{String(event.reason)}</td><td>{String(event.actor_user_id)}</td><td>{event.expires_at ? String(event.expires_at) : '—'}</td></tr>)}</tbody></table></div>}{selectedUser === user.id && <div className="admin-enforce" id={`enforce-${user.id}`}><label className="field">Reason<input className="input" minLength={8} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Document the reason (at least 8 characters)"/></label><label className="field">Temporary suspension duration<select className="input" value={duration} onChange={(e) => setDuration(Number(e.target.value))}><option value={24}>24 hours</option><option value={168}>7 days</option><option value={720}>30 days</option></select></label><div className="admin-actions"><button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => void enforce(user.id, 'suspend')}>Suspend account</button>{activeSuspension && <button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => void enforce(user.id, 'restore')}>Restore suspension</button>}{role === 'super_admin' && user.enforcement_action === 'block' && <button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => { if (window.confirm('Remove this permanent block?')) void enforce(user.id, 'unblock'); }}>Remove block</button>}{role === 'super_admin' && <button className="btn" disabled={busy || reason.trim().length < 8} onClick={() => { if (window.confirm('Permanently block this account?')) void enforce(user.id, 'block'); }}>Permanently block</button>}<button className="btn" onClick={() => setSelectedUser('')}>Close</button></div></div>}</article>; })}</div>
      <div className="section-row"><button className="btn" disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}>Previous</button><span className="help">Page {page + 1}</span><button className="btn" disabled={(page + 1) * 50 >= total} onClick={() => setPage(page + 1)}>Next</button></div>
    </>}
    {path === '/admin/team' && role === 'super_admin' && <div className="grid2"><section className="card form-card" style={{ maxWidth: 'none' }}><h3 className="section-title">Assign Moderator</h3><p className="help">Only registered accounts with verified email may be assigned. Moderator access includes user review and withdrawal review only.</p><label className="field">Registered email<input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="person@example.com"/></label><label className="field">Reason<input className="input" minLength={8} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this person needs moderator access"/></label><button className="btn btn-primary" disabled={busy || !email || reason.trim().length < 8} onClick={() => void mutate(() => api('/api/admin/team', { method: 'POST', body: JSON.stringify({ email, reason }) }), 'Moderator role assigned.')}>Assign Moderator</button></section><section className="card"><h3 className="section-title">Current Moderators</h3>{team.length === 0 ? <p className="help">No moderators currently have access.</p> : team.map((member) => <div className="subscription-row" key={member.user_id}><div><b>{member.email || member.user_id}</b><span>{member.user_id} · assigned {new Date(member.assigned_at).toLocaleString()}</span></div><button className="btn" disabled={busy} onClick={() => { if (!window.confirm(`Remove moderator access for ${member.email || member.user_id}?`)) return; const why = window.prompt('Reason for removing moderator access (minimum 8 characters):') || ''; if (why.trim().length >= 8) void mutate(() => api('/api/admin/team', { method: 'DELETE', body: JSON.stringify({ userId: member.user_id, reason: why }) }), 'Moderator access removed and audited.'); }}>Remove moderator</button></div>)}</section></div>}
    {path === '/admin/account-deletions' && role === 'super_admin' && <AccountDeletionAdminPanel/>}
    {path === '/admin/feedback' && role === 'super_admin' && <FeedbackAdminPanel/>}
    {path === '/admin/subscriptions' && role === 'super_admin' && <div className="admin-subscriptions-page"><section className="card"><h3 className="section-title">Versioned plan economics</h3><PlanEconomicsPanel/></section><section className="card"><h3 className="section-title">Free AI Chat Reward Restriction</h3><FreeChatRewardPolicyPanel/></section><section className="card"><h3 className="section-title">Discount promotions</h3><PromotionManagementPanel/></section><div className="notice">Subscription records are read-only here. Exact verified deposits activate automatically; Payments is for mismatched transfers that need staff review. Do not manually activate an entitlement without a verified payment or a separately audited goodwill workflow.</div><section className="card"><h3 className="section-title">Recent subscription records</h3><div className="tablewrap" style={{ marginTop: 14 }}><table className="table"><thead><tr><th>Subscription</th><th>User ID</th><th>Plan</th><th>Status</th><th>Started</th><th>Expires</th><th>Earned</th></tr></thead><tbody>{subscriptions.map((item) => <tr key={String(item.id)}><td>{String(item.id)}</td><td>{String(item.user_id)}</td><td>{String(item.plan_id)}</td><td>{String(item.status)}</td><td>{String(item.activated_at)}</td><td>{String(item.expires_at)}</td><td>{fmt(item.earned_diamonds)} ◆</td></tr>)}</tbody></table></div><div className="section-row"><button className="btn" disabled={subscriptionPage === 0} onClick={() => setSubscriptionPage(Math.max(0, subscriptionPage - 1))}>Previous</button><span className="help">Page {subscriptionPage + 1}</span><button className="btn" disabled={subscriptions.length < 100} onClick={() => setSubscriptionPage(subscriptionPage + 1)}>Next</button></div></section></div>}
    {path === '/admin/rewards' && role === 'super_admin' && <section className="card form-card" style={{ maxWidth: 760 }}><h3 className="section-title">Audited diamond adjustment</h3><p className="help">Credits add Diamonds to the user&apos;s available balance. Deductions permanently burn the deducted Diamonds. Every adjustment is recorded in an immutable audit ledger.</p><button className="btn" type="button" disabled={busy} onClick={() => void requestRewardMfa()}>Set up or verify admin authenticator</button><label className="field">Target user ID<input className="input" value={rewardUserId} onChange={(e) => { setRewardUserId(e.target.value); setRewardRequestKey(''); }} placeholder="UUID from the staff user directory"/></label><label className="field">Diamond adjustment<input className="input" type="number" step="1" min="-1000000000" max="1000000000" value={rewardDelta} onChange={(e) => { setRewardDelta(e.target.value); setRewardRequestKey(''); }} placeholder="Positive to credit, negative to deduct"/></label><label className="field">Adjustment type<select className="input" value={rewardType} onChange={(e) => { setRewardType(e.target.value); setRewardRequestKey(''); }}><option value="missing_reward">Verified missing reward</option><option value="support_compensation">Support-approved compensation</option><option value="calculation_correction">Reward calculation correction</option><option value="fraud_reversal">Fraud reversal</option></select></label><label className="field">Mandatory reason<input className="input" value={rewardReason} onChange={(e) => { setRewardReason(e.target.value); setRewardRequestKey(''); }} placeholder="Explain the evidence and reason"/></label><button className="btn btn-primary" disabled={busy || !rewardUserId || !/^-?\d+$/.test(rewardDelta) || rewardDeltaAmount === 0n || rewardReason.trim().length < 8} onClick={() => setConfirmRewardOpen(true)}>Record adjustment</button>{rewardRequestKey && <small className="help">Retry key retained after an error: {rewardRequestKey}</small>}</section>}
    {confirmRewardOpen && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setConfirmRewardOpen(false); }}><section className="dialog reward-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="reward-confirm-title" aria-describedby="reward-confirm-description"><button className="close" type="button" aria-label="Close confirmation" disabled={busy} onClick={() => setConfirmRewardOpen(false)}>×</button><h3 id="reward-confirm-title">Confirm diamond adjustment</h3><p id="reward-confirm-description">Review this audited wallet adjustment before recording it.</p><div className="notice reward-confirm-details"><div><b>{rewardDeltaAmount > 0n ? 'Credit' : 'Deduct and burn'}</b><span>{(rewardDeltaAmount < 0n ? -rewardDeltaAmount : rewardDeltaAmount).toLocaleString()} ◆</span></div><div><b>Burned Diamonds</b><span>{rewardDeltaAmount < 0n ? (-rewardDeltaAmount).toLocaleString() : '0'} ◆</span></div><div><b>Target user ID</b><span>{rewardUserId}</span></div><div><b>Adjustment type</b><span>{rewardType.replaceAll('_', ' ')}</span></div><div><b>Reason</b><span>{rewardReason}</span></div></div><div className="actions reward-confirm-actions"><button className="btn" type="button" disabled={busy} onClick={() => setConfirmRewardOpen(false)}>Cancel</button><button className="btn btn-primary" type="button" disabled={busy} onClick={() => void recordRewardAdjustment()}>{busy ? 'Recording…' : 'Confirm and record'}</button></div></section></div>}
    {rewardMfaOpen && <div className="overlay mfa-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy && !rewardMfaEnrollment) setRewardMfaOpen(false); }}>
      <section className="dialog reward-mfa-dialog" role="dialog" aria-modal="true" aria-labelledby="reward-mfa-title" aria-describedby="reward-mfa-description">
        <button className="close" type="button" aria-label="Close MFA verification" disabled={busy || rewardMfaLoading || Boolean(rewardMfaEnrollment)} onClick={() => setRewardMfaOpen(false)}>×</button>
        <h3 id="reward-mfa-title">{rewardMfaEnrollment ? 'Set up admin authenticator' : 'Verify admin MFA'}</h3>
        <p id="reward-mfa-description">{rewardMfaEnrollment ? 'Scan this code with an authenticator app, then enter its current code to finish setup.' : 'Enter the current code from your authenticator app to approve admin actions.'}</p>
        {rewardMfaLoading ? <p className="help" role="status">Loading authenticator setup…</p> : rewardMfaEnrollment ? <form className="form" onSubmit={(event) => { event.preventDefault(); void completeRewardMfaEnrollment(); }}>
          <Image className="reward-mfa-qr" alt="Authenticator setup QR code" width={220} height={220} unoptimized src={rewardMfaEnrollment.totp.qr_code.startsWith('data:') ? rewardMfaEnrollment.totp.qr_code : `data:image/svg+xml,${encodeURIComponent(rewardMfaEnrollment.totp.qr_code)}`}/>
          <label className="field">Manual setup key<input className="input" readOnly value={rewardMfaEnrollment.totp.secret} onFocus={(event) => event.currentTarget.select()}/></label>
          <p className="help">Keep this key private. If you cannot scan the QR code, enter the key in your authenticator app.</p>
          <label className="field">Authenticator code<input className="input" autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,8}" maxLength={8} value={rewardMfaSetupCode} onChange={(event) => setRewardMfaSetupCode(event.target.value.replace(/\D/g, ''))} placeholder="6-digit code"/></label>
          {rewardMfaError && <p className="error" role="alert">{rewardMfaError}</p>}
          <div className="actions reward-confirm-actions"><button className="btn" type="button" disabled={busy} onClick={() => void cancelRewardMfaEnrollment()}>Cancel setup</button><button className="btn btn-primary" type="submit" disabled={busy || !/^\d{6,8}$/.test(rewardMfaSetupCode)}>{busy ? 'Verifying…' : 'Verify and enable'}</button></div>
        </form> : rewardMfaFactors.length ? <form className="form" onSubmit={(event) => { event.preventDefault(); void verifyRewardMfaAndRetry(); }}>
          {rewardMfaFactors.length > 1 && <label className="field">Authenticator<select className="input" value={rewardMfaFactorId} onChange={(event) => setRewardMfaFactorId(event.target.value)}>{rewardMfaFactors.map((factor) => <option value={factor.id} key={factor.id}>{factor.friendly_name || 'Authenticator app'}</option>)}</select></label>}
          <label className="field">Authenticator code<input className="input" autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,8}" maxLength={8} value={rewardMfaCode} onChange={(event) => setRewardMfaCode(event.target.value.replace(/\D/g, ''))} placeholder="6-digit code"/></label>
          {rewardMfaError && <p className="error" role="alert">{rewardMfaError}</p>}
          <div className="actions reward-confirm-actions"><button className="btn" type="button" disabled={busy} onClick={() => setRewardMfaOpen(false)}>Cancel</button><button className="btn btn-primary" type="submit" disabled={busy || !/^\d{6,8}$/.test(rewardMfaCode)}>{busy ? 'Verifying…' : 'Verify and approve'}</button></div>
        </form> : <>
          {rewardMfaError && <div className="notice" role="alert">{rewardMfaError}</div>}
          <div className="actions"><button className="btn" type="button" onClick={() => setRewardMfaOpen(false)}>Close</button><button className="btn" type="button" onClick={() => void requestRewardMfa()}>Try again</button><button className="btn btn-primary" type="button" onClick={() => void startRewardMfaEnrollment()}>Set up authenticator</button></div>
        </>}
      </section>
    </div>}
    {(path.endsWith('/payments')) && <PaymentReviewPanel/>}
    {path === '/admin/notifications' && role === 'super_admin' && <AdminNotificationPanel/>}
    {path === '/admin/email' && role === 'super_admin' && <><h2>Email Management</h2><p className="help">Transactional delivery, consent-based campaigns, schedules, and provider status.</p><EmailManagementPanel/></>}
    {path.endsWith('/withdrawals') && <WithdrawalAdminPanel accessToken={withdrawalAccessToken}/>}
    {path === '/admin/maintenance' && <MaintenanceCard/>}
    {promptLibraryEnabled && path === '/admin/prompts' && role === 'super_admin' && <PromptLibraryPanel/>}
    {(path === '/admin/games-staking' || path === '/admin/diamond-spin' || path === '/admin/diamond-flip' || path === '/admin/prediction') && role === 'super_admin' && <GamesStakingManagementPanel key={path} initialSection={initialGamesStakingSection(path)}/>}
    {(path === '/admin/community-tasks' || path === '/moderator/community-tasks') && <CampaignAdminPanel community moderator={role === 'moderator'}/>}
    {(path === '/admin/fraud' || path === '/moderator/fraud') && <FraudMonitoringPanel primary={role === 'super_admin'}/>}
    {path === '/admin/knowledge' && role === 'super_admin' && <KnowledgeManagementPanel/>}
    {path === '/admin/social-tasks' && role === 'super_admin' && <SocialTasksPanel/>}
  </div>;
}

function MaintenanceCard() {
  const [settings, setSettings] = useState<{ enabled: boolean; message: string } | null>(null);
  const [reason, setReason] = useState(''); const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const load = useCallback(() => { void api('/api/admin/maintenance').then((data) => setSettings(data.settings)).catch((e) => setError(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  if (!settings) return <div className="card">{error || 'Loading maintenance settings…'}</div>;
  return <section className="card form-card" style={{ maxWidth: 720 }}><h3 className="section-title">Maintenance mode</h3><p className="help">Stored in Supabase. Regular visitors see the branded maintenance page. AI chat and new withdrawal requests are blocked in their backend routes; audit the other operation routes before treating this as a full platform lock.</p><label className="checkrow"><input type="checkbox" checked={settings.enabled} onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}/> Enable maintenance mode</label><label className="field">Public message<textarea className="input" rows={3} value={settings.message} onChange={(e) => setSettings({ ...settings, message: e.target.value })}/></label><label className="field">Change reason<input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Required audit reason"/></label><button className="btn btn-primary" disabled={saving || reason.trim().length < 8} onClick={() => { setSaving(true); setError(''); void api('/api/admin/maintenance', { method: 'PATCH', body: JSON.stringify({ settings, reason }) }).then(() => { setReason(''); setError('Maintenance configuration saved and audited.'); }).catch((e) => setError(e.message)).finally(() => setSaving(false)); }}>{saving ? 'Saving…' : 'Save maintenance settings'}</button>{error && <p role="status">{error}</p>}</section>;
}
