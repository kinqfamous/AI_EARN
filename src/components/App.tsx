'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import { Home, MessageCircle, Download, Upload, Gift, Crown, Settings, UserRound, Sparkles, Wallet, Diamond, ArrowUpRight, ArrowDownToLine, Copy, Send, ChevronRight, Eye, EyeOff, Plus, Clock3, RefreshCw, X, Menu, ShieldCheck, CheckCircle2, LockKeyhole, CalendarDays, Users, Trophy } from 'lucide-react';
import { routes, type MembershipPlan, type PlanId, type PublicSubscriptionPromotion } from '@/lib/config';
import { WithdrawalPage } from '@/components/WithdrawalPage';
import { ManagementPage } from '@/components/admin/ManagementPage';
import { useDailyChat } from '@/hooks/useDailyChat';
import type { EntitlementSummary } from '@/lib/subscriptions/entitlements';
import { LeaderboardPage } from '@/components/LeaderboardPage';
import { NotificationBell } from '@/components/NotificationBell';
import { clearAuthSession, exchangeCallbackCode, getAccessToken, getAuthSession, loginEmail, logout, refreshAuthSession, registerEmail, requestPasswordReset, supabaseAuthConfigured, updatePassword } from '@/lib/supabase/auth';

type Activity = { id: string; when: string; type: string; diamonds: number; status: string; date: string };
const iconMap: Record<string, ReactNode> = { home: <Home/>, chat: <MessageCircle/>, download: <Download/>, upload: <Upload/>, gift: <Gift/>, users: <Users/>, crown: <Crown/>, settings: <Settings/>, trophy: <Trophy/> };
const utcDay = (date = new Date()) => date.toISOString().slice(0, 10);
const navTitle = (path: string) => ({ '/admin': 'Admin overview', '/moderator': 'Moderator operations', '/admin/users': 'User directory', '/moderator/users': 'User directory', '/admin/team': 'Team management', '/admin/withdrawals': 'Withdrawal administration', '/moderator/withdrawals': 'Withdrawal administration', '/admin/payments': 'Payment review', '/moderator/payments': 'Payment review', '/admin/notifications': 'User notifications', '/admin/maintenance': 'Maintenance mode' } as Record<string, string>)[path] ?? routes.find((item) => path === item.href || (item.href !== '/dashboard' && path.startsWith(item.href)))?.label ?? 'Dashboard';
async function loadAccountUsername(token: string, setName: (name: string) => void) { try { const response = await fetch('/api/leaderboard/me', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }); if (response.ok) { const data = await response.json() as { username?: string }; if (data.username) setName(data.username); } } catch { /* Keep the current display name; account data can be retried later. */ } }

function Brand() { return <div className="brand"><div className="brandmark brand-logo"><Image src="/branding/ai-earn-logo.png" width={40} height={40} alt="AI EARN logo" onLoad={(e) => { const fallback = e.currentTarget.nextElementSibling as HTMLElement | null; if (fallback) fallback.style.display = 'none'; }} onError={(e) => { e.currentTarget.style.display = 'none'; }}/><Sparkles className="brand-fallback"/></div><span>AI EARN</span></div>; }
function Button({ children, onClick, kind = 'default', className = '', type = 'button', disabled, style }: { children: ReactNode; onClick?: () => void; kind?: 'default' | 'primary'; className?: string; type?: 'button' | 'submit'; disabled?: boolean; style?: CSSProperties }) { return <button type={type} onClick={onClick} disabled={disabled} className={`btn ${kind === 'primary' ? 'btn-primary' : ''} ${className}`} style={style}>{children}</button>; }
function Field({ label, placeholder, type = 'text', value, onChange, help, disabled }: { label: string; placeholder?: string; type?: string; value?: string; onChange?: (value: string) => void; help?: string; disabled?: boolean }) { return <div className="field"><label>{label}</label><input className="input" type={type} placeholder={placeholder} value={value} disabled={disabled} onChange={(event) => onChange?.(event.target.value)}/>{help && <small>{help}</small>}</div>; }
function Badge({ children, good = false }: { children: ReactNode; good?: boolean }) { return <span className={`status ${good ? 'success' : ''}`}>{children}</span>; }

export function App() {
  const pathname = usePathname() || '/register';
  const router = useRouter();
  const [username, setUsername] = useState('username');
  const [accountEmail, setAccountEmail] = useState('');
  const [selectedPlan, setSelectedPlan] = useState<PlanId>('starter');
  const [diamonds, setDiamonds] = useState<number>(0);
  const [diamondBalanceLoaded, setDiamondBalanceLoaded] = useState(false);
  const [diamondBalanceUnavailable, setDiamondBalanceUnavailable] = useState(false);
  const [toast, setToast] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [depositStatus, setDepositStatus] = useState('');
  const [wallet, setWallet] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [linkedReferralCode, setLinkedReferralCode] = useState('');
  const [mobileHistory, setMobileHistory] = useState(false);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [serverDailyChats, setServerDailyChats] = useState<number | null>(null);
  const [accountLoaded, setAccountLoaded] = useState(false);
  const [managementRole, setManagementRole] = useState<'super_admin' | 'moderator' | null>(null);
  const [bootstrapAvailable, setBootstrapAvailable] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState('AI EARN is under maintenance. Please check back soon.');
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [promotions, setPromotions] = useState<PublicSubscriptionPromotion[]>([]);
  const [diamondsPerUsdc, setDiamondsPerUsdc] = useState(100);
  const [plansAvailable, setPlansAvailable] = useState(false);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState('');
  const [entitlements, setEntitlements] = useState<EntitlementSummary>({
    activeSubscriptions: [], activeSubscriptionCount: 0, dailyChatLimit: 0,
    eligibleDiamondsPerChat: 0, dailyDiamondPotential: 0, isFreeFallback: true,
  });
  const notify = (message: string) => { setToast(message); window.setTimeout(() => setToast(''), 2600); };
  const refreshDiamondBalance = async () => {
    const token = getAccessToken();
    if (!token) return;
    try {
      const response = await fetch('/api/diamonds', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      if (!response.ok) { setDiamondBalanceUnavailable(true); return; }
      const data = await response.json() as { totalDiamonds?: string; availableDiamonds?: string; activity?: Array<{ id: string; type: string; diamonds: string; createdAt: string }>; chatEntitlements?: (Omit<EntitlementSummary, 'dailyDiamondPotential'> & { dailyDiamondPotential?: number; dailyChats?: number }) | null };
      const total = data.totalDiamonds ?? data.availableDiamonds;
      if (typeof total === 'string' && /^\d+$/.test(total)) {
        setDiamonds(Number(total));
        setDiamondBalanceLoaded(true);
        setDiamondBalanceUnavailable(false);
      }
      if (Array.isArray(data.activity)) setActivity(data.activity.map((item) => ({
        id: item.id, type: item.type, diamonds: Number(item.diamonds), when: new Date(item.createdAt).toLocaleString(),
        date: new Date(item.createdAt).toISOString().slice(0, 10), status: 'Confirmed',
      })));
      if (data.chatEntitlements) {
        const serverEntitlements = data.chatEntitlements;
      const dailyDiamondPotential = Number.isSafeInteger(serverEntitlements.dailyDiamondPotential)
        ? serverEntitlements.dailyDiamondPotential!
        : serverEntitlements.isFreeFallback
          ? serverEntitlements.eligibleDiamondsPerChat * serverEntitlements.dailyChatLimit
          : serverEntitlements.activeSubscriptions.reduce((sum, subscription) => sum + Math.min(
            subscription.remainingDiamondCapacity,
            subscription.eligibleDiamondRate * subscription.dailyChatLimit,
          ), 0);
      setEntitlements({ ...serverEntitlements, dailyDiamondPotential });
      if (typeof data.chatEntitlements.dailyChats === 'number') setServerDailyChats(data.chatEntitlements.dailyChats);
      }
    } catch {
      setDiamondBalanceUnavailable(true);
    }
  };
  const loadPlans = useCallback(async () => {
    setPlansLoading(true);
    setPlansError('');
    try {
      const response = await fetch('/api/plans', { cache: 'no-store' });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { code?: unknown };
        const code = typeof data.code === 'string' ? data.code : 'PLAN_CATALOG_REQUEST_FAILED';
        console.error('[plans] Catalog request failed.', { status: response.status, code });
        throw new Error(`${code} (HTTP ${response.status})`);
      }
      const data = await response.json() as { plans?: MembershipPlan[]; promotions?: PublicSubscriptionPromotion[]; diamondsPerUsdc?: number };
      const nextPlans = data.plans ?? [];
      if (!Array.isArray(nextPlans) || nextPlans.length === 0) throw new Error('PLAN_CATALOG_INVALID_RESPONSE');
      setPlans(nextPlans);
      setPromotions(Array.isArray(data.promotions) ? data.promotions : []);
      setDiamondsPerUsdc(Number.isSafeInteger(data.diamondsPerUsdc) && Number(data.diamondsPerUsdc) > 0 ? Number(data.diamondsPerUsdc) : 100);
      setPlansAvailable(true);
      setSelectedPlan((current) => nextPlans.some((item) => item.id === current && item.enabled)
        ? current
        : nextPlans.find((item) => item.monthlyPriceUsdc > 0 && item.enabled)?.id ?? current);
    } catch (error) {
      console.error('[plans] Catalog could not be loaded.', error);
      setPlans([]);
      setPromotions([]);
      setPlansAvailable(false);
      setPlansError(error instanceof Error ? error.message : 'PLAN_CATALOG_REQUEST_FAILED');
    } finally {
      setPlansLoading(false);
    }
  }, []);
  useEffect(() => { void loadPlans(); }, [loadPlans]);
  const chat = useDailyChat((userMessageId, completedDay, credited) => {
    void refreshDiamondBalance();
    if (credited > 0) {
      // The streaming endpoint only sends this after the database transaction
      // has committed. Update today's card immediately; the wallet API below
      // reconciles this optimistic display with the persisted activity ledger.
      setActivity((current) => [{
        id: `chat-${userMessageId}`, type: 'Chat reward', diamonds: credited,
        when: 'Just now', date: completedDay, status: 'Confirmed',
      }, ...current.filter((item) => item.id !== `chat-${userMessageId}`)]);
      notify(`+${credited} ${credited === 1 ? 'diamond' : 'diamonds'} added`);
    }
  });
  const dailyChats = serverDailyChats ?? chat.dailyChats;
  const limitReached = dailyChats >= entitlements.dailyChatLimit;
  const remainingChats = Math.max(0, entitlements.dailyChatLimit - dailyChats);
  const todayEarned = activity.filter((item) => item.date === chat.utcDate).reduce((sum, item) => sum + item.diamonds, 0);
  const title = navTitle(pathname);
  const auth = ['/register', '/login', '/forgot-password', '/verify-email', '/auth/callback', '/reset-password'].includes(pathname);

  // Referral attribution is intentionally idempotent. Retry it after any
  // signed-in navigation so a transient callback/API failure cannot lose a
  // referral permanently; the database locks the relationship once committed.
  useEffect(() => {
    if (auth) return;
    const session = getAuthSession();
    const referralCode = session?.user?.user_metadata?.referral_code?.trim();
    if (!session?.access_token || !referralCode) return;
    void fetch('/api/referrals/attribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ referralCode }),
    }).catch(() => {});
  }, [auth, pathname]);

  useEffect(() => {
    if (auth) {
      setDiamonds(0);
      setDiamondBalanceLoaded(false);
      setDiamondBalanceUnavailable(false);
      setActivity([]);
      setServerDailyChats(null);
      setEntitlements({ activeSubscriptions: [], activeSubscriptionCount: 0, dailyChatLimit: 0, eligibleDiamondsPerChat: 0, dailyDiamondPotential: 0, isFreeFallback: true });
      return;
    }
    void refreshDiamondBalance();
    const timer = window.setInterval(() => { void refreshDiamondBalance(); }, 30_000);
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') void refreshDiamondBalance(); };
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [auth, pathname]);

  useEffect(() => {
    if (['/register', '/login', '/forgot-password', '/verify-email', '/auth/callback', '/reset-password'].includes(pathname)) return;
    const token = getAccessToken();
    if (!token) {
      setManagementRole(null); setBootstrapAvailable(false);
      if (pathname.startsWith('/admin') || pathname.startsWith('/moderator')) router.replace('/login');
      return;
    }
    let active = true;
    void fetch('/api/admin/access', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
      .then((response) => response.json())
      .then((data: { role?: 'super_admin' | 'moderator' | null; bootstrapAvailable?: boolean }) => {
        if (!active) return;
        setManagementRole(data.role ?? null);
        setBootstrapAvailable(data.bootstrapAvailable === true);
        if (data.role === 'moderator' && pathname.startsWith('/admin')) {
          const suffix = pathname.replace(/^\/admin/, '');
          const allowed = ['/users', '/withdrawals', '/payments'].includes(suffix) ? suffix : '';
          router.replace(`/moderator${allowed}`);
        }
      }).catch(() => { if (active) { setManagementRole(null); setBootstrapAvailable(false); } });
    return () => { active = false; };
  }, [pathname, router]);

  useEffect(() => {
    if (auth || pathname.startsWith('/admin') || pathname.startsWith('/moderator')) return;
    let active = true;
    const check = async () => {
      try {
        const response = await fetch('/api/maintenance', { cache: 'no-store' });
        const data = await response.json() as { enabled?: boolean; message?: string };
        if (!active) return;
        if (data.enabled) {
          if (data.message) setMaintenanceMessage(data.message);
          if (pathname !== '/maintenance') router.replace('/maintenance');
        } else if (pathname === '/maintenance') router.replace('/dashboard');
      } catch { /* The protected operation APIs independently fail closed on maintenance state. */ }
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [auth, pathname, router]);

  const goto = (href: string) => router.push(href);

  useEffect(() => {
    try {
      const signedInEmail = getAuthSession()?.user?.email;
      if (signedInEmail) setAccountEmail(signedInEmail);
      const profile = localStorage.getItem('aiearn-demo-profile');
      if (profile) {
        const saved = JSON.parse(profile) as { username?: string };
        if (saved.username) setUsername(saved.username);
      }
    } catch { /* Ignore malformed browser demo state. */ }
    setAccountLoaded(true);
  }, []);

  useEffect(() => { const timer = window.setInterval(() => { void refreshAuthSession().catch(() => {}); }, 60_000); return () => window.clearInterval(timer); }, []);

  useEffect(() => {
    if (pathname !== '/auth/callback') return;
    const code = new URLSearchParams(window.location.search).get('code');
    if (!code) { notify('This confirmation link is invalid or expired. Please request a new one.'); router.push('/login'); return; }
    void exchangeCallbackCode(code).then(async (session) => { if (session.user?.email) setAccountEmail(session.user.email); if (session.user?.user_metadata?.username) setUsername(session.user.user_metadata.username); else await loadAccountUsername(session.access_token, setUsername); const referralCode = session.user?.user_metadata?.referral_code; if (referralCode) await fetch('/api/referrals/attribute', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ referralCode }) }).catch(() => {}); const next = new URLSearchParams(window.location.search).get('next'); router.push(next === '/reset-password' ? next : '/dashboard'); notify(next === '/reset-password' ? 'Reset your password to finish.' : 'Email confirmed. You are now signed in.'); }).catch((error) => { notify(error instanceof Error ? error.message : 'Sign-in link could not be verified.'); router.push('/login'); });
  }, [pathname, router]);

  useEffect(() => {
    const candidate = new URLSearchParams(window.location.search).get('ref')?.trim().toUpperCase() ?? '';
    if (/^EARN[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(candidate)) setLinkedReferralCode(candidate);
  }, []);

  useEffect(() => {
    if (!accountLoaded) return;
    localStorage.setItem('aiearn-demo-profile', JSON.stringify({ username }));
  }, [accountLoaded, username]);

  const recordChat = () => {
    const prompt = chatInput.trim();
    if (!prompt) return;
    if (limitReached) { notify('Daily chat limit reached. Resets at 00:00 UTC.'); return; }
    if (chat.isGenerating) return;
    setChatInput('');
    void chat.sendMessage(prompt, entitlements.dailyChatLimit);
  };

  const copy = (value: string) => { void navigator.clipboard?.writeText(value); notify('Copied to clipboard'); };
  if (auth) return <AuthPage path={pathname} goto={goto} setUsername={setUsername} setAccountEmail={setAccountEmail} notify={notify} showPass={showPass} setShowPass={setShowPass} linkedReferralCode={linkedReferralCode}/>;

  const managementPath = pathname.startsWith('/admin') || pathname.startsWith('/moderator');
  if (pathname === '/maintenance') return <main className="maintenance-screen"><section className="auth-card"><div className="auth-logo"><Brand/></div><span className="status">Maintenance</span><h1>We’ll be back soon</h1><p className="auth-sub">{maintenanceMessage}</p></section></main>;
  const bootstrap = async () => {
    const token = getAccessToken();
    const response = await fetch('/api/admin/access', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.code || 'Primary administrator bootstrap failed');
    setManagementRole('super_admin'); setBootstrapAvailable(false);
  };
  const managementLinks = managementRole === 'super_admin'
    ? [['Overview', '/admin'], ['Users', '/admin/users'], ['Team Management', '/admin/team'], ['Subscriptions', '/admin/subscriptions'], ['Manual rewards', '/admin/rewards'], ['Withdrawals', '/admin/withdrawals'], ['Payments', '/admin/payments'], ['Notifications', '/admin/notifications'], ['Maintenance', '/admin/maintenance']]
    : managementRole === 'moderator'
      ? [['Operations Overview', '/moderator'], ['Users', '/moderator/users'], ['Withdrawals', '/moderator/withdrawals'], ['Payments', '/moderator/payments']]
      : [];
  return <div className="shell"><aside className="sidebar"><Brand/><nav className="nav">{managementPath ? <>{managementLinks.map(([label, href]) => <Link key={href} href={href} className={pathname === href ? 'active' : ''}><ShieldCheck/>{label}</Link>)}<Link href="/dashboard"><Home/>Back to AI EARN</Link></> : <>{routes.map((item) => <Link key={item.href} href={item.href} className={pathname === item.href ? 'active' : ''}>{iconMap[item.icon]}{item.label}</Link>)}{managementRole === 'super_admin' && <Link href="/admin"><ShieldCheck/>Admin Panel</Link>}{managementRole === 'moderator' && <Link href="/moderator"><ShieldCheck/>Moderator Panel</Link>}{bootstrapAvailable && <Link href="/admin"><ShieldCheck/>Initialize Admin</Link>}</>}</nav><div className="side-bottom">{!managementPath && <div className="side-note"><b>Active subscriptions: {entitlements.activeSubscriptionCount} active</b>{entitlements.eligibleDiamondsPerChat} {entitlements.eligibleDiamondsPerChat === 1 ? 'diamond' : 'diamonds'} per eligible chat.<Link className="subtle-link" href="/premium" style={{ display: 'block', marginTop: 8 }}>Compare plans <ChevronRight size={13}/></Link></div>}<button className="nav" style={{ display: 'flex', width: '100%' }} onClick={() => { void logout().finally(() => { setAccountEmail(''); goto('/login'); }); }}><Settings/>Log out</button></div></aside>
    <main className="main"><header className="topbar"><h1>{title}</h1><div className="top-actions"><NotificationBell/><span className="userlabel">@{username}</span><button type="button" className="avatar topbar-profile-button" aria-label="Open your profile" title="Open your profile" onClick={() => goto('/settings')}><UserRound size={18}/></button></div></header>
      <div className="content">
        {managementPath && <ManagementPage path={pathname} role={managementRole} bootstrapAvailable={bootstrapAvailable && pathname === '/admin'} onBootstrap={bootstrap}/>}
        {(pathname === '/dashboard' || pathname === '/') && <Dashboard username={username} entitlements={entitlements} diamonds={diamonds} diamondBalanceLoaded={diamondBalanceLoaded} diamondBalanceUnavailable={diamondBalanceUnavailable} todayEarned={todayEarned} dailyChats={dailyChats} remainingChats={remainingChats} input={chatInput} setInput={setChatInput} send={recordChat} goto={goto} activity={activity} chat={chat}/>}
        {pathname === '/chat' && <Chat chat={chat} diamonds={diamonds} dailyChats={dailyChats} input={chatInput} setInput={setChatInput} send={recordChat} entitlements={entitlements} remainingChats={remainingChats} limitReached={limitReached} history={mobileHistory} setHistory={setMobileHistory} notify={notify} goto={goto}/>}
        {pathname === '/deposit' && <Deposit plans={plans} plansAvailable={plansAvailable} plansLoading={plansLoading} plansError={plansError} retryPlans={loadPlans} selectedPlan={selectedPlan} setSelectedPlan={setSelectedPlan} status={depositStatus} setStatus={setDepositStatus} notify={notify} copy={copy} goto={goto}/>}
        {pathname === '/withdraw' && <WithdrawalPage/>}
        {pathname === '/premium' && <MembershipPage plans={plans} promotions={promotions} diamondsPerUsdc={diamondsPerUsdc} plansAvailable={plansAvailable} plansLoading={plansLoading} plansError={plansError} retryPlans={loadPlans} entitlements={entitlements} setSelectedPlan={setSelectedPlan} goto={goto}/>}
        {pathname === '/rewards' && <Rewards diamonds={diamonds} diamondBalanceLoaded={diamondBalanceLoaded} diamondBalanceUnavailable={diamondBalanceUnavailable} todayEarned={todayEarned} activity={activity} goto={goto}/>}
        {pathname === '/referrals' && <ReferralPage accessToken={typeof window !== 'undefined' ? getAccessToken() ?? undefined : undefined}/>}
        {pathname === '/leaderboard' && <><div className="mobile-shortcuts ranks-shortcut"><Button kind="primary" onClick={() => goto('/rewards')}><Diamond size={17}/> Diamond rewards</Button></div><LeaderboardPage/></>}
        {pathname === '/settings' && <><SettingsPage username={username} email={accountEmail} setUsername={setUsername} wallet={wallet} setWallet={setWallet} notify={notify} accessToken={typeof window !== 'undefined' ? getAccessToken() : null} managementRole={managementRole} goto={goto}/><PayoutVisibilitySetting accessToken={typeof window !== 'undefined' ? getAccessToken() : null} notify={notify}/></>}
        {!managementPath && !['/dashboard', '/', '/chat', '/deposit', '/withdraw', '/premium', '/rewards', '/referrals', '/leaderboard', '/settings'].includes(pathname) && <Dashboard username={username} entitlements={entitlements} diamonds={diamonds} diamondBalanceLoaded={diamondBalanceLoaded} diamondBalanceUnavailable={diamondBalanceUnavailable} todayEarned={todayEarned} dailyChats={dailyChats} remainingChats={remainingChats} input={chatInput} setInput={setChatInput} send={recordChat} goto={goto} activity={activity} chat={chat}/>}
      </div>
    </main>{!managementPath && <MobileNav pathname={pathname} managementRole={managementRole} />}{toast && <div className="toast" role="status">{toast}</div>}
  </div>;
}

function MobileNav({ pathname, managementRole }: { pathname: string; managementRole: 'super_admin' | 'moderator' | null }) { const items = [['Home', '/dashboard', Home], ['Chat', '/chat', MessageCircle], ['Wallet', '/deposit', Wallet], ['Plans', '/premium', Crown], ['Ranks', '/leaderboard', Trophy], ['Settings', '/settings', Settings]] as Array<[string, string, typeof Home]>; if (managementRole) items.push([managementRole === 'super_admin' ? 'Admin' : 'Moderator', managementRole === 'super_admin' ? '/admin' : '/moderator', ShieldCheck]); return <nav className={`mobile-nav ${managementRole ? 'mobile-nav-staff' : ''}`}>{items.map(([label, href, Icon]) => <Link key={href} href={href} className={pathname === href ? 'active' : ''}><Icon/>{label}</Link>)}</nav>; }

function Dashboard({ username, entitlements, diamonds, diamondBalanceLoaded, diamondBalanceUnavailable, todayEarned, dailyChats, remainingChats, input, setInput, send, goto, activity, chat }: { username: string; entitlements: EntitlementSummary; diamonds: number; diamondBalanceLoaded: boolean; diamondBalanceUnavailable: boolean; todayEarned: number; dailyChats: number; remainingChats: number; input: string; setInput: (s: string) => void; send: () => void; goto: (s: string) => void; activity: Activity[]; chat: ReturnType<typeof useDailyChat> }) {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setClock(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
  const nextUtcReset = new Date(clock);
  nextUtcReset.setUTCHours(24, 0, 0, 0);
  const resetMinutes = Math.max(0, Math.ceil((nextUtcReset.getTime() - clock) / 60_000));
  const resetCountdown = `${Math.floor(resetMinutes / 60)}h ${resetMinutes % 60}m`;
  const sendDisabled = chat.isGenerating || dailyChats >= entitlements.dailyChatLimit;
  return <><section className="welcome"><div><p className="eyebrow">Your AI EARN account</p><h2>Welcome back, @{username}</h2><p>Chat with AI and collect diamonds for eligible replies.</p></div><Button kind="primary" onClick={() => goto('/chat')}><MessageCircle size={17}/> Open full chat</Button></section>
    <div className="grid2"><div className="card balance"><div className="card-label"><span>Total Diamond Balance</span><Diamond/></div><div className="big-number">{diamondBalanceLoaded ? diamonds.toLocaleString() : '—'} <span style={{ color: '#a77e00' }}>◆</span></div><div className="card-foot">Includes admin gifts and diamonds reserved for a pending withdrawal; it decreases when a withdrawal is completed.{diamondBalanceUnavailable ? ' Balance refresh failed; retrying automatically.' : ''}</div></div><div className="card"><div className="card-label"><span>Diamonds Earned Today</span><Diamond/></div><div className="big-number">+{todayEarned.toLocaleString()}</div><div className="card-foot">Confirmed diamonds credited today · {entitlements.isFreeFallback ? 'Free plan' : `${entitlements.activeSubscriptionCount} active subscriptions`}</div><div className="progress"><span style={{ width: `${Math.min(100, (dailyChats / entitlements.dailyChatLimit) * 100)}%` }}/></div><div className="card-foot" style={{ marginTop: 8 }}>Chats today: {dailyChats} / {entitlements.dailyChatLimit} · <b>{remainingChats} remaining</b></div><div className="card-foot" style={{ marginTop: 5 }}>Daily chat limit resets at 00:00 UTC · in {resetCountdown}</div></div></div>
    <div className="three"><div className="mini-card"><small>Active subscriptions</small><b>{entitlements.activeSubscriptionCount} active</b></div><div className="mini-card"><small>Combined daily chats</small><b>{entitlements.dailyChatLimit}</b></div><div className="mini-card"><small>Diamond earning limit today</small><b>{entitlements.dailyDiamondPotential.toLocaleString()} ◆ max</b><small>Calculated from your active plan reward rates and remaining plan capacity</small></div></div>
    <div className="actions"><Button kind="primary" onClick={() => goto('/deposit')}><ArrowDownToLine/> Subscribe with USDC</Button><Button onClick={() => goto('/withdraw')}><ArrowUpRight/> Diamond wallet</Button></div>
    <div className="section-row"><h3 className="section-title">AI Chat</h3><Link href="/chat" className="subtle-link">View Full Chat <ChevronRight size={14}/></Link></div><div className="card chat-card"><div className="assistant-head"><div className="assistant-icon"><Sparkles/></div><div><strong>AI EARN Assistant</strong><small>AI EARN chat · daily history resets at 00:00 UTC</small></div><span style={{ marginLeft: 'auto' }}><Badge>{entitlements.eligibleDiamondsPerChat} ◆ / eligible chat</Badge></span></div><div className="dashboard-chat-preview">{chat.latestTwo.length ? chat.latestTwo.map((message) => <div key={message.id} className={`preview-line ${message.role === 'user' ? 'from-user' : ''}`}><strong>{message.role === 'user' ? 'You' : 'AI EARN'}</strong><span>{message.content || (message.status === 'streaming' ? 'Thinking…' : 'Waiting for response…')}</span></div>) : <div className="bubble">Start a conversation. Your latest two messages will appear here.</div>}</div>{chat.error && <div className="error" role="alert" style={{ marginBottom: 10 }}>{chat.error} <Link href="/chat" className="subtle-link">Open full chat to retry</Link></div>}<div className="chat-input"><input className="input" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') send(); }} placeholder={sendDisabled ? 'Chat unavailable while generating or at daily limit' : 'Message AI EARN...'} disabled={sendDisabled}/><button className="send" onClick={send} aria-label="Send message" disabled={sendDisabled || !input.trim()}><Send size={17}/></button></div></div>
    <div className="section-row"><h3 className="section-title">Recent diamond activity</h3><Link href="/rewards" className="subtle-link">View rewards <ChevronRight size={14}/></Link></div><DailyActivityTable activity={activity}/><p className="footer-note">Chat history is saved to your AI EARN account. Confirmed diamond activity is recorded in your account wallet.</p>
  </>;
}

function Chat({ chat, diamonds, dailyChats, input, setInput, send, entitlements, remainingChats, limitReached, history, setHistory, notify, goto }: { chat: ReturnType<typeof useDailyChat>; diamonds: number; dailyChats: number; input: string; setInput: (s: string) => void; send: () => void; entitlements: EntitlementSummary; remainingChats: number; limitReached: boolean; history: boolean; setHistory: (s: boolean) => void; notify: (s: string) => void; goto: (s: string) => void }) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat.activeMessages]);
  const copyResponse = (content: string) => { void navigator.clipboard?.writeText(content); notify('Response copied'); };
  const activeSource = chat.conversations.find((conversation) => conversation.id === chat.activeConversationId)?.source;
  return <><div className="pagehead"><h2>AI Chat</h2><p>Your saved conversations from the last 30 days. Daily chat quota resets at 00:00 UTC.</p></div><div className="chat-layout"><aside className={`history ${history ? 'mobile-open' : ''}`}><Button kind="primary" className="btn-wide" onClick={() => { chat.newChat(); setInput(''); setHistory(false); }}><Plus size={16}/> New chat</Button><p className="eyebrow" style={{ padding: '4px 10px' }}>SAVED CHATS · 30 DAYS</p>{chat.conversations.length ? chat.conversations.map((conversation) => <div key={conversation.id} className={`history-entry ${chat.activeConversationId === conversation.id ? 'selected' : ''}`}><div className="history-entry-copy"><button className="history-item" onClick={() => { chat.selectConversation(conversation.id); setHistory(false); }}>{conversation.title}</button><small>{conversation.utcDate} UTC{conversation.source === 'legacy' ? ' · Imported browser history (unverified)' : conversation.source === 'unverified' || !conversation.source ? ' · History unverified' : ''}</small></div><button className="history-delete" aria-label={`Delete ${conversation.title}`} onClick={() => { if (window.confirm('Delete this conversation from your AI EARN account?')) void chat.deleteConversation(conversation.id); }}><X size={14}/></button></div>) : <div className="help" style={{ padding: 10 }}>No saved conversations yet.</div>}<div className="notice" style={{ marginTop: 20 }}>Chat history is saved to your AI EARN account. Imported browser chats and records without server proof are marked unverified. Only the most recent 30 days are kept.</div></aside><section className="conversation"><div style={{ borderBottom: '1px solid #eee', padding: '15px 18px', display: 'flex', alignItems: 'center', gap: 9 }}><button className="iconbtn mobile-history-toggle" onClick={() => setHistory(!history)} aria-label="Conversation history"><Menu size={17}/></button><div className="assistant-icon" style={{ height: 32, width: 32 }}><Sparkles size={16}/></div><b style={{ fontSize: 14 }}>AI EARN Assistant</b><span style={{ marginLeft: 'auto' }}><Badge>{activeSource === 'legacy' ? 'Imported browser history · unverified' : activeSource === 'unverified' || !activeSource && chat.activeConversationId ? 'History unverified' : activeSource === 'draft' ? 'Saving chat…' : 'AI EARN · response verified'}</Badge></span></div><div className="chat-quota"><span><b>Diamond balance:</b> {diamonds.toLocaleString()} ◆</span><span><b>Chats Today:</b> {dailyChats} / {entitlements.dailyChatLimit}</span><span><b>Remaining Chats:</b> {remainingChats}</span><span><b>Diamonds per eligible reply:</b> {entitlements.eligibleDiamondsPerChat} ◆</span><span><b>Diamond earning limit today:</b> {entitlements.dailyDiamondPotential.toLocaleString()} ◆</span><span><b>Active plans:</b> {entitlements.activeSubscriptionCount} active</span></div><div className="messages">{chat.activeMessages.length ? chat.activeMessages.map((message) => <div key={message.id} className={`message ${message.role === 'user' ? 'user' : ''}`}><small>{message.role === 'user' ? 'You' : 'AI EARN Assistant'} · {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>{message.content || (message.status === 'streaming' ? <span className="typing-indicator">Thinking<span>…</span></span> : '')}{message.status === 'failed' && <div className="message-error">Response failed. {(activeSource === 'verified' || activeSource === 'draft') && message.role === 'user' && <button onClick={() => void chat.retryMessage(message.id, entitlements.dailyChatLimit)}>Retry</button>}</div>}{message.status === 'stopped' && <div className="message-error">Generation stopped. {(activeSource === 'verified' || activeSource === 'draft') && message.role === 'user' && <button onClick={() => void chat.retryMessage(message.id, entitlements.dailyChatLimit)}>Retry</button>}</div>}{message.role === 'assistant' && message.content && <button className="message-copy" onClick={() => copyResponse(message.content)} aria-label="Copy response"><Copy size={14}/> Copy</button>}</div>) : <div className="chat-empty"><div className="assistant-icon"><Sparkles/></div><h3>Start a new conversation</h3><p>Ask anything to begin your daily chat with AI EARN.</p></div>}{chat.error && <div className="notice" role="alert">{chat.error}</div>}{limitReached && <div className="notice"><b>Daily chat limit reached.</b> Your quota resets at 00:00 UTC.<div style={{ marginTop: 10 }}><Button kind="primary" onClick={() => goto('/premium')}>Upgrade plan <ChevronRight size={15}/></Button></div></div>}<div ref={endRef}/></div><div className="composer"><textarea className="input" rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} placeholder={limitReached ? 'Daily chat limit reached' : 'Ask anything...'} disabled={limitReached || chat.isGenerating}/>{chat.isGenerating ? <button className="send stop-send" onClick={chat.stopGeneration} aria-label="Stop generation"><X size={18}/></button> : <button className="send" onClick={send} aria-label="Send" disabled={limitReached || !input.trim()}><Send size={18}/></button>}</div></section></div><p className="footer-note">Only a successfully completed, server-verified eligible reply can mint diamonds.</p></>;
}

function ActivityTable({ activity }: { activity: Activity[] }) { return <div className="tablewrap"><table className="table"><thead><tr><th>Activity</th><th>Date (UTC)</th><th>Diamonds</th><th>Status</th></tr></thead><tbody>{activity.length ? activity.map((item) => <tr key={item.id}><td>{item.type}</td><td>{item.when}</td><td>+{item.diamonds} ◆</td><td><Badge>{item.status}</Badge></td></tr>) : <tr><td colSpan={4} style={{ color: '#888' }}>No diamond activity yet. Complete an eligible chat to see an activity event.</td></tr>}</tbody></table></div>; }
function DailyActivityTable({ activity }: { activity: Activity[] }) {
  const totals = new Map<string, number>();
  for (const item of activity) totals.set(item.date, (totals.get(item.date) ?? 0) + item.diamonds);
  const recentDays = Array.from({ length: 5 }, (_, index) => {
    const day = new Date();
    day.setUTCDate(day.getUTCDate() - index);
    return utcDay(day);
  });
  const olderDays = [...totals.keys()].filter((day) => !recentDays.includes(day)).sort((a, b) => b.localeCompare(a));
  const days = [...recentDays, ...olderDays];
  return <div className="tablewrap" style={{ maxHeight: 320 }}><table className="table"><thead><tr><th>Date (UTC)</th><th>Diamonds acquired</th></tr></thead><tbody>{days.map((day) => <tr key={day}><td>{new Date(`${day}T00:00:00.000Z`).toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })}</td><td>+{(totals.get(day) ?? 0).toLocaleString()} ◆</td></tr>)}</tbody></table></div>;
}

function MembershipPage({ plans, promotions, diamondsPerUsdc, plansAvailable, plansLoading, plansError, retryPlans, entitlements, setSelectedPlan, goto }: { plans: MembershipPlan[]; promotions: PublicSubscriptionPromotion[]; diamondsPerUsdc: number; plansAvailable: boolean; plansLoading: boolean; plansError: string; retryPlans: () => Promise<void>; entitlements: EntitlementSummary; setSelectedPlan: (id: PlanId) => void; goto: (s: string) => void }) {
  const activePlanIds = new Set(entitlements.activeSubscriptions.map((subscription) => subscription.planId));
  if (plansLoading) return <><div className="pagehead"><h2>Membership plans</h2><p>Different paid plans can be active together. Their chat allowances and eligible reward rates stack.</p></div><div className="notice" role="status">Loading membership plans…</div></>;
  if (!plansAvailable) return <><div className="pagehead"><h2>Membership plans</h2><p>Different paid plans can be active together. Their chat allowances and eligible reward rates stack.</p></div><div className="notice" role="alert">{plansError.startsWith('PLAN_CATALOG_CONFIGURATION_MISSING') ? 'Membership plans are temporarily unavailable while service configuration is updated.' : plansError ? 'Plan details could not be loaded.' : 'Plan details are unavailable right now.'}{plansError && <small className="help" style={{ display: 'block', marginTop: 8 }}>Reference: {plansError}</small>}<div className="actions" style={{ marginTop: 12 }}><Button onClick={() => void retryPlans()}>Try again</Button></div></div></>;
  return <><div className="pagehead"><h2>Membership plans</h2><p>Different paid plans can be active together. Each paid plan lasts exactly 30 days. Rewards are estimates, not guaranteed returns.</p></div>{!plansAvailable ? <div className="notice">Plan details are unavailable right now. Please reload shortly.</div> : <><div className="three"><div className="mini-card"><small>Active subscriptions</small><b>{entitlements.activeSubscriptionCount} active</b></div><div className="mini-card"><small>Combined daily chats</small><b>{entitlements.dailyChatLimit}</b></div><div className="mini-card"><small>Eligible diamonds / chat</small><b>{entitlements.eligibleDiamondsPerChat} ◆</b></div></div><div className="plan-grid" style={{ marginTop: 20 }}>{plans.map((item) => { const current = item.id === 'free' ? entitlements.isFreeFallback : activePlanIds.has(item.id as Exclude<PlanId, 'free'>); const popular = item.id === 'pro'; const offer = promotions.find((promotion) => promotion.planId === item.id); const discountCents = !offer ? 0 : offer.discountType === 'percentage' ? Math.floor(item.monthlyPriceUsdc * 100 * offer.discountValue / 100) : Math.round(offer.discountValue * 100); const sale = item.monthlyPriceUsdc * 100 - discountCents; const gross = item.monthlyDiamondCap / diamondsPerUsdc; const roi = item.monthlyPriceUsdc > 0 ? Math.round((gross - item.monthlyPriceUsdc) / item.monthlyPriceUsdc * 100) : null; return <article key={item.id} className={`card plan ${popular ? 'featured' : ''}`}>{popular && <span className="badge">POPULAR</span>}<div className="card-label"><span>{item.name.toUpperCase()}</span>{current && <Badge good>{item.id === 'free' ? 'Active fallback' : 'Active'}</Badge>}{offer && <Badge>{offer.discountType === 'percentage' ? `${offer.discountValue}% OFF` : `$${offer.discountValue} OFF`}</Badge>}{!item.enabled && <Badge>Unavailable</Badge>}</div><h3 style={{ font: '800 25px Manrope', margin: '13px 0 0' }}>{item.name}</h3><p className="plan-price">{offer ? <><s>${item.monthlyPriceUsdc}</s> <b>${(sale / 100).toFixed(2)}</b></> : item.monthlyPriceUsdc === 0 ? '$0' : `$${item.monthlyPriceUsdc}`} <small>{item.monthlyPriceUsdc === 0 ? 'Free access' : 'USDC / 30 days'}</small></p>{offer && <small className="help">{offer.bannerText || offer.name} · ends {new Date(offer.endAt).toLocaleDateString()}</small>}<hr className="divider"/><div className="plan-stat"><span>Diamonds / eligible chat</span><b>{item.diamondsPerEligibleChat} ◆</b></div><div className="plan-stat"><span>Rewarded chats / day</span><b>{item.maxChatsPerUtcDay}</b></div><div className="plan-stat"><span>Maximum diamonds / day</span><b>{item.maxChatsPerUtcDay * item.diamondsPerEligibleChat} ◆</b></div><div className="plan-stat"><span>Maximum diamonds / 30 days</span><b>{item.monthlyDiamondCap.toLocaleString()} ◆</b></div><div className="plan-stat"><span>Gross reward value · {diamondsPerUsdc} ◆ / USD</span><b>${gross.toFixed(2)}</b></div><div className="plan-stat"><span>Baseline gross ROI</span><b>{roi === null ? 'N/A' : `${roi}%`}</b></div>{offer && item.monthlyPriceUsdc > 0 && <div className="plan-stat"><span>Gross ROI at promo price</span><b>{Math.round((gross - sale / 100) / (sale / 100) * 100)}%</b></div>}{current ? <Button className="btn-wide" disabled>{item.id === 'free' ? 'Current access' : 'Already active'}</Button> : item.monthlyPriceUsdc === 0 || !item.enabled ? <Button className="btn-wide" disabled>{item.enabled ? 'Free fallback' : 'Unavailable'}</Button> : <Button kind={popular ? 'primary' : 'default'} className="btn-wide" onClick={() => { setSelectedPlan(item.id); goto('/deposit'); }}>Add subscription</Button>}</article>; })}</div><div className="card" style={{ marginTop: 20 }}><h3 className="section-title">Active subscription details</h3>{entitlements.activeSubscriptions.length ? <div className="subscription-list">{entitlements.activeSubscriptions.map((subscription) => <div className="subscription-row" key={subscription.id}><div><b>{subscription.planName}</b><span>{subscription.diamondsPerEligibleChat} ◆ per eligible chat</span></div><div><small>Remaining capacity</small><b>{subscription.remainingDiamondCapacity.toLocaleString()} ◆</b></div><div><small>Expires</small><b>{new Date(subscription.expiresAt).toLocaleDateString()}</b></div></div>)}</div> : <div className="notice" style={{ marginTop: 15 }}>No paid subscription is active. The Free fallback currently provides {entitlements.dailyChatLimit} chats per day and {entitlements.eligibleDiamondsPerChat} diamond per eligible chat.</div>}</div><div className="notice" style={{ marginTop: 18 }}>Discounts change only the purchase price. Chat limits and reward caps stay the same. Each active paid plan has its own 30-day cap. Stacked paid plans can reward one eligible chat under each active plan; Free rewards do not stack with paid plans.</div></>}</>;
}

function Deposit({ plans, plansAvailable, plansLoading, plansError, retryPlans, selectedPlan, setSelectedPlan, status, setStatus, notify, copy, goto }: { plans: MembershipPlan[]; plansAvailable: boolean; plansLoading: boolean; plansError: string; retryPlans: () => Promise<void>; selectedPlan: PlanId; setSelectedPlan: (id: PlanId) => void; status: string; setStatus: (s: string) => void; notify: (s: string) => void; copy: (s: string) => void; goto: (path: string) => void }) {
  const [intent, setIntent] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [txSignature, setTxSignature] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const paidPlans = plans.filter((item) => item.enabled && item.monthlyPriceUsdc > 0);
  const chosen = paidPlans.find((item) => item.id === selectedPlan) ?? paidPlans[0] ?? null;
  useEffect(() => {
    const id = typeof intent?.id === 'string' ? intent.id : '';
    if (!id) return;
    const refresh = async () => {
      const token = getAccessToken(); if (!token) return;
      const response = await fetch(`/api/payments/${id}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const data = await response.json(); if (response.ok && data.intent) setIntent(data.intent);
    };
    const timer = window.setInterval(() => void refresh(), 10000);
    void refresh(); return () => window.clearInterval(timer);
  }, [intent?.id]);
  const createRequest = async () => {
    const token = getAccessToken(); if (!token) { setStatus('Sign in before requesting a payment address.'); return; }
    setBusy(true); setStatus('');
    try {
      if (!chosen) throw new Error('PLAN_CATALOG_UNAVAILABLE');
      const response = await fetch('/api/payments/create-intent', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ planId: chosen.id, promoCode: promoCode.trim() || undefined, idempotencyKey: crypto.randomUUID() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.code || 'PAYMENT_REQUEST_FAILED');
      setIntent(data.intent); notify('Payment request created. Send the exact USDC amount shown.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Payment request could not be created.'); }
    finally { setBusy(false); }
  };
  const submitForReview = async () => {
    const token = getAccessToken(); const id = typeof intent?.id === 'string' ? intent.id : '';
    if (!token || !id || !txSignature.trim()) { setStatus('Enter the transaction signature from your wallet.'); return; }
    setBusy(true); setStatus('');
    try {
      const response = await fetch(`/api/payments/${id}/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ signature: txSignature.trim() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.code || 'PAYMENT_REVIEW_SUBMISSION_FAILED');
      setTxSignature(''); setStatus(data.status === 'approved' ? 'Exact payment verified. Your plan is active.' : 'Submitted for administrator review. Our target is to review it within 24 hours.');
      const refreshed = await fetch(`/api/payments/${id}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const current = await refreshed.json(); if (refreshed.ok && current.intent) setIntent(current.intent);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not submit payment for review.'); }
    finally { setBusy(false); }
  };
  const baseUnits = typeof intent?.amount_usdc_base_units === 'string' ? BigInt(intent.amount_usdc_base_units) : null;
  const amount = baseUnits === null ? null : `${baseUnits / 1_000_000n}.${String(baseUnits % 1_000_000n).padStart(6,'0')}`;
  const paymentStatus = String(intent?.status || '');
  if (plansLoading) return <><div className="pagehead"><h2>Subscribe with USDC</h2><p>Pay the exact quoted amount for automatic plan activation.</p></div><div className="notice" role="status">Loading subscription plan settings…</div></>;
  if (!plansAvailable) return <><div className="pagehead"><h2>Subscribe with USDC</h2><p>Pay the exact quoted amount for automatic plan activation.</p></div><div className="notice" role="alert">{plansError.startsWith('PLAN_CATALOG_CONFIGURATION_MISSING') ? 'Subscription payments are temporarily unavailable while service configuration is updated.' : plansError ? 'Subscription plan settings could not be loaded.' : 'Subscription plan settings are unavailable.'}{plansError && <small className="help" style={{ display: 'block', marginTop: 8 }}>Reference: {plansError}</small>}<div className="actions" style={{ marginTop: 12 }}><Button onClick={() => void retryPlans()}>Try again</Button></div></div></>;
  return <><div className="pagehead"><h2>Subscribe with USDC</h2><p>Pay the exact server verified quote for automatic plan activation.</p></div><div className="mobile-shortcuts mobile-wallet-shortcut"><div><b>Wallet</b><span>Your wallet actions are here.</span></div><Button onClick={() => goto('/withdraw')}><ArrowUpRight size={16}/> Withdraw diamonds</Button></div>{!plansAvailable || !chosen ? <div className="notice">Subscription plan settings are unavailable. Try again shortly.</div> : <div className="grid2"><section className="card form-card" style={{ maxWidth: 'none' }}><h3 className="section-title" style={{ marginBottom: 20 }}>Payment request</h3><div className="form"><div className="field"><label>Membership plan</label><select className="input" value={chosen.id} disabled={Boolean(intent)} onChange={(e) => setSelectedPlan(e.target.value as PlanId)}>{paidPlans.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.monthlyPriceUsdc} USDC / 30 days</option>)}</select></div><Field label="Regular plan price" value={`${chosen.monthlyPriceUsdc.toFixed(2)} USDC`} disabled/>{!intent && <Field label="Promotion code (optional)" value={promoCode} onChange={setPromoCode} placeholder="Enter a coupon code"/>}<Field label="Network" value="Solana mainnet-beta" disabled/>{intent ? <><div className="notice"><b>Regular price: ${(Number(intent.regular_price_usd_cents || chosen.monthlyPriceUsdc * 100)/100).toFixed(2)} USDC</b>{Number(intent.discount_amount_usd_cents || 0) > 0 && <><br/><b>Promotion discount: −${(Number(intent.discount_amount_usd_cents)/100).toFixed(2)} USDC</b><br/><b>Final subscription price: ${(Number(intent.final_price_usd_cents)/100).toFixed(2)} USDC</b></>}<br/><b>Send exactly {amount} USDC</b><br/>The unique fractional amount identifies your payment request. Send native USDC on Solana mainnet. A valid quote remains payable until its displayed expiry, even if the promotion ends first.</div><Field label="Receiving wallet" value={String(intent.receiving_wallet || '')} disabled/><Field label="Receiving USDC token account" value={String(intent.receiving_token_account || '')} disabled/><div className="section-row"><Badge good={paymentStatus === 'approved'}>{paymentStatus === 'approved' ? 'Plan active' : paymentStatus.replaceAll('_',' ')}</Badge><small>Expires {new Date(String(intent.expires_at)).toLocaleString()}</small></div>{paymentStatus !== 'approved' && <><Field label="Transaction signature for manual review" placeholder="Paste the transaction signature from your wallet" value={txSignature} onChange={setTxSignature} help="Needed only if the transfer amount differs or automatic detection does not update your request."/><Button disabled={busy || !txSignature.trim()} onClick={() => void submitForReview()}>{busy ? 'Verifying…' : 'Submit transfer for review'}</Button></>}<div className="actions"><Button onClick={() => copy(String(intent.receiving_wallet || ''))}>Copy wallet</Button><Button onClick={() => copy(String(amount || ''))}>Copy exact amount</Button><Button onClick={() => { setIntent(null); setTxSignature(''); setStatus(''); }}>New request</Button></div></> : <Button kind="primary" className="btn-wide" disabled={busy} onClick={() => void createRequest()}>{busy ? 'Creating verified quote…' : `Create ${chosen.name} payment request`}</Button>}{status && <div className="notice" role="status">{status}</div>}</div></section><div className="card"><h3 className="section-title">How deposit review works</h3><p className="help" style={{ lineHeight: 1.75 }}>Exact, verified payments activate the plan automatically after Solana finalizes the transfer. If the amount does not match, submit the transaction signature and an administrator will review it; the target is within 24 hours.</p><div className="notice">Only send native USDC on Solana mainnet to the address shown for your active request. Copy the exact amount to avoid delays.</div></div></div>}</>;
}

function Rewards({ diamonds, diamondBalanceLoaded, diamondBalanceUnavailable, todayEarned, activity, goto }: { diamonds: number; diamondBalanceLoaded: boolean; diamondBalanceUnavailable: boolean; todayEarned: number; activity: Activity[]; goto: (s: string) => void }) { const canRedeem = diamondBalanceLoaded && diamonds >= 100; return <><div className="pagehead"><h2>Diamond Rewards</h2><p>Your balance and activity are loaded from the account reward records.</p></div><div className="grid2"><div className="card balance"><div className="card-label">Total Diamond Balance <Diamond/></div><div className="big-number">{diamondBalanceLoaded ? diamonds.toLocaleString() : '—'} ◆</div><div className="card-foot">Includes admin gifts and reserved diamonds; completed withdrawals reduce this total.{diamondBalanceUnavailable ? ' Balance refresh failed; retrying automatically.' : ''}</div></div><div className="card"><div className="card-label">Today’s Diamonds <CalendarDays/></div><div className="big-number">+{todayEarned.toLocaleString()} ◆</div><div className="card-foot">Today’s confirmed activity, based on UTC.</div></div></div><div className="actions"><Button kind="primary" disabled={!canRedeem} onClick={() => goto('/withdraw')}><Gift/> {canRedeem ? 'Redeem diamonds' : 'Redeem diamonds (100+ required)'}</Button><Button onClick={() => goto('/chat')}><MessageCircle/> Start a chat</Button></div><div className="card" style={{ marginBottom: 22 }}><h3 className="section-title">When diamonds are credited</h3><p className="help" style={{ lineHeight: 1.8 }}>Only a completed chat response can earn chat diamonds. The server enforces daily chat limits, plan rates, and earning caps before crediting the wallet. Admin gifts are recorded with an administrator and reason. A verified plan payment activates plan benefits; it does not directly mint diamonds.</p><div className="notice">Chat earnings are capped by the active plan. Failed or repeated requests cannot credit the same chat twice.</div></div><div className="section-row"><h3 className="section-title">Diamond activity</h3></div><ActivityTable activity={activity}/></>; }

type ReferralDashboardData = {
  code: string | null;
  referralCount: number;
  limit: number | null;
  unlimited: boolean;
  remaining: number | null;
  newReferralsLocked: boolean;
  activeEarningReferrals: number;
  pendingFractionalUnits: string;
  creditedDiamonds: string;
  lifetimeCommissionFractionalUnits: string;
  referrals: Array<{ displayName: string; joinedAt: string; earningRecently: boolean; commissionFractionalUnits: string }>;
  settlements: Array<{ date: string; eligibleCommissionFractionalUnits: string; diamondsCredited: number; fractionalUnitsCarriedForward: number; status: string }>;
};
const formatReferralDiamonds = (units: string) => {
  try { const value = BigInt(units); return `${(value / 10n).toLocaleString()}.${value % 10n} ◆`; }
  catch { return '0.0 ◆'; }
};

function ReferralPage({ accessToken }: { accessToken?: string }) {
  const [data, setData] = useState<ReferralDashboardData | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/referrals', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
      const result = await response.json().catch(() => ({})) as ReferralDashboardData & { message?: string };
      if (!response.ok) throw new Error(result.message || 'Referral data could not be loaded.');
      setData(result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Referral data could not be loaded.'); }
    finally { setLoading(false); }
  }, [accessToken]);
  useEffect(() => { void load(); }, [load]);
  const copy = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(`${label} copied.`); }
    catch { setCopied('Could not access the clipboard. Select and copy the referral details manually.'); }
  };
  const referralLink = data?.code && typeof window !== 'undefined'
    ? `${window.location.origin}/register?ref=${encodeURIComponent(data.code)}` : '';
  const allowance = !data ? 'Loading…' : data.unlimited
    ? `${data.referralCount.toLocaleString()} joined · Unlimited`
    : `${data.referralCount.toLocaleString()} / ${data.limit ?? 0} used · ${data.remaining ?? 0} remaining`;

  return <><div className="pagehead"><h2>Refer friends</h2><p>Share your link and earn a 10% commission on your direct referrals’ eligible chat diamonds.</p></div>
    {!accessToken ? <div className="notice"><b>Sign in to view your referral details.</b> Your code, referral counts, and rewards are private to your account.</div> : error ? <div className="notice" role="alert"><b>Could not load referral information.</b> {error} <button className="subtle-link" onClick={() => void load()} disabled={loading}>Try again</button></div> : !data && <div className="notice" role="status">Loading your referral account…</div>}
    <div className="three"><div className="mini-card"><small>Total direct referrals</small><b>{data ? data.referralCount.toLocaleString() : '—'}</b><small>{data ? `${data.activeEarningReferrals} earned eligible chat diamonds in the last 30 days` : 'Your referral count'}</small></div><div className="mini-card"><small>Referral allowance</small><b>{data ? allowance : '—'}</b></div><div className="mini-card"><small>Pending commission</small><b>{data ? formatReferralDiamonds(data.pendingFractionalUnits) : '—'}</b><small>{data ? `${formatReferralDiamonds(data.lifetimeCommissionFractionalUnits)} lifetime · ${BigInt(data.creditedDiamonds).toLocaleString()} ◆ credited` : 'Rewards from eligible referral chats'}</small></div></div>
    <div className="grid2" style={{ marginTop: 18 }}><section className="card"><h3 className="section-title">Your referral code</h3><p className="help" style={{ lineHeight: 1.7 }}>Share your code or link. Attribution is recorded after a referred user verifies their account.</p><div className="wallet-placeholder">{data?.code ?? (loading ? 'Loading…' : 'Not available')}</div><div className="actions" style={{ marginTop: 14 }}><Button disabled={!data?.code} onClick={() => data?.code && void copy(data.code, 'Referral code')}><Copy size={15}/> Copy code</Button><Button kind="primary" disabled={!referralLink} onClick={() => referralLink && void copy(referralLink, 'Referral link')}><Copy size={15}/> Copy referral link</Button></div>{copied && <small className="help" role="status">{copied}</small>}{data?.newReferralsLocked && <div className="notice" style={{ marginTop: 12 }}>Your current referral allowance is full. Upgrade your active plan to increase the limit.</div>}</section><section className="card"><h3 className="section-title">Daily rewards</h3><p className="help" style={{ lineHeight: 1.7 }}>You earn 10% of eligible chat diamonds generated by direct referrals. The referred user keeps all of their chat diamonds. Fractional commissions carry forward and are credited as whole diamonds by the daily UTC settlement.</p><Badge>Daily distribution · 00:00 UTC, with hourly retries</Badge></section></div>
    <div className="card" style={{ marginTop: 18 }}><h3 className="section-title">Referral limits</h3><div className="plan-stat"><span>Free</span><b>5 direct referrals</b></div><div className="plan-stat"><span>Starter</span><b>20 direct referrals</b></div><div className="plan-stat"><span>Basic</span><b>50 direct referrals</b></div><div className="plan-stat"><span>Pro, Business, Elite</span><b>Unlimited</b></div><p className="help" style={{ marginTop: 12 }}>With multiple active plans, the highest active tier sets your limit. Existing relationships and eligible commissions remain after a plan expires.</p></div>
    <div className="section-row"><h3 className="section-title">Your direct referrals</h3></div><div className="tablewrap"><table className="table"><thead><tr><th>Referral</th><th>Joined</th><th>Recent eligible activity</th><th>Commission earned</th></tr></thead><tbody>{data?.referrals.length ? data.referrals.map((item, index) => <tr key={`${item.displayName}-${index}`}><td>{item.displayName}</td><td>{new Date(item.joinedAt).toLocaleDateString()}</td><td>{item.earningRecently ? 'Active · last 30 days' : 'No eligible chat in last 30 days'}</td><td>{formatReferralDiamonds(item.commissionFractionalUnits)}</td></tr>) : <tr><td colSpan={4}>{data ? 'No direct referrals yet. Share your link to get started.' : loading ? 'Loading referrals…' : 'Sign in to view referrals.'}</td></tr>}</tbody></table></div>
    <div className="section-row"><h3 className="section-title">Daily settlement history</h3></div><div className="tablewrap"><table className="table"><thead><tr><th>UTC date</th><th>Commission settled</th><th>Diamonds credited</th><th>Status</th></tr></thead><tbody>{data?.settlements.length ? data.settlements.map((item) => <tr key={item.date}><td>{item.date}</td><td>{formatReferralDiamonds(item.eligibleCommissionFractionalUnits)}</td><td>{Number(item.diamondsCredited).toLocaleString()} ◆</td><td><Badge good={item.status === 'complete'}>{item.status}</Badge></td></tr>) : <tr><td colSpan={4}>{data ? 'No daily settlements yet. Pending commission appears above.' : loading ? 'Loading settlement history…' : 'Sign in to view settlements.'}</td></tr>}</tbody></table></div>
  </>;
}

function SettingsPage({ username, email, setUsername, wallet, setWallet, notify, accessToken, managementRole, goto }: { username: string; email: string; setUsername: (s: string) => void; wallet: string; setWallet: (s: string) => void; notify: (s: string) => void; accessToken: string | null; managementRole: 'super_admin' | 'moderator' | null; goto: (path: string) => void }) {
  const [name, setName] = useState(username);
  const [productNotifications, setProductNotifications] = useState(true);
  const [emailUpdates, setEmailUpdates] = useState(true);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setSettingsLoaded(false);
    setSettingsError('');
    if (!accessToken) { setSettingsLoaded(true); return () => { active = false; }; }
    void fetch('/api/profile/settings', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { walletAddress?: string; productNotifications?: boolean; emailUpdates?: boolean; message?: string };
        if (!response.ok) throw new Error(data.message || 'Account settings could not be loaded.');
        if (!active) return;
        setWallet(data.walletAddress ?? '');
        setProductNotifications(data.productNotifications ?? true);
        setEmailUpdates(data.emailUpdates ?? true);
      })
      .catch((error) => { if (active) setSettingsError(error instanceof Error ? error.message : 'Account settings could not be loaded.'); })
      .finally(() => { if (active) setSettingsLoaded(true); });
    return () => { active = false; };
  }, [accessToken, setWallet]);

  const saveSettings = async (savedMessage: string) => {
    if (!accessToken) { notify('Sign in to save account settings.'); return; }
    if (!settingsLoaded) return;
    setSettingsBusy(true); setSettingsError('');
    try {
      const response = await fetch('/api/profile/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ walletAddress: wallet, productNotifications, emailUpdates }),
      });
      const data = await response.json().catch(() => ({})) as { walletAddress?: string; productNotifications?: boolean; emailUpdates?: boolean; message?: string };
      if (!response.ok) throw new Error(data.message || 'Account settings could not be saved.');
      setWallet(data.walletAddress ?? '');
      setProductNotifications(data.productNotifications ?? true);
      setEmailUpdates(data.emailUpdates ?? true);
      notify(savedMessage);
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : 'Account settings could not be saved.');
    } finally { setSettingsBusy(false); }
  };

  const savePassword = async () => {
    if (newPassword.length < 8) { notify('Use a password with at least 8 characters.'); return; }
    if (newPassword !== confirmPassword) { notify('Passwords do not match.'); return; }
    setPasswordBusy(true);
    try {
      await updatePassword(newPassword);
      setNewPassword(''); setConfirmPassword(''); setChangingPassword(false);
      notify('Password changed successfully.');
    } catch (error) { notify(error instanceof Error ? error.message : 'Password could not be changed.'); }
    finally { setPasswordBusy(false); }
  };

  return <><div className="pagehead"><h2>Settings</h2><p>Manage your profile and preferences.</p></div><div className="grid2">
    <section className="card form-card" style={{ maxWidth: 'none' }}><h3 className="section-title" style={{ marginBottom: 19 }}>Profile</h3><div className="form"><div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><div className="avatar" style={{ width: 54, height: 54 }}><UserRound/></div><div><b>@{username}</b><div className="help">Your AI EARN account</div></div></div><Field label="Username" value={name} onChange={setName} help="3–20 characters; letters, numbers, underscores."/><Field label="Email address" value={email} disabled help="Your email on the signed-in account."/><Button kind="primary" onClick={async () => { if (!/^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*$/.test(name) || name.length < 3 || name.length > 20) { notify('Use 3–20 letters or numbers, with single underscores between words.'); return; } if (!accessToken) { notify('Sign in to save your username.'); return; } try { const response = await fetch('/api/profile/username', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ username: name }) }); if (!response.ok) throw new Error(); setUsername(name); notify('Username saved.'); } catch { notify('Username unavailable or could not be saved.'); } }}>Save profile</Button><hr className="divider"/><h3 className="section-title">Security</h3><p className="help">Change your password for this account. You’ll stay signed in on this device.</p><Button disabled={!accessToken || passwordBusy} onClick={() => setChangingPassword((value) => !value)}>{changingPassword ? 'Cancel password change' : 'Change password'}</Button>{changingPassword && <><Field label="New password" type="password" value={newPassword} onChange={setNewPassword} help="Use at least 8 characters."/><Field label="Confirm new password" type="password" value={confirmPassword} onChange={setConfirmPassword}/><Button kind="primary" disabled={passwordBusy} onClick={() => void savePassword()}>{passwordBusy ? 'Saving…' : 'Update password'}</Button></>}</div></section>
    <section className="card mobile-shortcuts mobile-settings-shortcuts"><h3 className="section-title">Quick links</h3><Button onClick={() => goto('/referrals')}><Users size={16}/> Referrals</Button>{managementRole && <Button onClick={() => goto(managementRole === 'super_admin' ? '/admin' : '/moderator')}><ShieldCheck size={16}/>{managementRole === 'super_admin' ? 'Admin panel' : 'Moderator panel'}</Button>}<a className="btn" href="mailto:aiearnchat@gmail.com"><Send size={16}/> Email support</a></section>
    <section className="card mobile-shortcuts mobile-settings-shortcuts"><h3 className="section-title">Quick links</h3><Button onClick={() => goto('/referrals')}><Users size={16}/> Referrals</Button>{managementRole && <Button onClick={() => goto(managementRole === 'super_admin' ? '/admin' : '/moderator')}><ShieldCheck size={16}/>{managementRole === 'super_admin' ? 'Admin panel' : 'Moderator panel'}</Button>}<a className="btn" href="mailto:aiearnchat@gmail.com"><Send size={16}/> Email support</a></section>
    <section className="card form-card" style={{ maxWidth: 'none' }}><h3 className="section-title" style={{ marginBottom: 18 }}>Wallet</h3><div className="form"><Field label="Solana wallet address" placeholder="Add a wallet address" value={wallet} onChange={setWallet} help="Saved privately to your account. This does not connect or authorize a wallet."/><Button disabled={!settingsLoaded || settingsBusy || !accessToken || Boolean(settingsError)} onClick={() => void saveSettings('Wallet address saved to your account.')}>{settingsBusy ? 'Saving…' : 'Save wallet'}</Button></div><hr className="divider"/><h3 className="section-title">Preferences</h3><label className="checkrow" style={{ marginTop: 15 }}><input type="checkbox" checked={productNotifications} disabled={!settingsLoaded || settingsBusy || !accessToken} onChange={(event) => setProductNotifications(event.target.checked)}/> Product and reward notifications</label><label className="checkrow" style={{ marginTop: 12 }}><input type="checkbox" checked={emailUpdates} disabled={!settingsLoaded || settingsBusy || !accessToken} onChange={(event) => setEmailUpdates(event.target.checked)}/> Email updates</label><p className="help" style={{ marginTop: 10 }}>Preferences are saved to your account and follow you across devices. Email update delivery is not active yet.</p><hr className="divider"/><Button disabled={!settingsLoaded || settingsBusy || !accessToken || Boolean(settingsError)} onClick={() => void saveSettings('Preferences saved to your account.')}>{settingsBusy ? 'Saving…' : 'Save preferences'}</Button>{!accessToken && <small className="help">Sign in to manage account settings.</small>}{settingsError && <div className="notice" role="alert">{settingsError} Refresh the page before saving to avoid overwriting saved settings.</div>}</section>
  </div></>;
}

function PayoutVisibilitySetting({ accessToken, notify }: { accessToken: string | null; notify: (message: string) => void }) {
  const [enabled, setEnabled] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => { if (!accessToken) return; void fetch('/api/profile/payout-visibility', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(data => { if (data && typeof data.enabled === 'boolean') setEnabled(data.enabled); }); }, [accessToken]);
  const save = async (next: boolean) => { if (!accessToken) { notify('Sign in to change payout visibility.'); return; } setBusy(true); try { const response = await fetch('/api/profile/payout-visibility', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ enabled: next }) }); if (!response.ok) throw new Error(); setEnabled(next); notify(next ? 'Public payout visibility enabled.' : 'Your payouts are no longer public.'); } catch { notify('Could not save this privacy setting.'); } finally { setBusy(false); } };
  return <section className="card" style={{ marginTop: 18 }}><h3 className="section-title">Public payout privacy</h3><p className="help" style={{ margin: '10px 0 16px', lineHeight: 1.6 }}>Payouts stay private unless you opt in. A public event shows a masked username, amount, time, and an on-chain transaction link. Masking does not hide your wallet activity on Solana.</p><label className="checkrow"><input type="checkbox" checked={enabled} disabled={busy || !accessToken} onChange={e => void save(e.target.checked)}/> Allow my completed, verified USDC payouts to appear in the public feed</label>{!accessToken && <small className="help">Sign in to manage this setting.</small>}</section>;
}

function AuthPage({ path, goto, setUsername, setAccountEmail, notify, showPass, setShowPass, linkedReferralCode }: { path: string; goto: (s: string) => void; setUsername: (s: string) => void; setAccountEmail: (s: string) => void; notify: (s: string) => void; showPass: boolean; setShowPass: (s: boolean) => void; linkedReferralCode: string }) {
  const [username, setLocalUsername] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [confirm, setConfirm] = useState(''); const [terms, setTerms] = useState(false); const [showTerms, setShowTerms] = useState(false); const [rememberMe, setRememberMe] = useState(true); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null); const confirmInput = useRef<HTMLInputElement>(null);
  const [usernameAvailability, setUsernameAvailability] = useState('');
  const [referralCode, setReferralCode] = useState(linkedReferralCode);
  useEffect(() => { if (linkedReferralCode) setReferralCode(linkedReferralCode); }, [linkedReferralCode]);
  const register = path === '/register'; const forgot = path === '/forgot-password'; const verify = path === '/verify-email'; const callback = path === '/auth/callback'; const reset = path === '/reset-password';
  useEffect(() => { setTerms(false); }, [path]);
  useEffect(() => { if (!register || username.length < 3 || username.length > 20 || !/^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*$/.test(username) || !supabaseAuthConfigured()) { setUsernameAvailability(''); return; } setUsernameAvailability('Checking username…'); const timer = window.setTimeout(() => { void fetch(`/api/usernames/availability?username=${encodeURIComponent(username)}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(data => setUsernameAvailability(data ? (data.available ? 'Username available' : 'Username is already taken') : 'Username check unavailable')).catch(() => setUsernameAvailability('Username check unavailable')); }, 350); return () => window.clearTimeout(timer); }, [register, username]);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError('');
    const enteredPassword = passwordInput.current?.value ?? password;
    const enteredConfirm = confirmInput.current?.value ?? confirm;
    if (!supabaseAuthConfigured()) { setError('Supabase authentication is not configured. Add NEXT_PUBLIC_SUPABASE_URL and a public Supabase anon or publishable key, then restart the app.'); return; }
    if (reset) {
      if (enteredPassword.length < 8 || !/[A-Z]/.test(enteredPassword) || !/[a-z]/.test(enteredPassword) || !/[0-9]/.test(enteredPassword)) { setError('Use 8+ characters with uppercase, lowercase, and a number.'); return; }
      if (enteredPassword !== enteredConfirm) { setError('Passwords do not match. Re-enter both passwords, then try again.'); return; }
      setBusy(true); try { await updatePassword(enteredPassword); goto('/dashboard'); notify('Password updated successfully.'); } catch (e) { setError(e instanceof Error ? e.message : 'Password update failed.'); } finally { setBusy(false); } return;
    }
    if (!email.includes('@')) { setError('Enter a valid email address.'); return; }
    if (forgot) { setBusy(true); try { await requestPasswordReset(email); goto('/verify-email'); notify('If the account exists, password reset instructions have been sent.'); } catch (e) { setError(e instanceof Error ? e.message : 'Password reset could not be requested.'); } finally { setBusy(false); } return; }
    if (register) {
      if (!/^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*$/.test(username) || username.length < 3 || username.length > 20) { setError('Use 3–20 letters or numbers, with single underscores between words.'); return; }
      if (enteredPassword.length < 8 || !/[A-Z]/.test(enteredPassword) || !/[a-z]/.test(enteredPassword) || !/[0-9]/.test(enteredPassword)) { setError('Use 8+ characters with uppercase, lowercase, and a number.'); return; }
      if (enteredPassword !== enteredConfirm) { setError('Passwords do not match. Re-enter both passwords, then try again.'); return; } if (!terms) { setError('Please accept the Terms & Conditions before creating your account.'); return; }
      setBusy(true); try { const result = await registerEmail(email, enteredPassword, username, `${window.location.origin}/auth/callback`, referralCode); if (result.access_token) { setAccountEmail(email.trim()); setUsername(username); if (referralCode.trim()) await fetch('/api/referrals/attribute', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${result.access_token}` }, body: JSON.stringify({ referralCode }) }); goto('/dashboard'); notify('Account created and signed in.'); } else goto('/verify-email'); } catch (e) { setError(e instanceof Error ? e.message : 'Registration failed. Please retry.'); } finally { setBusy(false); } return;
    }
    if (!enteredPassword) { setError('Enter your password.'); return; }
    setBusy(true); try {
      const session = await loginEmail(email, enteredPassword, rememberMe);
      setAccountEmail(session.user?.email || email.trim());
      if (session.user?.user_metadata?.username) setUsername(session.user.user_metadata.username);
      else await loadAccountUsername(session.access_token, setUsername);
      goto('/dashboard');
      notify('Signed in successfully.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Login failed. Please retry.'); } finally { setBusy(false); }
  };
  return <main className="auth-screen"><section className="auth-card"><div className="auth-logo"><Brand/></div>{callback ? <><h1>Confirming your account</h1><p className="auth-sub">Verifying your secure sign-in link…</p><div className="notice">Keep this page open while confirmation completes.</div></> : verify ? <><h1>Check your inbox</h1><p className="auth-sub">If the address is valid, we sent you an email with your confirmation or password reset link.</p><div className="notice">Your account is not signed in until you complete the email link.</div><Button className="btn-wide" onClick={() => goto('/login')} style={{ marginTop: 18 }}>Return to log in</Button></> : <><h1>{reset ? 'Choose a new password' : forgot ? 'Reset your password' : register ? 'Create your account' : 'Welcome back'}</h1><p className="auth-sub">Chat with AI. Earn diamonds. Explore rewards.</p>{!forgot && <div className="tabs"><button className={register ? 'active' : ''} onClick={() => goto('/register')}>Sign Up</button><button className={!register ? 'active' : ''} onClick={() => goto('/login')}>Log In</button></div>}<form className="form" onSubmit={submit}>{register && <><Field label="Username" placeholder="Choose a username" value={username} onChange={setLocalUsername} help={usernameAvailability || '3–20 letters and numbers; single underscores allowed between words.'}/></>}{register && <Field label="Referral code (optional)" placeholder="Enter a friend’s code" value={referralCode} onChange={setReferralCode} help="Referral attribution will be saved after email confirmation."/>}{!reset && <Field label="Email address" placeholder="you@example.com" type="email" value={email} onChange={setEmail}/>}{!forgot && <div className="field"><label>Password</label><div style={{ position: 'relative' }}><input ref={passwordInput} className="input" style={{ paddingRight: 48 }} type={showPass ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={register || reset ? 'new-password' : 'current-password'} placeholder="Enter your password"/><button type="button" aria-label="Show or hide password" onClick={() => setShowPass(!showPass)} style={{ position: 'absolute', right: 12, top: 12, border: 0, background: 'none', color: '#888' }}>{showPass ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div></div>}{(register || reset) && <div className="field"><label>Confirm password</label><input ref={confirmInput} className="input" type={showPass ? 'text' : 'password'} autoComplete="new-password" placeholder="Confirm your password" value={confirm} onChange={event => setConfirm(event.target.value)}/></div>}{register && <div className="signup-terms"><label className="checkrow"><input type="checkbox" checked={terms} required onChange={(event) => setTerms(event.target.checked)}/> I agree to the Terms &amp; Conditions.</label><button type="button" className="subtle-link terms-review" aria-haspopup="dialog" onClick={() => setShowTerms(true)}>Review Terms &amp; Conditions</button></div>}{!register && !forgot && !reset && <div className="checkrow" style={{ justifyContent: 'space-between' }}><label className="checkrow"><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)}/> Keep me signed in on this device</label><a className="subtle-link" href="/forgot-password">Forgot password?</a></div>}{error && <div className="error" role="alert">{error}</div>}<Button type="submit" kind="primary" className="btn-wide" disabled={busy}>{busy ? 'Please wait…' : forgot ? 'Send reset instructions' : register ? 'Create Account' : 'Log In'} <ChevronRight size={16}/></Button></form><p className="auth-foot">{reset ? <button className="subtle-link" onClick={() => goto('/login')}>Return to login</button> : forgot ? <button className="subtle-link" onClick={() => goto('/login')}>Back to log in</button> : register ? <>Already have an account? <a className="subtle-link" href="/login">Log in</a></> : <>New to AI EARN? <a className="subtle-link" href="/register">Create an account</a></>}</p><p className="footer-note">Need help? <a className="subtle-link" href="mailto:aiearnchat@gmail.com">aiearnchat@gmail.com</a></p></>}</section>{showTerms && <TermsDialog onClose={() => setShowTerms(false)}/>}</main>;
}

function TermsText() {
  return <div className="terms-content"><p>AI EARN does not provide financial or investment advice. <strong>Invest and participate at your own risk.</strong> Profits, earnings, and returns are not guaranteed.</p><p>Users are strictly prohibited from sharing, requesting, uploading, or generating private, confidential, sexually explicit, pornographic, abusive, or otherwise inappropriate content on the platform. Respect the privacy and rights of others.</p><p>AI EARN reserves the right to suspend, freeze, restrict, or permanently terminate accounts involved in fraud, cheating, system manipulation, exploitation, privacy violations, or other prohibited activities.</p><p>By using AI EARN, you agree to follow our platform policies and comply with all applicable laws and regulations in your country of residence. You are responsible for ensuring that your activities comply with local laws.</p></div>;
}

function TermsDialog({ onClose }: { onClose: () => void }) {
  return <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="dialog terms-dialog" role="dialog" aria-modal="true" aria-labelledby="terms-title"><button className="close" type="button" aria-label="Close terms and conditions" onClick={onClose}><X size={17}/></button><h3 id="terms-title">AI EARN Terms &amp; Conditions</h3><TermsText/><div className="actions"><button className="btn btn-primary" type="button" onClick={onClose}>Close</button></div></section></div>;
}
