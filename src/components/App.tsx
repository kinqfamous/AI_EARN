'use client';

import { audienceLabels, newsletterTopics, parseTopics, type NewsletterTopic } from '@/lib/email/newsletter-topics';
import { FreeChatUpgradePrompt } from '@/components/FreeChatUpgradePrompt';
import { entitlementSnapshotCurrent, readChatAllowance, getFreeChatUpgrade, type AuthoritativeChatEntitlements, type EntitlementLoadState, type FreeChatUpgrade } from '@/lib/subscriptions/free-chat-upgrade';
import { fetchChatAllowanceWithSessionRecovery } from '@/lib/dashboard/chat-allowance-request';
import { rewardReplyLabel, rewardBudgetLabel } from '@/lib/subscriptions/reward-display';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode, type RefObject } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { BriefcaseBusiness, Home, MessageCircle, Download, Upload, Gift, Crown, Settings, UserRound, Sparkles, Wallet, Diamond, ArrowUpRight, ArrowDownToLine, Copy, Check, TriangleAlert, Send, ChevronRight, Eye, EyeOff, Plus, Clock3, RefreshCw, X, Menu, ShieldCheck, CheckCircle2, LockKeyhole, CalendarDays, Users, Trophy, LogOut, Info, CircleHelp, ChevronDown, Gamepad2, Gem, BookOpen, Map as MapIcon, Megaphone } from 'lucide-react';
import { routes, type MembershipPlan, type PlanId, type PublicSubscriptionPromotion } from '@/lib/config';
import { THEME_STORAGE_KEY, persistThemePreference } from '@/lib/theme';
import { DiamondLoader } from '@/components/DiamondLoader';
import { CareersErrorBoundary } from '@/components/careers/CareersErrorBoundary';
import { readJson } from '@/lib/client/read-request';
import { coordinateHeartbeat } from '@/lib/client/heartbeat';
import { WithdrawalPage } from '@/components/WithdrawalPage';
import { WalletPage, type AccountActivity } from '@/components/WalletPage';
import { estimateDiamondUsdc } from '@/lib/redemption/estimate';
import { ChatMessageContent } from '@/components/ChatMessageContent';
import { ManagementPage } from '@/components/admin/ManagementPage';
import { FeedbackSettingsSection } from '@/components/FeedbackSettingsSection';
import { AccountDeletionRequest } from '@/components/AccountDeletionRequest';
import { AdminNavBadge } from '@/components/admin/AdminNavBadge';
import { useAdminNavigationNotifications } from '@/hooks/useAdminNavigationNotifications';
import { DiamondSpinPage } from '@/components/diamond-spin/DiamondSpinPage';
import { StakePage } from '@/components/stake/StakePage';
import { DiamondFlipPage } from '@/components/diamond-flip/DiamondFlipPage';
import { EarnMorePage } from '@/components/EarnMorePage';
import { CampaignPage } from '@/components/campaigns/CampaignPage';
import { SocialTaskPage } from '@/components/SocialTaskPage';
import { promptRequest } from '@/lib/prompts/client';
import type { PromptCard } from '@/lib/prompts/catalog';
import { useDailyChat } from '@/hooks/useDailyChat';
import { LeaderboardPage } from '@/components/LeaderboardPage';
import { NotificationBell, type Notification } from '@/components/NotificationBell';
import { NotificationMessage } from '@/components/NotificationMessage';
import { getAnnouncementFeed, markAnnouncementReadInFeed, subscribeAnnouncementFeed } from '@/lib/client/announcement-feed';
import {
  clearPendingReferralCode, createReferralAttribution, readPendingReferralCode,
  readReferralAttributionState, referralAttributionResult,
  savePendingReferralCode, saveReferralAttributionState,
} from '@/lib/client/referral-attribution';
import { useEarnMoreNotifications } from '@/lib/earn-more/useNotifications';
import { clearAuthSession, exchangeCallbackCode, getAuthCallbackUrl, getAccessToken, getAuthIssuedAt, getAuthSession, getSupabaseProjectReference, getTurnstileSiteKeyHint, initializeAuthSession, loginEmail, logout, refreshAuthSession, refreshRejectedAccessToken, registerEmail, requestPasswordReset, resendSignupConfirmation, startGoogleSignIn, subscribeAuthState, supabaseAuthConfigured, SupabaseAuthError, updatePassword, verifyAuthSession, verifyDisplayIdentity, verifySignupTokenHash } from '@/lib/supabase/auth';
import type { SupabaseSession } from '@/lib/supabase/auth';
import { GoogleOnboarding } from '@/components/GoogleOnboarding';
import {
  clearGoogleDraft, googleAccountRequest, googleFailureHref, needsGoogleAccountCheck, readGoogleDraft,
  saveGoogleDraft, storeGoogleAttempt, takeGoogleAttempt, GOOGLE_AUTH_ERROR, GOOGLE_CALLBACK_PATH,
  GOOGLE_ONBOARDING_PATH, GOOGLE_RESTRICTED_ERROR,
} from '@/lib/supabase/google-auth';
import { getLoginHref, getPostAuthDestination, isAuthSessionFresh } from '@/lib/supabase/auth-navigation';
import { emailFormatError, passwordFormatError, signupFieldForAuthError, usernameFormatError, validateSignupFields, type SignupField } from '@/lib/supabase/registration-validation';
import { TurnstileWidget, type TurnstileWidgetStatus } from '@/components/TurnstileWidget';
import { clearDashboardDisplaySnapshot, clearDashboardSection, count, readDashboardSection, writeDashboardSection, type DashboardSections } from '@/lib/dashboard/display-cache';

type Activity = AccountActivity;
function formatTotalDiamonds(value: string): string {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return '—';
  const [whole, fraction = ''] = value.split('.');
  let thousandths = BigInt(whole) * 1000n + BigInt(fraction.slice(0, 3).padEnd(3, '0') || '0');
  if (/[1-9]/.test(fraction.slice(3))) thousandths += 1n;
  const integer = (thousandths / 1000n).toLocaleString();
  const decimal = (thousandths % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return decimal ? `${integer}.${decimal}` : integer;
}
const iconMap: Record<string, ReactNode> = { home: <Home/>, chat: <MessageCircle/>, wallet: <Wallet/>, download: <Download/>, upload: <Upload/>, gift: <Gift/>, users: <Users/>, crown: <Crown/>, settings: <Settings/>, trophy: <Trophy/> };
async function boundedDashboardAuth<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Auth read timed out')), 8_000);
    })]);
  } finally { clearTimeout(timer); }
}
const utcDay = (date = new Date()) => date.toISOString().slice(0, 10);
// These less frequent destinations each caused an otherwise unused SSR prefetch.
// Chat, primary wallet, plans and home keep Next.js's normal prefetch behavior.
const deferredPrefetchRoutes = new Set(['/withdraw', '/rewards', '/referrals', '/leaderboard', '/settings']);
function startupLoadingMessage(pathname: string): string {
  if (pathname === '/dashboard') return 'Loading dashboard';
  if (pathname === '/chat') return 'Loading conversations';
  if (pathname === '/careers/workspace') return 'Loading Careers';
  if (['/wallet', '/withdraw', '/deposit'].includes(pathname)) return 'Loading wallet';
  if (pathname === '/premium') return 'Loading plans';
  if (pathname.startsWith('/earn-more/diamond-flip') || pathname === '/earn-more/predict-number') return 'Loading game';
  if (pathname.startsWith('/earn-more')) return 'Loading activities';
  if (pathname === '/leaderboard') return 'Loading rankings';
  if (pathname === '/settings') return 'Loading settings';
  if (pathname.startsWith('/admin') || pathname.startsWith('/moderator')) return 'Loading dashboard';
  return 'Loading AI EARN';
}
const navTitle = (path: string) => path.startsWith('/earn-more/campaigns/') ? 'Tasks & Quests' : path.startsWith('/prompts') ? 'Prompt Library' : ({ '/wallet': 'My Wallet', '/admin': 'Admin overview', '/moderator': 'Moderator operations', '/admin/users': 'User directory', '/moderator/users': 'User directory', '/admin/team': 'Team management', '/admin/withdrawals': 'Withdrawal administration', '/moderator/withdrawals': 'Withdrawal administration', '/moderator/payments': 'Payment review', '/admin/notifications': 'User notifications', '/admin/email': 'Email management', '/admin/blog': 'Blog Management', '/admin/maintenance': 'Maintenance mode', '/admin/games-staking': 'Games & Staking', '/admin/prediction': 'Games & Staking', '/admin/knowledge': 'AI Knowledge', '/admin/fraud': 'Fraud Detection', '/moderator/fraud': 'Fraud Detection', '/admin/social-tasks': 'AI EARN Tasks & Quests', '/admin/community-tasks': 'Community Tasks', '/moderator/community-tasks': 'Task Reviews', '/admin/diamond-flip': 'Games & Staking', '/admin/diamond-spin': 'Games & Staking', '/admin/prompts': 'Prompt Library', '/earn-more/diamond-spin': 'Diamond Spin', '/earn-more/stake': 'Stake', '/earn-more/diamond-flip': 'Diamond Flip', '/earn-more/diamond-flip/liquidity': 'Stake', '/earn-more': 'Earn More', '/earn-more/predict-number': 'Predict Number', '/earn-more/my-predictions': 'My Predictions', '/earn-more/social/x_follow_promote': 'Follow & Promote AI EARN' } as Record<string, string>)[path] ?? routes.find((item) => path === item.href || (item.href !== '/dashboard' && path.startsWith(item.href)))?.label ?? 'Dashboard';
async function loadAccountUsername(token: string, setName: (name: string) => void) { try { const response = await fetch('/api/leaderboard/me', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }); if (response.ok) { const data = await response.json() as { username?: string }; if (data.username) setName(data.username); } } catch { /* Keep the current display name; account data can be retried later. */ } }

function Brand() { return <div className="brand"><div className="brandmark brand-logo"><Image src="/branding/ai-earn-logo.png" width={40} height={40} alt="AI EARN logo" onLoad={(e) => { const fallback = e.currentTarget.nextElementSibling as HTMLElement | null; if (fallback) fallback.style.display = 'none'; }} onError={(e) => { e.currentTarget.style.display = 'none'; }}/><Sparkles className="brand-fallback"/></div><span>AI EARN</span></div>; }
function Button({ children, onClick, kind = 'default', className = '', type = 'button', disabled, style, ariaLabel }: { children: ReactNode; onClick?: () => void; kind?: 'default' | 'primary'; className?: string; type?: 'button' | 'submit'; disabled?: boolean; style?: CSSProperties; ariaLabel?: string }) { return <button type={type} onClick={onClick} disabled={disabled} className={`btn ${kind === 'primary' ? 'btn-primary' : ''} ${className}`} style={style} aria-label={ariaLabel}>{children}</button>; }
function Field({ label, placeholder, type = 'text', value, onChange, help, disabled, id, inputRef, error, onBlur, autoComplete }: { label: string; placeholder?: string; type?: string; value?: string; onChange?: (value: string) => void; help?: string; disabled?: boolean; id?: string; inputRef?: RefObject<HTMLInputElement>; error?: string; onBlur?: () => void; autoComplete?: string }) { return <div className="field"><label htmlFor={id}>{label}</label><input id={id} ref={inputRef} className="input" type={type} placeholder={placeholder} value={value} disabled={disabled} autoComplete={autoComplete} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined} onBlur={onBlur} onChange={(event) => onChange?.(event.target.value)}/>{error ? <small id={`${id}-error`} className="field-error" role="alert">{error}</small> : help && <small id={id ? `${id}-help` : undefined} className="field-help">{help}</small>}</div>; }
function Badge({ children, good = false }: { children: ReactNode; good?: boolean }) { return <span className={`status ${good ? 'success' : ''}`}>{children}</span>; }


const CareersDashboard = dynamic(() => import('./careers/CareersDashboard').then(module=>module.CareersDashboard), {
  loading: () => <DiamondLoader mode="content" size="medium" message="Loading Careers" accessibleLabel="Loading Careers"/>,
});

export function App({promptLibraryEnabled=false,googlePrivacyPolicyUrl,children}:{promptLibraryEnabled?:boolean;googlePrivacyPolicyUrl?:string;children?:ReactNode}) {
  const pathname = usePathname();
  const promptLibraryRoute = pathname === '/prompts' || Boolean(pathname?.startsWith('/prompts/'));
  if (promptLibraryRoute) return <AccountApp googlePrivacyPolicyUrl={googlePrivacyPolicyUrl} promptLibraryEnabled={promptLibraryEnabled} promptLibraryContent={children}/>;
  return (['/','/roadmap','/treasury','/careers','/privacy-policy','/terms-of-service','/reward-policy','/blog'].includes(pathname) || pathname?.startsWith('/blog/')) ? <>{children}</> : <AccountApp googlePrivacyPolicyUrl={googlePrivacyPolicyUrl} promptLibraryEnabled={promptLibraryEnabled}/>;
}

function AccountApp({promptLibraryEnabled,promptLibraryContent,googlePrivacyPolicyUrl}:{promptLibraryEnabled:boolean;promptLibraryContent?:ReactNode;googlePrivacyPolicyUrl?:string}) {
  const pathname = usePathname() || '/register';
  const promptLibraryRoute = pathname === '/prompts' || pathname.startsWith('/prompts/');
  const router = useRouter();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const callbackHandledRef = useRef<string | null>(null);
  const [username, setUsername] = useState('');
  const [darkMode, setDarkMode] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    let savedTheme: string | null = null;
    try { savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY); }
    catch { /* Keep the synchronous document theme when browser storage is unavailable. */ }
    const savedDarkMode = savedTheme === 'dark' ? true : savedTheme === 'light' ? false : root.classList.contains('dark-mode');
    root.classList.toggle('dark-mode', savedDarkMode);
    persistThemePreference(savedDarkMode ? 'dark' : 'light');
    setDarkMode(savedDarkMode);
    root.classList.remove('theme-initializing');
  }, []);
  const [accountEmail, setAccountEmail] = useState('');
  const [authReady, setAuthReady] = useState(false);
  const [authSessionRevision, setAuthSessionRevision] = useState(0);
  const [authRouteReady, setAuthRouteReady] = useState(false);
  const [sessionUserId, setAuthenticatedUserId] = useState<string | null>(null);
  const [googleSession, setGoogleSession] = useState<SupabaseSession | null>(null);
  const [googleAccess, setGoogleAccess] = useState<{ userId: string; code: string; email?: string } | null>(null);
  const [showGoogleTerms, setShowGoogleTerms] = useState(false);
  const googleAccessCode = googleSession && googleAccess?.userId === googleSession.user.id ? googleAccess.code : null;
  const googleAccountNeedsAttention = Boolean(googleSession && googleAccessCode !== 'READY');
  const authenticatedUserId = googleAccountNeedsAttention ? null : sessionUserId;
  const authorizedUserRef = useRef(authenticatedUserId);
  authorizedUserRef.current = authenticatedUserId;
  const [entitlementLoad, setEntitlementLoad] = useState<EntitlementLoadState | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<PlanId>('starter');
  const [diamonds, setDiamonds] = useState('0');
  const [walletBalance, setWalletBalance] = useState<{ userId: string; available: string; reserved: string; total: string } | null>(null);
  const [diamondsPerUsdc, setDiamondsPerUsdc] = useState<number | null>(null);
  const [diamondBalanceLoaded, setDiamondBalanceLoaded] = useState(false);
  const [diamondBalanceUserId, setDiamondBalanceUserId] = useState<string | null>(null);
  const [balanceVerifiedAt, setBalanceVerifiedAt] = useState<number | null>(null);
  const [diamondBalanceUnavailable, setDiamondBalanceUnavailable] = useState(false);
  const lastAuthenticatedUserRef = useRef<string | null>(null);
  const [toast, setToast] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [depositStatus, setDepositStatus] = useState('');
  const [wallet, setWallet] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [linkedReferralCode, setLinkedReferralCode] = useState('');
  const [mobileHistory, setMobileHistory] = useState(false);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [activityUserId, setActivityUserId] = useState<string | null>(null);
  const [todayEarnedSnapshot, setTodayEarnedSnapshot] = useState<{ userId: string; utcDay: string; diamonds: number } | null>(null);
  const [managementRole, setManagementRole] = useState<'super_admin' | 'moderator' | null>(null);
  const adminNotificationCounts = useAdminNavigationNotifications(managementRole, pathname);
  const [bootstrapAvailable, setBootstrapAvailable] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState('AI EARN is under maintenance. Please check back soon.');
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [promotions, setPromotions] = useState<PublicSubscriptionPromotion[]>([]);
  const [plansAvailable, setPlansAvailable] = useState(false);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState('');
  const [policySync, setPolicySync] = useState<{ serverTime: string; nextAt: string | null; receivedAt: number } | null>(null);
  const [entitlements, setEntitlements] = useState<AuthoritativeChatEntitlements>({
    activeSubscriptions: [], activeSubscriptionCount: 0, dailyChatLimit: 0,
    eligibleDiamondsPerChat: 0, dailyDiamondPotential: 0, isFreeFallback: true,
  });
  const [subscriptionHistory, setSubscriptionHistory] = useState<Array<{ id: string; planId: string; status: string; activatedAt: string; expiresAt: string }>>([]);
  const [chatDisplay, setChatDisplay] = useState<(DashboardSections['chat'] & { userId: string }) | null>(null);
  const [paidPlansDisplay, setPaidPlansDisplay] = useState<(DashboardSections['plans'] & { userId: string }) | null>(null);
  const [dashboardClock, setDashboardClock] = useState(Date.now);
  const requests = useRef(new Map<string, { controller: AbortController; promise: Promise<void>; again: boolean }>());
  const lastRead = useRef(new Map<string, number>());
  const restoreDashboardDisplay = useCallback((userId: string) => {
    if (getAuthSession()?.user.id !== userId) return;
    const balance = readDashboardSection(userId, 'balance');
    const earned = readDashboardSection(userId, 'earned')?.value;
    const plans = readDashboardSection(userId, 'plans')?.value;
    const daily = readDashboardSection(userId, 'chat')?.value;
    if (balance) {
      setDiamonds(balance.value.total);
      setBalanceVerifiedAt(balance.verifiedAt);
      setDiamondBalanceLoaded(true);
      setDiamondBalanceUserId(userId);
    }
    if (earned) setTodayEarnedSnapshot({ userId, utcDay: earned.day, diamonds: earned.amount });
    if (plans) setPaidPlansDisplay({ userId, ...plans });
    if (daily) setChatDisplay({ userId, ...daily });
  }, []);

  const notify = (message: string) => { setToast(message); window.setTimeout(() => setToast(''), 2600); };
  const refreshDiamondBalance = useCallback(async (force = false, only?: 'balance' | 'activity' | 'chat' | 'plans' | 'subscriptions', queueRefresh = force) => {
    const userId = authorizedUserRef.current;
    if (!userId || getAuthSession()?.user.id !== userId || !getAccessToken() || lastAuthenticatedUserRef.current !== userId) return;
    const sections = only ? [only] : ['balance', 'activity', 'chat', 'plans'] as const;
    await Promise.all(sections.map(section => {
      const key = `${userId}:${section}`;
      const active = requests.current.get(key);
      if (active) {
        active.again ||= queueRefresh;
        return active.promise;
      }
      if (!force && Date.now() - (lastRead.current.get(key) ?? 0) < 15_000) return;
      const controller = new AbortController();
      const entry = { controller, promise: Promise.resolve(), again: false };
      const isCurrent = () => !controller.signal.aborted && authorizedUserRef.current === userId && lastAuthenticatedUserRef.current === userId && getAuthSession()?.user.id === userId;
      entry.promise = Promise.resolve().then(async () => {
        do {
          entry.again = false;
          const requestedAt = Date.now();
          lastRead.current.set(key, requestedAt);
          if (section === 'chat') {
            setEntitlementLoad(previous => previous?.userId === userId
              ? previous : { userId, status: 'loading', validUntil: 0 });
          }
          const readController = new AbortController();
          const timeout = window.setTimeout(() => readController.abort(), 15_000);
          const cancelRead = () => readController.abort();
          controller.signal.addEventListener('abort', cancelRead, { once: true });
          const signal = readController.signal;
          try {
            const authorization = getAccessToken();
            if (!authorization || !isCurrent()) return;
            const response = section === 'chat'
              ? await fetchChatAllowanceWithSessionRecovery(fetch, authorization, refreshRejectedAccessToken, userId, signal)
              : await fetch(`/api/diamonds?section=${section}`, {
                cache: 'no-store', signal, headers: { Authorization: `Bearer ${authorization}` },
              });
            if (!response.ok) {
              if (section === 'chat') console.warn('[chat-allowance]', { event: 'allowance_http_error',
                status: response.status, requestId: response.headers.get('x-correlation-id') });
              throw new Error('DASHBOARD_READ_FAILED');
            }
            const data = await response.json();
            if (!isCurrent() || entry.again) continue;
            if (signal.aborted) throw new Error('DASHBOARD_READ_TIMEOUT');
            const now = Date.now();
            const day = utcDay();
            if (section === 'balance') {
              if (![data.totalDiamonds, data.availableDiamonds, data.reservedDiamonds].every(value => typeof value === 'string' && /^\d+$/.test(value))) throw new Error('Invalid balance');
              setDiamonds(data.totalDiamonds);
              setBalanceVerifiedAt(now);
              setDiamondBalanceLoaded(true);
              setDiamondBalanceUserId(userId);
              setDiamondBalanceUnavailable(false);
              setWalletBalance({ userId, available: data.availableDiamonds, reserved: data.reservedDiamonds, total: data.totalDiamonds });
              writeDashboardSection(userId, 'balance', { total: data.totalDiamonds }, now, requestedAt);
            } else if (section === 'activity') {
              if (!Array.isArray(data.activity) || data.utcDay !== day) throw new Error('Invalid activity day');
              const rows = data.activity as Array<{ id: string; type: string; diamonds: string; createdAt: string }>;
              const display = rows.map(item => {
                if (typeof item.id !== 'string' || typeof item.type !== 'string' || typeof item.diamonds !== 'string' ||
                    !/^\d+$/.test(item.diamonds) || !count(Number(item.diamonds)) || !Number.isFinite(Date.parse(item.createdAt))) throw new Error('Invalid activity');
                const timestamp = new Date(item.createdAt);
                return { id: item.id, type: item.type, diamonds: Number(item.diamonds), createdAt: item.createdAt,
                  when: timestamp.toLocaleString(), date: utcDay(timestamp), status: 'Confirmed' } satisfies Activity;
              });
              setActivity(display);
              setActivityUserId(userId);
              const amount = display.filter(item => item.date === day).reduce((sum, item) => sum + item.diamonds, 0);
              setTodayEarnedSnapshot({ userId, utcDay: day, diamonds: amount });
              writeDashboardSection(userId, 'earned', { day, amount }, now, requestedAt);
            } else if (section === 'plans') {
              if (!count(data.count) || !Array.isArray(data.expiresAt) || data.expiresAt.length !== data.count ||
                  !data.expiresAt.every((value: string) => Date.parse(value) > now)) throw new Error('Invalid plan count');
              const plans = { count: data.count, validUntil: Math.min(...data.expiresAt.map(Date.parse), now + 24 * 60 * 60_000) };
              setPaidPlansDisplay({ userId, ...plans });
              writeDashboardSection(userId, 'plans', plans, now, requestedAt);
            } else if (section === 'subscriptions') {
              if (!Array.isArray(data.subscriptions)) throw new Error('Invalid subscription history');
              setSubscriptionHistory(data.subscriptions.map((item: { id: string; plan_id: string; status: string; activated_at: string; expires_at: string }) =>
                ({ id: item.id, planId: item.plan_id, status: item.status, activatedAt: item.activated_at, expiresAt: item.expires_at })));
            } else {
              const { entitlements: value, daily } = readChatAllowance(data.chatEntitlements, requestedAt, now);
              setEntitlements(value);
              setChatDisplay({ userId, ...daily });
              setEntitlementLoad({ userId, status: 'ready', validUntil: daily.validUntil });
              writeDashboardSection(userId, 'chat', daily, now, requestedAt);
            }
          } catch (failure) {
            if (!isCurrent() || entry.again) continue;
            if (section === 'balance') setDiamondBalanceUnavailable(true);
            if (section === 'chat') {
              const code = failure instanceof Error ? failure.message : '';
              if (code !== 'DASHBOARD_READ_FAILED') console.warn('[chat-allowance]', { event: signal.aborted ? 'allowance_timeout' :
                /^INVALID_|^EXPIRED_/.test(code) ? 'allowance_invalid_response' : 'allowance_network_error' });
              setEntitlementLoad({ userId, status: 'error', validUntil: 0 });
            }
          } finally {
            window.clearTimeout(timeout);
            controller.signal.removeEventListener('abort', cancelRead);
          }
        } while (entry.again && isCurrent());
      }).finally(() => { if (requests.current.get(key) === entry) requests.current.delete(key); });
      requests.current.set(key, entry);
      return entry.promise;
    }));
  }, []);
  const loadPlans = useCallback(async () => {
    setPlansLoading(true);
    setPlansError('');
    try {
      const data = await readJson<{ plans?: MembershipPlan[]; diamondsPerUsdc?: number | null; promotions?: PublicSubscriptionPromotion[]; rewardPolicy?: { serverTime: string; effectiveAt: string | null } }>('/api/plans');
      const nextPlans = data.plans ?? [];
      if (!Array.isArray(nextPlans) || nextPlans.length === 0) throw new Error('PLAN_CATALOG_INVALID_RESPONSE');
      setPlans(nextPlans);
      if (typeof data.diamondsPerUsdc === 'number' && Number.isFinite(data.diamondsPerUsdc) && data.diamondsPerUsdc > 0) setDiamondsPerUsdc(data.diamondsPerUsdc);
      if (data.rewardPolicy?.serverTime) setPolicySync({ serverTime: data.rewardPolicy.serverTime, nextAt: data.rewardPolicy.effectiveAt, receivedAt: Date.now() });
      setPromotions(Array.isArray(data.promotions) ? data.promotions : []);
      setPlansAvailable(true);
      setSelectedPlan((current) => nextPlans.some((item) => item.id === current && item.enabled)
        ? current
        : nextPlans.find((item) => item.monthlyPriceUsdc > 0 && item.enabled)?.id ?? current);
    } catch (error) {
      console.error('[plans] Catalog could not be loaded.', error);
      setPlansAvailable(false);
      setPlansError(error instanceof Error ? error.message : 'PLAN_CATALOG_REQUEST_FAILED');
    } finally {
      setPlansLoading(false);
    }
  }, []);
  useEffect(() => { void loadPlans(); }, [loadPlans]);
  const auth = ['/register', '/login', '/forgot-password', '/verify-email', '/auth/callback', '/auth/confirm', '/reset-password', GOOGLE_CALLBACK_PATH, GOOGLE_ONBOARDING_PATH].includes(pathname);
  const maintenancePollingAllowed = !auth && !pathname.startsWith('/admin') && !pathname.startsWith('/moderator');
  const chat = useDailyChat((credited) => {
    void refreshDiamondBalance(true, 'chat');
    void refreshDiamondBalance(true, 'balance');
    void refreshDiamondBalance(true, 'activity');
    if (credited > 0) notify(`+${credited} ${credited === 1 ? 'diamond' : 'diamonds'} added`);
  }, () => { void refreshDiamondBalance(true, 'chat'); }, authReady && !auth && !promptLibraryRoute && Boolean(authenticatedUserId));
  const entitlementsLoaded = entitlementSnapshotCurrent(entitlementLoad, entitlements, authenticatedUserId, utcDay());
  const entitlementUnavailable = Boolean(authenticatedUserId && entitlementLoad?.userId === authenticatedUserId && entitlementLoad.status === 'error');
  const freeChatUpgrade = entitlementsLoaded && !chat.isGenerating ? getFreeChatUpgrade(entitlements, entitlementLoad, authenticatedUserId) : null;
  const remainingChats = entitlements.combinedChatRemaining ?? Math.min(
    Math.max(0, entitlements.dailyChatLimit - (entitlements.dailyChats ?? 0)), entitlements.remainingRewardSlots ?? entitlements.dailyChatLimit,
  );
  const limitReached = entitlementsLoaded && remainingChats === 0;
  const sendDisabled = !authReady || !authenticatedUserId || chat.isGenerating || limitReached;
  const retryChat = () => { void refreshDiamondBalance(true, 'chat', false); };
  const launchedPrompt = useRef<string>();
  const {isGenerating:promptChatBusy,sendMessage:submitPrompt}=chat;
  useEffect(() => {
    if (!promptLibraryEnabled || pathname!=='/chat' || !authReady || !authenticatedUserId || promptChatBusy) return;
    const launch = new URLSearchParams(window.location.search).get('promptLaunch');
    if (!launch || !/^[a-f0-9-]{36}$/i.test(launch) || launchedPrompt.current===launch) return;
    launchedPrompt.current=launch;
    const consumed=`aiearn-prompt-launch:${authenticatedUserId}:${launch}`;
    try {
      if (sessionStorage.getItem(consumed)) { router.replace('/chat'); return; }
      sessionStorage.setItem(consumed,'1');
    } catch { /* The existing chat request ID also protects server-side retries. */ }
    router.replace('/chat',{scroll:false});
    if (limitReached) return;
    void promptRequest<{content:string;completed:boolean}>('/api/prompts?launch='+encodeURIComponent(launch)).then(result=>{
      if (window.location.pathname==='/chat' && getAuthSession()?.user.id===authenticatedUserId && !result.completed) {
        submitPrompt(result.content, launch);
      }
    }).catch(()=>notify('This prompt could not be opened in chat. Return to the Prompt Library to try again.'));
  },[promptLibraryEnabled,pathname,authReady,authenticatedUserId,promptChatBusy,submitPrompt,limitReached,router]);
  const accountBalanceLoaded = Boolean(authenticatedUserId) && diamondBalanceLoaded && diamondBalanceUserId === authenticatedUserId;
  const accountActivityLoaded = Boolean(authenticatedUserId) && activityUserId === authenticatedUserId;
  const displayDay = utcDay();
  const currentChatDisplay = chatDisplay?.userId === authenticatedUserId && chatDisplay.day === displayDay &&
    chatDisplay.validUntil > Date.now() ? chatDisplay : null;
  const currentPaidPlans = paidPlansDisplay?.userId === authenticatedUserId && paidPlansDisplay.validUntil > Date.now()
    ? paidPlansDisplay.count : null;
  const accountActivity = accountActivityLoaded ? activity : [];
  const earnedDisplay = todayEarnedSnapshot?.userId === authenticatedUserId && todayEarnedSnapshot.utcDay === displayDay
    ? todayEarnedSnapshot.diamonds : null;
  const title = pathname === '/careers/workspace' ? 'Careers' : navTitle(pathname);


  useEffect(() => {
    if (!authReady || auth || !authenticatedUserId || !getAccessToken()) return;
    let active = true;
    let lastSentAt = 0;
    let lastEngagedAt = Date.now();
    const heartbeat = () => {
      if (!active || document.visibilityState !== 'visible' || Date.now() - lastEngagedAt > 90_000) return;
      const token = getAccessToken();
      if (!token) { active = false; window.clearInterval(interval); return; }
      if (Date.now() - lastSentAt < 40_000) return;
      lastSentAt = Date.now();
      void coordinateHeartbeat(getAuthSession()!.user.id, async () => {
      if (!active) return;
      const response = await fetch('/api/activity/heartbeat', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'same-origin',
        signal: AbortSignal.timeout(15_000),
      });
        if (response.status === 401) { active = false; window.clearInterval(interval); }
      }).catch(() => {});
    };
    const engage = () => { lastEngagedAt = Date.now(); heartbeat(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') engage(); };
    const interval = window.setInterval(heartbeat, 45_000);
    const unsubscribeAuthState = subscribeAuthState((session, event) => {
      if (event === 'SIGNED_OUT' || !session?.access_token) { active = false; window.clearInterval(interval); }
    });
    heartbeat();
    window.addEventListener('pointerdown', engage, { passive: true });
    window.addEventListener('keydown', engage);
    window.addEventListener('scroll', engage, { passive: true });
    window.addEventListener('touchstart', engage, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearInterval(interval);
      unsubscribeAuthState();
      window.removeEventListener('pointerdown', engage);
      window.removeEventListener('keydown', engage);
      window.removeEventListener('scroll', engage);
      window.removeEventListener('touchstart', engage);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [auth, authReady, authenticatedUserId]);

  useEffect(() => {
    let active = true;
    let accountSequence = 0;
    const unsubscribe = subscribeAuthState((session, event) => {
      if (!active) return;
      if (session?.access_token) setAuthSessionRevision(value => value + 1);
      const nextUserId = session?.user?.id ?? null;
      const priorUserId = lastAuthenticatedUserRef.current;
      if (priorUserId !== nextUserId) {
        ++accountSequence;
        requests.current.forEach(({ controller }) => controller.abort());
        requests.current.clear();
        lastRead.current.clear();
        if (priorUserId) clearDashboardDisplaySnapshot(priorUserId);
        setDiamonds('0'); setDiamondBalanceLoaded(false); setDiamondBalanceUserId(null); setWalletBalance(null);
        setDiamondBalanceUnavailable(false);
        setActivity([]); setActivityUserId(null); setTodayEarnedSnapshot(null);
        setChatInput('');
        setChatDisplay(null); setPaidPlansDisplay(null); setSubscriptionHistory([]);
        setEntitlements({ activeSubscriptions: [], activeSubscriptionCount: 0, dailyChatLimit: 0, eligibleDiamondsPerChat: 0, dailyDiamondPotential: 0, isFreeFallback: true });
        setEntitlementLoad(null);
      }
      lastAuthenticatedUserRef.current = nextUserId;
      setAuthenticatedUserId(nextUserId);
      setGoogleSession(session && needsGoogleAccountCheck(session) ? session : null);
      if (session?.user?.email) setAccountEmail(session.user.email);
      if (event === 'SIGNED_OUT') {
        clearDashboardDisplaySnapshot();
        setGoogleAccess(null);
        setAccountEmail('');
        setUsername('');
        setManagementRole(null);
        setBootstrapAvailable(false);
      }
    });
    const establishIdentity = async () => {
      const session = await boundedDashboardAuth(initializeAuthSession()).catch(() => getAuthSession());
      if (!active) return;
      const sequence = accountSequence;
      const verified = session && await boundedDashboardAuth(verifyDisplayIdentity(session)).catch(() => false);
      if (!active) return;
      if (sequence === accountSequence && session?.user.id === getAuthSession()?.user.id) {
        if (verified && session && !needsGoogleAccountCheck(session)) restoreDashboardDisplay(session.user.id);
        if (session?.user.email) setAccountEmail(session.user.email);
        lastAuthenticatedUserRef.current = session?.user.id ?? null;
        setAuthenticatedUserId(lastAuthenticatedUserRef.current);
        setGoogleSession(session && needsGoogleAccountCheck(session) ? session : null);
      }
      setAuthReady(true);
    };
    void establishIdentity();
    const pending = requests.current;
    const recentReads = lastRead.current;
    return () => {
      active = false;
      unsubscribe();
      pending.forEach(({ controller }) => controller.abort());
      pending.clear();
      recentReads.clear();
    };
  }, [router, restoreDashboardDisplay]);

  const [attribution] = useState(createReferralAttribution);
  useEffect(() => {
    const session = getAuthSession();
    if (!authReady || auth || googleAccountNeedsAttention || session?.user.id !== authenticatedUserId ||
        !session?.access_token) return;
    const referralCode = readPendingReferralCode(session.user.id, session.user.user_metadata?.referral_code ?? '');
    const savedResult = readReferralAttributionState(session.user.id, referralCode);
    if (!referralCode) return;
    if (savedResult && savedResult.outcome !== 'TEMPORARY_FAILURE') {
      clearPendingReferralCode(session.user.id);
      return;
    }
    savePendingReferralCode(session.user.id, referralCode);
    let active = true;
    void attribution.submit(session.user.id, session.access_token, referralCode).then(result => {
      if (!active || getAuthSession()?.user.id !== session.user.id) return;
      saveReferralAttributionState(session.user.id, referralCode, result);
      if (result.outcome !== 'TEMPORARY_FAILURE') clearPendingReferralCode(session.user.id);
    });
    return () => { active = false; };
  }, [attribution, auth, authReady, authSessionRevision, authenticatedUserId, googleAccountNeedsAttention]);

  useEffect(() => {
    if (!authReady) return;
    if (auth) {
      setDiamonds('0');
      setWalletBalance(null);
      setDiamondBalanceLoaded(false);
      setDiamondBalanceUserId(null);
      setDiamondBalanceUnavailable(false);
      setActivity([]);
      setActivityUserId(null);
      setTodayEarnedSnapshot(null);
      setEntitlementLoad(null);
      setEntitlements({ activeSubscriptions: [], activeSubscriptionCount: 0, dailyChatLimit: 0, eligibleDiamondsPerChat: 0, dailyDiamondPotential: 0, isFreeFallback: true });
      return;
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'visible') return;
      setDashboardClock(Date.now());
      void refreshDiamondBalance();
    };
    const reconnect = () => {
      if (document.visibilityState !== 'visible') return;
      setDashboardClock(Date.now());
      void refreshDiamondBalance(true);
    };
    const walletChanged = () => {
      if (document.visibilityState !== 'visible') return;
      void refreshDiamondBalance(true, 'balance');
      void refreshDiamondBalance(true, 'activity');
    };
    const subscriptionChanged = () => {
      if (!authenticatedUserId) return;
      clearDashboardSection(authenticatedUserId, 'chat');
      clearDashboardSection(authenticatedUserId, 'plans');
      setEntitlementLoad({ userId: authenticatedUserId, status: 'loading', validUntil: 0 });
      void refreshDiamondBalance(true);
      if (window.location.pathname === '/premium') void refreshDiamondBalance(true, 'subscriptions');
    };
    refreshWhenVisible();
    window.addEventListener('focus', refreshWhenVisible);
    window.addEventListener('online', reconnect);
    window.addEventListener('diamond-wallet-changed', walletChanged);
    window.addEventListener('subscription-entitlements-changed', subscriptionChanged);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.removeEventListener('focus', refreshWhenVisible);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('diamond-wallet-changed', walletChanged);
      window.removeEventListener('subscription-entitlements-changed', subscriptionChanged);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [auth, authReady, authenticatedUserId, refreshDiamondBalance]);

  useEffect(() => {
    if ((pathname === '/dashboard' || pathname === '/chat') && authReady && authenticatedUserId) void refreshDiamondBalance(false, 'chat');
    if (pathname === '/premium' && authReady && authenticatedUserId) void refreshDiamondBalance(false, 'subscriptions');
  }, [pathname, authReady, authenticatedUserId, refreshDiamondBalance]);

  useEffect(() => {
    if (!authReady || googleAccountNeedsAttention) return;
    if (['/register', '/login', '/forgot-password', '/verify-email', '/auth/callback', '/auth/confirm', '/reset-password', GOOGLE_CALLBACK_PATH, GOOGLE_ONBOARDING_PATH].includes(pathname)) return;
    const token = getAccessToken();
    if (!token || !authenticatedUserId) {
      setManagementRole(null); setBootstrapAvailable(false);
      if (pathname !== '/maintenance') router.replace(getLoginHref(pathname, window.location.search));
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
  }, [authReady, authenticatedUserId, googleAccountNeedsAttention, pathname, router]);

  useEffect(() => {
    if (!authReady || !authRouteReady || !['/login', '/register'].includes(pathname) || !authenticatedUserId) return;
    if (!isAuthSessionFresh(getAuthIssuedAt())) return;
    router.replace(getPostAuthDestination(window.location.search));
  }, [authReady, authRouteReady, authenticatedUserId, pathname, router]);

  useEffect(() => {
    if (!['/login', '/register'].includes(pathname)) { setAuthRouteReady(false); return; }
    let active = true;
    setAuthRouteReady(false);
    void initializeAuthSession().then(async (session) => {
      const verified = session ? await verifyAuthSession().catch(() => session) : null;
      if (!active) return;
      setAuthenticatedUserId(verified?.user?.id ?? null);
      setGoogleSession(verified && needsGoogleAccountCheck(verified) ? verified : null);
      setAuthRouteReady(true);
    }).catch(() => { if (active) setAuthRouteReady(true); });
    return () => { active = false; };
  }, [pathname]);

  useEffect(() => {
    if (!maintenancePollingAllowed) return;
    let active = true;
    let checking = false;
    const check = async () => {
      if (!active || checking || document.visibilityState !== 'visible') return;
      checking = true;
      try {
        const data = await readJson<{ enabled?: boolean; message?: string }>('/api/maintenance');
        if (!active) return;
        if (data.enabled) {
          if (data.message) setMaintenanceMessage(data.message);
          if (pathnameRef.current !== '/maintenance') router.replace('/maintenance');
        } else if (pathnameRef.current === '/maintenance') router.replace('/dashboard');
      } catch { /* The protected operation APIs independently fail closed on maintenance state. */ }
      finally { checking = false; }
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 30_000);
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') void check(); };
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refreshWhenVisible); document.removeEventListener('visibilitychange', refreshWhenVisible); };
  }, [maintenancePollingAllowed, router]);

  useEffect(() => {
    if (!authReady || !authenticatedUserId || auth) return;
    const now = Date.now();
    const midnight = new Date(now);
    midnight.setUTCHours(24, 0, 0, 0);
    const policyDeadline = policySync?.nextAt
      ? Date.parse(policySync.nextAt) - Date.parse(policySync.serverTime) + policySync.receivedAt : Infinity;
    const future = (deadline = Infinity) => deadline > dashboardClock ? deadline : Infinity;
    const chatDeadline = Math.min(midnight.getTime(), future(chatDisplay?.validUntil), future(policyDeadline));
    const plansDeadline = future(paidPlansDisplay?.validUntil);
    const nextDeadline = Math.min(chatDeadline, plansDeadline);
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== 'visible') return;
      const time = Date.now();
      setDashboardClock(time);
      if (time >= midnight.getTime()) void refreshDiamondBalance(true, 'activity');
      if (time >= chatDeadline) {
        void refreshDiamondBalance(true, 'chat');
      }
      if (time >= plansDeadline) void refreshDiamondBalance(true, 'plans');
      if (policyDeadline <= time && policyDeadline > dashboardClock) void loadPlans();
    }, Math.max(0, nextDeadline - now) + 25);
    return () => window.clearTimeout(timer);
  }, [auth, authReady, authenticatedUserId, chatDisplay, paidPlansDisplay, dashboardClock, policySync, loadPlans, refreshDiamondBalance]);

  const goto = (href: string) => router.push(href);

  useEffect(() => {
    if (!authReady) return;
    const cutoff = Number(process.env.NEXT_PUBLIC_AUTH_FRESH_LOGIN_AFTER || 0);
    if (!cutoff || ['/register', '/login', '/forgot-password', '/verify-email', '/auth/callback', '/auth/confirm', '/reset-password', GOOGLE_CALLBACK_PATH, GOOGLE_ONBOARDING_PATH].includes(pathname)) return;
    if (!getAccessToken()) return;
    const issuedAt = getAuthIssuedAt();
    if (issuedAt === null || issuedAt < cutoff) {
      clearAuthSession();
      setAccountEmail('');
      router.replace(`${getLoginHref(pathname, window.location.search)}&reason=session_expired`);
    }
  }, [authReady, pathname, router]);

  useEffect(() => {
    const session = getAuthSession();
    if (!authReady || !authenticatedUserId || session?.user.id !== authenticatedUserId) return;
    let active = true;
    if (session.user.email) setAccountEmail(session.user.email);
    const metadataName = session.user.user_metadata?.username;
    setUsername(typeof metadataName === 'string' ? metadataName : '');
    void loadAccountUsername(session.access_token, (name) => {
      if (active && getAuthSession()?.user.id === authenticatedUserId) setUsername(name);
    });
    return () => { active = false; };
  }, [authReady, authenticatedUserId]);

  useEffect(() => {
    if (!authReady || pathname !== GOOGLE_CALLBACK_PATH || callbackHandledRef.current === GOOGLE_CALLBACK_PATH) return;
    callbackHandledRef.current = GOOGLE_CALLBACK_PATH;
    const params = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const attempt = takeGoogleAttempt();
    const code = params.get('code');
    window.history.replaceState(window.history.state, '', GOOGLE_CALLBACK_PATH);
    const banned = [params, hash].some(values => values.get('error_code') === 'user_banned');
    const cancelled = [params, hash].some(values => values.get('error') === 'access_denied' &&
      (!values.get('error_code') || values.get('error_code') === 'access_denied'));
    if (!googlePrivacyPolicyUrl || !attempt || !code || params.has('error') || params.has('error_code') ||
        hash.has('error') || hash.has('error_code')) {
      router.replace(googleFailureHref(attempt, banned ? 'restricted' : cancelled ? 'cancelled' : 'failed'));
      return;
    }
    void exchangeCallbackCode(code).then(async session => {
      saveGoogleDraft(session.user.id, attempt);
      const result = await googleAccountRequest(session.access_token);
      if (getAuthSession()?.user.id !== session.user.id) return;
      setGoogleAccess({ userId: session.user.id, ...result });
      if (result.code === 'READY') {
        clearGoogleDraft(session.user.id);
        router.replace(attempt.destination);
      } else if (['ACCOUNT_RESTRICTED', 'INVALID_GOOGLE_IDENTITY', 'AUTH_REQUIRED'].includes(result.code)) {
        clearAuthSession();
        router.replace(googleFailureHref(attempt, result.code === 'ACCOUNT_RESTRICTED' ? 'restricted' : 'failed'));
      } else {
        router.replace(GOOGLE_ONBOARDING_PATH);
      }
    }).catch(() => router.replace(googleFailureHref(attempt, 'failed')));
  }, [authReady, googlePrivacyPolicyUrl, pathname, router]);

  useEffect(() => {
    if (!googleSession || pathname === GOOGLE_CALLBACK_PATH || googleAccessCode) return;
    let active = true;
    void googleAccountRequest(googleSession.access_token).then(result => {
      if (active) setGoogleAccess({ userId: googleSession.user.id, ...result });
    });
    return () => { active = false; };
  }, [googleSession, googleAccessCode, pathname]);

  const exitGoogleAccount = useCallback((message?: 'restricted' | 'failed') => {
    if (message) clearAuthSession();
    else void logout();
    router.replace(message ? googleFailureHref(null, message) : '/login');
  }, [router]);

  useEffect(() => {
    if (!authReady || pathname === GOOGLE_CALLBACK_PATH) return;
    if (googleAccessCode === 'ACCOUNT_RESTRICTED') return exitGoogleAccount('restricted');
    if (googleAccessCode === 'INVALID_GOOGLE_IDENTITY' || googleAccessCode === 'AUTH_REQUIRED') return exitGoogleAccount('failed');
    if (pathname === GOOGLE_ONBOARDING_PATH) {
      if (!googleSession) router.replace('/login');
      else if (googleAccessCode === 'READY') {
        const { destination } = readGoogleDraft(googleSession.user.id);
        clearGoogleDraft(googleSession.user.id);
        router.replace(destination);
      }
    } else if (googleAccountNeedsAttention && googleAccessCode && !promptLibraryRoute) {
      router.replace(GOOGLE_ONBOARDING_PATH);
    }
  }, [authReady, exitGoogleAccount, googleAccessCode, googleAccountNeedsAttention, googleSession, pathname, promptLibraryRoute, router]);

  useEffect(() => {
    if (!authReady) return;
    if (pathname !== '/auth/callback' && pathname !== '/auth/confirm') return;
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const tokenHash = pathname === '/auth/confirm' ? (hashParams.get('token_hash') || params.get('token_hash')) : null;
    const code = params.get('code');
    const providerError = params.has('error') || params.has('error_code');
    const credential = tokenHash || code;
    const confirmationType = hashParams.get('type') || params.get('type');
    if (!credential || providerError || (pathname === '/auth/confirm' && confirmationType !== 'email' && confirmationType !== 'signup')) {
      router.replace(pathname === '/auth/callback' && params.get('next') === '/reset-password' ? '/forgot-password?error=expired' : '/verify-email?error=invalid'); return;
    }
    if (callbackHandledRef.current === credential) return;
    callbackHandledRef.current = credential;
    if (tokenHash) window.history.replaceState(window.history.state, '', '/auth/confirm');
    const verification = tokenHash ? verifySignupTokenHash(tokenHash) : exchangeCallbackCode(code!);
    void verification.then(async (result) => {
      const session = ('session' in result ? result.session : result) ?? getAuthSession();
      const user = 'user' in result ? result.user : session?.user;
      if (user?.email) setAccountEmail(user.email);
      if (user?.user_metadata?.username) setUsername(user.user_metadata.username);
      if (!session) { router.replace('/verify-email?verified=1'); return; }
      else if (!user?.user_metadata?.username) await loadAccountUsername(session.access_token, setUsername);
      const next = params.get('next');
      let destination = '/dashboard';
      if (next === '/reset-password' && pathname === '/auth/callback') destination = next;
      else if (pathname === '/auth/confirm') {
        try {
          const intended = sessionStorage.getItem('aiearn-careers-after-signup');
          sessionStorage.removeItem('aiearn-careers-after-signup');
          if (intended === '/careers/workspace?section=profile') destination = intended;
        } catch {}
      }
      router.replace(destination);
      notify(pathname === '/auth/confirm' ? 'Email Verified Successfully. You are now signed in.' : next === '/reset-password' ? 'Reset your password to finish.' : 'Email confirmed. You are now signed in.');
    }).catch(() => { router.replace(pathname === '/auth/callback' && params.get('next') === '/reset-password' ? '/forgot-password?error=expired' : '/verify-email?error=expired'); });
  }, [authReady, pathname, router]);

  useEffect(() => {
    const candidate = new URLSearchParams(window.location.search).get('ref')?.trim().toUpperCase() ?? '';
    if (/^EARN[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(candidate)) setLinkedReferralCode(candidate);
  }, []);

  const recordChat = () => {
    const prompt = chatInput.trim();
    if (!prompt || sendDisabled || getAuthSession()?.user.id !== authenticatedUserId) return;
    if (chat.sendMessage(prompt, undefined, () => setChatInput(current => current || chatInput))) setChatInput('');

  };

  const copy = async (value: string, showConfirmation = true) => {
    if (!value) { notify('Nothing to copy.'); return false; }
    let copied = false;
    try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); copied = true; } } catch { /* Try the browser fallback below. */ }
    if (!copied) {
      const field = document.createElement('textarea');
      field.value = value; field.setAttribute('readonly', '');
      field.style.position = 'fixed'; field.style.opacity = '0';
      document.body.appendChild(field); field.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      field.remove();
    }
    if (!copied) notify('Could not copy. Select and copy the value manually.');
    else if (showConfirmation) notify('Copied to clipboard.');
    return copied;
  };
  if (pathname === GOOGLE_CALLBACK_PATH) return <DiamondLoader message="Signing in with Google…" accessibleLabel="Signing in with Google"/>;
  if (pathname === GOOGLE_ONBOARDING_PATH) {
    if (googleSession && googleAccess?.email && googleAccessCode === 'PENDING' && googlePrivacyPolicyUrl) {
      return <>
        <GoogleOnboarding key={googleSession.user.id} userId={googleSession.user.id} token={googleSession.access_token}
          email={googleAccess.email} privacyPolicyUrl={googlePrivacyPolicyUrl} brand={<Brand/>}
          onTerms={() => setShowGoogleTerms(true)} onExit={exitGoogleAccount}
          onComplete={(code, rawOutcome) => {
            setGoogleAccess({ userId: googleSession.user.id, code: 'READY' });
            if (!code) return;
            const outcome = referralAttributionResult(rawOutcome);
            saveReferralAttributionState(googleSession.user.id, code, { ...outcome, attempts: 1 });
            if (outcome.outcome === 'TEMPORARY_FAILURE') savePendingReferralCode(googleSession.user.id, code);
            else clearPendingReferralCode(googleSession.user.id);
          }}/>
        {showGoogleTerms && <TermsDialog onClose={() => setShowGoogleTerms(false)}/>}
      </>;
    }
    if (googleAccessCode === 'GOOGLE_AUTH_UNAVAILABLE' || (googleAccessCode === 'PENDING' && !googlePrivacyPolicyUrl)) {
      return <main className="auth-screen"><section className="auth-card">
        <div className="auth-logo"><Brand/></div>
        <h1>Complete your profile</h1>
        <p className="error" role="alert">We couldn’t check your Google account right now.</p>
        <div className="actions">
          <Button kind="primary" onClick={() => setGoogleAccess(null)}>Try again</Button>
          <Button onClick={() => exitGoogleAccount()}>Sign out</Button>
        </div>
      </section></main>;
    }
    return <DiamondLoader message="Checking your Google account…" accessibleLabel="Checking your Google account"/>;
  }
  if (googleAccountNeedsAttention && !promptLibraryRoute) return <DiamondLoader message="Checking your Google account…" accessibleLabel="Checking your Google account"/>;
  const needsAuthRouteCheck = ['/login', '/register'].includes(pathname);
  const authPageWillRedirect = authReady && authRouteReady && needsAuthRouteCheck && Boolean(authenticatedUserId) && isAuthSessionFresh(getAuthIssuedAt());
  const protectedPageNeedsLogin = authReady && !auth && !promptLibraryRoute && pathname !== '/maintenance' && (!getAccessToken() || !authenticatedUserId);
  if ((!authReady && (!auth || needsAuthRouteCheck) && !promptLibraryRoute) || (needsAuthRouteCheck && !authRouteReady) || authPageWillRedirect || protectedPageNeedsLogin) return <DiamondLoader message={startupLoadingMessage(pathname)} accessibleLabel={startupLoadingMessage(pathname)}/>;
  if (auth) return <AuthPage googleAuthEnabled={Boolean(googlePrivacyPolicyUrl)} path={pathname} goto={goto} setUsername={setUsername} setAccountEmail={setAccountEmail} notify={notify} showPass={showPass} setShowPass={setShowPass} linkedReferralCode={linkedReferralCode}/>;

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
    ? [['Overview', '/admin'], ['Operations Center', '/admin/operations-center'], ['Careers', '/admin/careers'], ['Users', '/admin/users'], ['Team Management', '/admin/team'], ['Subscriptions', '/admin/subscriptions'], ['Manual rewards', '/admin/rewards'], ['Withdrawals', '/admin/withdrawals'], ['Payments', '/admin/payments'], ['Feedback', '/admin/feedback'], ['Notifications', '/admin/notifications'], ['Email Management', '/admin/email'], ['Blog Management', '/admin/blog'], ['Maintenance', '/admin/maintenance'], ['Games & Staking', '/admin/games-staking'], ...(promptLibraryEnabled ? [['Prompt Library','/admin/prompts']] : []), ['AI EARN Tasks & Quests', '/admin/social-tasks'], ['Community Tasks', '/admin/community-tasks'], ['AI Knowledge', '/admin/knowledge'], ['Fraud Detection', '/admin/fraud']]
    : managementRole === 'moderator'
      ? [['Operations Overview', '/moderator'], ['Users', '/moderator/users'], ['Withdrawals', '/moderator/withdrawals'], ['Payments', '/moderator/payments'], ['Task Reviews', '/moderator/community-tasks'], ['Fraud Detection', '/moderator/fraud']]
      : [];
  return <div className={`shell ${darkMode ? 'dark-mode' : ''}`}><aside className="sidebar"><Brand/><nav className="nav">{managementPath ? <>{managementLinks.map(([label, href]) => <Link key={href} href={href} className={pathname === href || (href === '/admin/games-staking' && ['/admin/prediction','/admin/diamond-flip','/admin/diamond-spin'].includes(pathname)) ? 'active' : ''}><ShieldCheck/>{label}<AdminNavBadge href={href} counts={adminNotificationCounts}/></Link>)}<Link href="/dashboard"><Home/>User Home</Link></> : <>{routes.map((item) => <Link key={item.href} href={item.href} prefetch={deferredPrefetchRoutes.has(item.href) ? false : undefined} className={pathname === item.href ? 'active' : ''}>{iconMap[item.icon]}{item.label}</Link>)}{managementRole === 'super_admin' && <Link href="/admin"><ShieldCheck/>Admin Panel</Link>}{managementRole === 'moderator' && <Link href="/moderator"><ShieldCheck/>Moderator Panel</Link>}{bootstrapAvailable && <Link href="/admin"><ShieldCheck/>Initialize Admin</Link>}</>}</nav><div className="side-bottom">{authenticatedUserId && !managementPath && <div className="side-note"><b>Active paid plans: {entitlements.activeSubscriptionCount}/3</b>{entitlements.policyActive ? 'Free is included once.' : 'Current purchase terms apply.'} Potential today: {entitlements.dailyDiamondPotential} ◆.<Link className="subtle-link" href="/premium" style={{ display: 'block', marginTop: 8 }}>Compare plans <ChevronRight size={13}/></Link></div>}{authenticatedUserId && <button className="nav" style={{ display: 'flex', width: '100%' }} onClick={() => { void logout().finally(() => { setAccountEmail(''); goto('/login'); }); }}><Settings/>Log out</button>}</div></aside>
    <main className={`main ${['/dashboard', '/wallet', '/earn-more', '/premium', '/leaderboard', '/withdraw'].includes(pathname) ? 'main-account-overview' : ''} ${pathname === '/chat' ? 'main-chat' : ''} ${managementPath ? 'main-management' : ''}`}><header className="topbar"><h1>{title}</h1><div className="top-actions">{managementPath && <Link className="admin-user-home" href="/dashboard"><Home size={16}/>User Home</Link>}{promptLibraryEnabled&&!promptLibraryRoute&&<Link href="/prompts" className="iconbtn prompt-library-shortcut" aria-label="Prompt Library" title="Prompt Library"><BookOpen size={18} aria-hidden="true"/></Link>}{authenticatedUserId ? <><NotificationBell key={authenticatedUserId}/>{username && <span className="userlabel">@{username}</span>}<button type="button" className="avatar topbar-profile-button" aria-label="Open your profile" title="Open your profile" onClick={() => goto('/settings')}><UserRound size={18}/></button></> : <Link className="btn btn-primary" href="/login">Log in</Link>}</div></header>
      <div className={`content ${pathname === '/chat' ? 'content-chat' : ''}`}>
        {entitlementsLoaded && ['/', '/premium'].includes(pathname) && <FreeRewardNotice entitlements={entitlements}/>}
        {promptLibraryRoute && promptLibraryContent}
        {managementPath && <ManagementPage promptLibraryEnabled={promptLibraryEnabled} path={pathname} role={managementRole} bootstrapAvailable={bootstrapAvailable && pathname === '/admin'} onBootstrap={bootstrap} notificationCounts={adminNotificationCounts}/>}
        {pathname === '/careers/workspace' && <CareersErrorBoundary key={authenticatedUserId}><CareersDashboard key={authenticatedUserId}/></CareersErrorBoundary>}
        {pathname === '/dashboard' && <Dashboard entitlementVerified={entitlementsLoaded} promptLibraryEnabled={promptLibraryEnabled} upgradePrompt={freeChatUpgrade} username={username} entitlements={entitlements} diamonds={diamonds} diamondsPerUsdc={diamondsPerUsdc} daily={currentChatDisplay} activePaidPlans={currentPaidPlans} entitlementUnavailable={entitlementUnavailable} retryChat={retryChat} diamondBalanceLoaded={accountBalanceLoaded} balanceUnavailable={diamondBalanceUnavailable} balanceVerifiedAt={balanceVerifiedAt} todayEarned={earnedDisplay} sendDisabled={sendDisabled} limitReached={limitReached} input={chatInput} setInput={setChatInput} send={recordChat} goto={goto} activity={accountActivity} chat={chat}/>}
        {pathname.startsWith('/earn-more/campaigns/') && <CampaignPage path={pathname}/>}
        {pathname.startsWith('/earn-more/social/') && <SocialTaskPage taskId={pathname.split('/')[3] ?? ''}/>}
        {pathname === '/earn-more/diamond-spin' && <DiamondSpinPage/>}
        {pathname === '/earn-more/stake' && <StakePage/>}
        {pathname === '/earn-more/diamond-flip' && <DiamondFlipPage view="game"/>}
        {pathname === '/earn-more/diamond-flip/liquidity' && <StakePage/>}
        {pathname.startsWith('/earn-more') && pathname !== '/earn-more/stake' && pathname !== '/earn-more/diamond-spin' && !pathname.startsWith('/earn-more/diamond-flip') && !pathname.startsWith('/earn-more/social/') && !pathname.startsWith('/earn-more/campaigns/') && <EarnMorePage view={pathname === '/earn-more/my-predictions' ? 'history' : pathname === '/earn-more/predict-number' ? 'game' : 'landing'}/>}
        {pathname === '/chat' && <Chat upgradePrompt={freeChatUpgrade} chat={chat} diamonds={accountBalanceLoaded ? diamonds : null} daily={currentChatDisplay} eligibilityVerified={entitlementsLoaded} entitlementUnavailable={entitlementUnavailable} retryChat={retryChat} sendDisabled={sendDisabled} input={chatInput} setInput={setChatInput} send={recordChat} entitlements={entitlements} limitReached={limitReached} history={mobileHistory} setHistory={setMobileHistory} notify={notify} goto={goto}/>}
        {pathname === '/wallet' && <WalletPage key={authenticatedUserId} balance={walletBalance?.userId === authenticatedUserId ? walletBalance : null} unavailable={diamondBalanceUnavailable} rate={diamondsPerUsdc} activity={walletBalance?.userId === authenticatedUserId ? activity : []}/>}
        {pathname === '/deposit' && <Deposit plans={plans} plansAvailable={plansAvailable} plansLoading={plansLoading} plansError={plansError} retryPlans={loadPlans} selectedPlan={selectedPlan} setSelectedPlan={setSelectedPlan} status={depositStatus} setStatus={setDepositStatus} notify={notify} copy={copy}/>}
        {pathname === '/withdraw' && <WithdrawalPage/>}
        {pathname === '/premium' && <MembershipPage plans={plans} promotions={promotions} plansAvailable={plansAvailable} plansLoading={plansLoading} plansError={plansError} retryPlans={loadPlans} entitlements={entitlements} entitlementsLoaded={entitlementsLoaded} subscriptions={subscriptionHistory} setSelectedPlan={setSelectedPlan} goto={goto}/>}
        {pathname === '/rewards' && <Rewards diamonds={diamonds} diamondBalanceLoaded={diamondBalanceLoaded} diamondBalanceUnavailable={diamondBalanceUnavailable} todayEarned={earnedDisplay} activity={activity} goto={goto}/>}
        {pathname === '/referrals' && <ReferralPage accessToken={typeof window !== 'undefined' ? getAccessToken() ?? undefined : undefined} refreshDiamondBalance={() => refreshDiamondBalance(true)}/>}
        {pathname === '/leaderboard' && <LeaderboardPage diamondsPerUsdc={diamondsPerUsdc}/>}
        {pathname === '/settings' && <><SettingsPage username={username} email={accountEmail} setUsername={setUsername} wallet={wallet} setWallet={setWallet} notify={notify} accessToken={typeof window !== 'undefined' ? getAccessToken() : null} managementRole={managementRole} goto={goto} darkMode={darkMode} setDarkMode={setDarkMode}/><PayoutVisibilitySetting accessToken={typeof window !== 'undefined' ? getAccessToken() : null} notify={notify}/><AboutFaqSections/><section className="card" style={{ marginTop: 18 }}><h3 className="section-title">Account</h3><p className="help" style={{ margin: '10px 0 16px' }}>Sign out of your AI EARN account on this device.</p><p className="help" style={{ margin: '0 0 14px' }}><Link className="subtle-link" href="/reward-policy">Read the Reward Policy</Link></p><Button onClick={() => { void logout().finally(() => { setAccountEmail(''); goto('/login'); }); }}><LogOut size={16}/> Log out</Button></section></>}
        {!promptLibraryRoute && !managementPath && pathname !== '/careers/workspace' && !['/dashboard', '/', '/chat', '/wallet', '/deposit', '/withdraw', '/premium', '/rewards', '/referrals', '/leaderboard', '/settings'].includes(pathname) && !pathname.startsWith('/earn-more') && <Dashboard entitlementVerified={entitlementsLoaded} promptLibraryEnabled={promptLibraryEnabled} upgradePrompt={freeChatUpgrade} username={username} entitlements={entitlements} diamonds={diamonds} diamondsPerUsdc={diamondsPerUsdc} daily={currentChatDisplay} activePaidPlans={currentPaidPlans} entitlementUnavailable={entitlementUnavailable} retryChat={retryChat} diamondBalanceLoaded={accountBalanceLoaded} balanceUnavailable={diamondBalanceUnavailable} balanceVerifiedAt={balanceVerifiedAt} todayEarned={earnedDisplay} sendDisabled={sendDisabled} limitReached={limitReached} input={chatInput} setInput={setChatInput} send={recordChat} goto={goto} activity={accountActivity} chat={chat}/>}
      </div>
    </main>{!managementPath && <MobileNav pathname={pathname} managementRole={managementRole} />}{toast && <div className="toast" role="status">{toast}</div>}
  </div>;
}

function MobileNav({ pathname, managementRole }: { pathname: string; managementRole: 'super_admin' | 'moderator' | null }) { const items = [['Home', '/dashboard', Home], ['Chat', '/chat', MessageCircle], ['Wallet', '/wallet', Wallet], ['Plans', '/premium', Crown], ['Ranks', '/leaderboard', Trophy], ['Settings', '/settings', Settings]] as Array<[string, string, typeof Home]>; if (managementRole) items.push([managementRole === 'super_admin' ? 'Admin' : 'Moderator', managementRole === 'super_admin' ? '/admin' : '/moderator', ShieldCheck]); return <nav aria-label="Primary navigation" className={`mobile-nav ${managementRole ? 'mobile-nav-staff' : ''}`}>{items.map(([label, href, Icon]) => <Link key={href} href={href} prefetch={deferredPrefetchRoutes.has(href) ? false : undefined} aria-current={pathname === href ? 'page' : undefined} className={pathname === href || (href === '/wallet' && ['/deposit', '/withdraw'].includes(pathname)) ? 'active' : ''}><Icon aria-hidden="true"/>{label}</Link>)}</nav>; }

function AnnouncementTicker({promptLibraryEnabled}:{promptLibraryEnabled:boolean}) {
  const [trending,setTrending]=useState<PromptCard|null>(null);
  useEffect(()=>{
    if (!promptLibraryEnabled) return;
    let active=true;
    void promptRequest<{announcement:PromptCard|null}>('/api/prompts?announcement=1').then(data=>{if(active) setTrending(data.announcement);}).catch(()=>{});
    return ()=>{active=false;};
  },[promptLibraryEnabled]);
  const [announcements, setAnnouncements] = useState(getAnnouncementFeed);
  const [index, setIndex] = useState(0);
  useEffect(() => subscribeAnnouncementFeed(setAnnouncements), []);
  const [selected, setSelected] = useState<Notification | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const total=announcements.length+(trending?1:0);
  const ids = announcements.map((item) => item.id).join('|')+'|'+(trending?.id??'');
  useEffect(() => { setIndex(0); }, [ids]);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(media.matches);
    update(); media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  useEffect(() => {
    if (total < 2 || reducedMotion) return;
    let timer = 0;
    const start = () => { window.clearInterval(timer); if (document.visibilityState === 'visible') timer = window.setInterval(() => setIndex((current) => (current + 1) % total), 8000); };
    start(); document.addEventListener('visibilitychange', start);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', start); };
  }, [total, reducedMotion, ids]);
  if (trending && index>=announcements.length && !selected) {
    return <Link className="announcement-ticker" href={'/prompts/'+trending.slug}><BookOpen size={16} aria-hidden="true"/>
      <span className="announcement-title">Trending AI Prompt · {trending.title}</span><ChevronRight size={16} aria-hidden="true"/></Link>;
  }
  if (!announcements.length) return null;
  const item = announcements[index] ?? announcements[0];
  const open = async () => {
    setSelected(item);
    if (item.read_at) return;
    const token = getAccessToken(); if (!token) return;
    try {
      const response = await fetch('/api/notifications', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ id: item.id }) });
      if (response.ok) markAnnouncementReadInFeed(item.id);
    } catch { /* The notification bell remains available for a later retry. */ }
  };
  return <>
    <button type="button" className="announcement-ticker" onClick={() => void open()} aria-label={`Open announcement: ${item.title}`}>
      <Megaphone size={16} aria-hidden="true"/><span className="announcement-title" key={item.id}>{item.title}</span><ChevronRight size={16} aria-hidden="true"/>
    </button>
    {selected && <div className="announcement-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}><section className="announcement-dialog" role="dialog" aria-modal="true" aria-labelledby="announcement-dialog-title"><div className="announcement-dialog-head"><Megaphone size={17}/><button type="button" className="notification-close" onClick={() => setSelected(null)} aria-label="Close announcement">Close</button></div><h2 id="announcement-dialog-title">{selected.title}</h2><NotificationMessage className="announcement-message" message={selected.message}/><small>{new Date(selected.created_at).toLocaleString()}</small></section></div>}
  </>;
}


function Dashboard({ entitlementVerified, promptLibraryEnabled, upgradePrompt, username, entitlements, diamonds, diamondsPerUsdc, daily, activePaidPlans, entitlementUnavailable, retryChat, diamondBalanceLoaded, balanceUnavailable, balanceVerifiedAt, todayEarned, sendDisabled, limitReached, input, setInput, send, goto, activity, chat }: {
  entitlementVerified: boolean; promptLibraryEnabled: boolean; upgradePrompt: FreeChatUpgrade | null; username: string; entitlements: AuthoritativeChatEntitlements;
  diamonds: string; diamondsPerUsdc: number | null; daily: DashboardSections['chat'] | null; activePaidPlans: number | null;
  entitlementUnavailable: boolean; retryChat: () => void; diamondBalanceLoaded: boolean; balanceUnavailable: boolean; balanceVerifiedAt: number | null; todayEarned: number | null;
  sendDisabled: boolean; limitReached: boolean; input: string; setInput: (s: string) => void; send: () => void; goto: (s: string) => void;
  activity: Activity[]; chat: ReturnType<typeof useDailyChat>;
}) {
  const earnMoreNotifications = useEarnMoreNotifications();
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setClock(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
  const nextUtcReset = new Date(clock);
  nextUtcReset.setUTCHours(24, 0, 0, 0);
  const resetMinutes = Math.max(0, Math.ceil((nextUtcReset.getTime() - clock) / 60_000));
  const resetCountdown = `${Math.floor(resetMinutes / 60)}h ${resetMinutes % 60}m`;
  const estimate = diamondBalanceLoaded && estimateDiamondUsdc(diamonds, diamondsPerUsdc);
  const progress = daily && daily.limit > 0 ? Math.min(100, Math.round(daily.used / daily.limit * 100)) : 0;
  return <div className="account-page dashboard-overview">
    <AnnouncementTicker promptLibraryEnabled={promptLibraryEnabled}/>
    {username && <h2 className="dashboard-welcome">@{username}</h2>}
    <section className="card dashboard-balance" aria-labelledby="dashboard-balance-heading">
      <div className="account-row"><h3 id="dashboard-balance-heading">Total Diamond balance</h3><Gem className="account-accent" size={22} aria-hidden="true"/></div>
      <div className="dashboard-balance-value"><strong className="account-value">{diamondBalanceLoaded ? formatTotalDiamonds(diamonds) : balanceUnavailable ? 'Unavailable' : '…'}</strong>{estimate && <span aria-label={`Estimated value ${estimate}`}>{estimate}</span>}</div>
      {diamondBalanceLoaded && balanceUnavailable && balanceVerifiedAt !== null && clock - balanceVerifiedAt > 300_000 &&
        <small className="help">Balance last verified {new Date(balanceVerifiedAt).toLocaleString()}</small>}
      <dl className="account-pair account-stat-divider">
        <div><dt>Total Diamonds credited today</dt><dd>{todayEarned !== null ? `+${todayEarned.toLocaleString()} ◆` : '—'}</dd></div>
        <div><dt>Active paid plans</dt><dd>{activePaidPlans ?? '—'}</dd></div>
      </dl>
    </section>
    <section className="card dashboard-activity" aria-labelledby="dashboard-activity-heading" aria-busy={!daily && !entitlementUnavailable}>
      <div className="account-row"><h3 id="dashboard-activity-heading" className="section-title">Daily Chat Activity</h3>{daily && <strong className="account-accent dashboard-chat-remaining">{daily.remaining} chats left today{entitlementUnavailable && ' at last check'}</strong>}</div>
      {daily ? <>
        <div className="account-row dashboard-chat-count"><span>{daily.used} of {daily.limit} chats used</span><span>{progress}%</span></div>
        <progress aria-label="Combined eligible chats used today" value={progress} max={100}/>
      </> : !entitlementUnavailable && <div className="dashboard-chat-skeleton" role="status" aria-label="Verifying daily chat activity"><span/><span/><span/></div>}
      {entitlementUnavailable && <p className="help" role="status">Chat allowance is temporarily unavailable. <button type="button" className="subtle-link" onClick={retryChat}>Retry</button></p>}
      <p className="account-inline help"><Clock3 size={14} aria-hidden="true"/> Resets at 00:00 UTC · in {resetCountdown}</p>
      {daily && entitlementVerified && <FreeRewardNotice entitlements={entitlements}/>}
      {entitlementVerified && entitlements.chatRewardRestricted === true &&
        <p className="notice" role="status">Subscribe to a membership to continue earning Diamonds from AI chats.</p>}
    </section>
    <div className="account-pair dashboard-actions">
      <Link className="btn btn-primary" href="/chat"><MessageCircle size={17} aria-hidden="true"/> Full Chat</Link>
      <Link className="btn dashboard-careers" href="/careers/workspace" prefetch={false}><BriefcaseBusiness size={17} aria-hidden="true"/> Careers</Link>
      <span className="earn-more-dashboard-action"><Link className="btn" href="/earn-more" aria-label={earnMoreNotifications.hasUnreadEarnMore ? 'Earn More — new activities available' : 'Earn More'}><Gamepad2 size={17} aria-hidden="true"/> Earn More</Link>{earnMoreNotifications.hasUnreadEarnMore && <span className="earn-more-dashboard-dot" aria-hidden="true"/>}</span>
    </div>
    <section className="account-chat" aria-labelledby="dashboard-chat-heading">
      <h3 id="dashboard-chat-heading" className="section-title">AI Chat</h3><div className="card chat-card"><div className="assistant-head" style={{ flexWrap: 'wrap' }}><div className="assistant-icon"><Sparkles/></div><div><strong>AI EARN Assistant</strong><small>AI EARN chat · daily history resets at 00:00 UTC</small></div><span style={{ marginLeft: 'auto' }}>{daily && entitlementVerified && <Badge>{rewardReplyLabel(entitlements)}</Badge>}</span></div><div className="dashboard-chat-preview">{chat.latestTwo.length ? chat.latestTwo.map((message) => <div key={message.id} className={`preview-line ${message.role === 'user' ? 'from-user' : ''}`}><strong>{message.role === 'user' ? 'You' : 'AI EARN'}</strong><span>{message.content ? (message.role === 'assistant' ? <ChatMessageContent content={message.content}/> : message.content) : (message.status === 'streaming' ? 'Thinking…' : 'Waiting for response…')}</span></div>) : <div className="bubble">Start a conversation. Your latest two messages will appear here.</div>}</div><FreeChatUpgradePrompt prompt={upgradePrompt} variant="home" goto={goto}/>{limitReached && !upgradePrompt && <div className="notice" role="status">Your combined eligible chat-and-reward allowance is exhausted. New messages are disabled until daily or rolling reward capacity becomes available. <Link href="/premium" className="subtle-link">Explore plans</Link></div>}{chat.error && <div className="error" role="alert" style={{ marginBottom: 10 }}>{chat.error} <Link href="/chat" className="subtle-link">Open full chat to retry</Link></div>}<div className="chat-input"><input className="input" value={input} onChange={(e) => setInput(e.target.value)} disabled={limitReached} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (!chat.isGenerating) send(); } }} aria-label="Message AI EARN" placeholder={limitReached ? 'Combined allowance exhausted' : 'Message AI EARN…'}/><button className="send" onClick={send} aria-label="Send message" disabled={sendDisabled || !input.trim()}><Send size={17}/></button></div></div>
    </section>
    <section aria-labelledby="dashboard-reward-heading">
      <div className="account-row"><h3 id="dashboard-reward-heading" className="section-title">Recent Diamond activity</h3><Link href="/wallet" className="subtle-link">My Wallet <ChevronRight size={14}/></Link></div>
      <DailyActivityTable activity={activity}/>
    </section>
  </div>;
}

function Chat({ upgradePrompt, chat, diamonds, daily, eligibilityVerified, entitlementUnavailable, retryChat, sendDisabled, input, setInput, send, entitlements, limitReached, history, setHistory, notify, goto }: { upgradePrompt: FreeChatUpgrade | null; chat: ReturnType<typeof useDailyChat>; diamonds: string | null; daily: DashboardSections['chat'] | null; eligibilityVerified: boolean; entitlementUnavailable: boolean; retryChat: () => void; sendDisabled: boolean; input: string; setInput: (s: string) => void; send: () => void; entitlements: AuthoritativeChatEntitlements; limitReached: boolean; history: boolean; setHistory: (s: boolean) => void; notify: (s: string) => void; goto: (s: string) => void }) {
  const messagesRef = useRef<HTMLDivElement>(null);
  const initialScrollDone = useRef(false);
  const userScrolled = useRef(false);
  useEffect(() => {
    if (initialScrollDone.current || !chat.activeMessages.length) return;
    initialScrollDone.current = true;
    if (userScrolled.current) return;
    requestAnimationFrame(() => {
      if (userScrolled.current) return;
      const pane = messagesRef.current;
      pane?.scrollTo({ top: pane.scrollHeight, behavior: 'auto' });
    });
  }, [chat.activeMessages.length]);
  const copyResponse = (content: string) => { void navigator.clipboard?.writeText(content); notify('Response copied'); };
  const activeSource = chat.conversations.find((conversation) => conversation.id === chat.activeConversationId)?.source;
  return <><div className="pagehead"><h2>AI Chat</h2><p>Your saved conversations from the last 30 days. Combined chat and reward allowance resets at 00:00 UTC; rolling reward capacity can return earlier.</p></div><div className="chat-layout"><aside className={`history ${history ? 'mobile-open' : ''}`}><Button kind="primary" className="btn-wide" onClick={() => { messagesRef.current?.scrollTo({ top: 0 }); chat.newChat(); setInput(''); setHistory(false); }}><Plus size={16}/> New chat</Button><p className="eyebrow" style={{ padding: '4px 10px' }}>SAVED CHATS · 30 DAYS</p>{chat.conversations.length ? chat.conversations.map((conversation) => <div key={conversation.id} className={`history-entry ${chat.activeConversationId === conversation.id ? 'selected' : ''}`}><div className="history-entry-copy"><button className="history-item" onClick={() => { chat.selectConversation(conversation.id); setHistory(false); }}>{conversation.title}</button><small>{conversation.utcDate} UTC{conversation.source === 'legacy' ? ' · Imported browser history (unverified)' : conversation.source === 'unverified' || !conversation.source ? ' · History unverified' : ''}</small></div><button className="history-delete" aria-label={`Delete ${conversation.title}`} onClick={() => { if (window.confirm('Delete this conversation from your AI EARN account?')) void chat.deleteConversation(conversation.id); }}><X size={14}/></button></div>) : <div className="help" style={{ padding: 10 }}>No saved conversations yet.</div>}<div className="notice" style={{ marginTop: 20 }}>Chat history is saved to your AI EARN account. Imported browser chats and records without server proof are marked unverified. Only the most recent 30 days are kept.</div></aside><section className="conversation"><button type="button" className="iconbtn chat-history-pinned" onClick={() => setHistory(!history)} aria-label="Conversation history" title="Conversation history"><Menu size={17}/></button><div ref={messagesRef} className="messages" onScroll={() => { userScrolled.current = true; }}><div className="chat-scroll-top"><div className="chat-assistant-header" style={{ borderBottom: '1px solid #eee', padding: '15px 18px', display: 'flex', alignItems: 'center', gap: 9 }}><div className="assistant-icon" style={{ height: 32, width: 32 }}><Sparkles size={16}/></div><b style={{ fontSize: 14 }}>AI EARN Assistant</b><span style={{ marginLeft: 'auto' }}><Badge>{activeSource === 'legacy' ? 'Imported browser history · unverified' : activeSource === 'unverified' || !activeSource && chat.activeConversationId ? 'History unverified' : activeSource === 'draft' ? 'Saving chat…' : 'AI EARN · response verified'}</Badge></span></div><div className="chat-quota"><span><b>Diamond balance:</b> {diamonds === null ? '—' : `${formatTotalDiamonds(diamonds)} ◆`}</span>{daily && <><span><b>Combined chats today:</b> {daily.used} / {daily.limit}</span><span><b>Combined eligible chats remaining:</b> {daily.remaining}{entitlementUnavailable && ' at last check'}</span><span><b>{rewardBudgetLabel(daily.policyActive)}:</b> {daily.budget.toLocaleString()} ◆</span></>}{eligibilityVerified && <><span>{rewardReplyLabel(entitlements)}</span><span><b>Active plans:</b> {entitlements.activeSubscriptionCount} active</span></>}{entitlementUnavailable ? <span role="status">Chat allowance is temporarily unavailable. <button type="button" className="subtle-link" onClick={retryChat}>Retry</button></span> : !daily && <span role="status">Checking daily chat allowance…</span>}</div></div>{chat.activeMessages.length ? chat.activeMessages.map((message) => <div key={message.id} className={`message ${message.role === 'user' ? 'user' : ''}`}><small>{message.role === 'user' ? 'You' : 'AI EARN Assistant'} · {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small>{message.content ? (message.role === 'assistant' ? <ChatMessageContent content={message.content}/> : message.content) : (message.status === 'streaming' ? <span className="typing-indicator">Thinking<span>…</span></span> : '')}{message.status === 'failed' && <div className="message-error">Response failed. {(activeSource === 'verified' || activeSource === 'draft') && message.role === 'user' && <button disabled={chat.isGenerating} onClick={() => void chat.retryMessage(message.id)}>Retry</button>}</div>}{message.status === 'stopped' && <div className="message-error">Generation stopped. {(activeSource === 'verified' || activeSource === 'draft') && message.role === 'user' && <button disabled={chat.isGenerating} onClick={() => void chat.retryMessage(message.id)}>Retry</button>}</div>}{message.role === 'assistant' && message.content && <button className="message-copy" onClick={() => copyResponse(message.content)} aria-label="Copy response"><Copy size={14}/> Copy</button>}</div>) : <div className="chat-empty"><div className="assistant-icon"><Sparkles/></div><h3>Start a new conversation</h3><p>Ask anything to begin your daily chat with AI EARN.</p></div>}{chat.error && <div className="notice" role="alert">{chat.error}</div>}<FreeChatUpgradePrompt prompt={upgradePrompt} variant="full" goto={goto}/>{limitReached && !upgradePrompt && entitlements.dailyChatLimit > 0 && <div className="notice">Your combined eligible chat-and-reward allowance is exhausted. New messages pause until daily or rolling reward capacity returns.</div>}</div><div className="composer"><textarea className="input" rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!chat.isGenerating) send(); } }} placeholder={limitReached ? 'Combined allowance exhausted' : 'Ask anything...'}/>{chat.isGenerating && <button className="send stop-send" onClick={chat.stopGeneration} aria-label="Stop generation"><X size={18}/></button>}<button className="send" onClick={send} aria-label="Send" disabled={sendDisabled || !input.trim()}><Send size={18}/></button></div></section></div></>;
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

function FreeRewardNotice({ entitlements }: { entitlements: AuthoritativeChatEntitlements }) {
  if (!entitlements.freeRollingCapReached || (entitlements.combinedChatRemaining ?? 0) > 0 || entitlements.activeSubscriptionCount > 0) return null;
  return <p className="notice" role="status">The rolling 30-day Diamond reward limit has been reached. Your remaining combined chat opportunities are restricted until earlier rewards leave the rolling window.{entitlements.freeNextEligibleAt && <> Expected next eligibility: {new Date(entitlements.freeNextEligibleAt).toLocaleString()}.</>}</p>;
}

const complimentaryFreeDaysByPlan: Partial<Record<PlanId, number>> = {
  starter: 30,
  basic: 60,
  pro: 90,
  business: 120,
  elite: 150,
};

function MembershipPage({ plans, promotions, plansAvailable, plansLoading, plansError, retryPlans, entitlements, entitlementsLoaded, subscriptions, setSelectedPlan, goto }: { plans: MembershipPlan[]; promotions: PublicSubscriptionPromotion[]; plansAvailable: boolean; plansLoading: boolean; plansError: string; retryPlans: () => Promise<void>; entitlements: AuthoritativeChatEntitlements; entitlementsLoaded: boolean; subscriptions: Array<{ id: string; planId: string; status: string; activatedAt: string; expiresAt: string }>; setSelectedPlan: (id: PlanId) => void; goto: (s: string) => void }) {
  const activePlans = new Map(entitlements.activeSubscriptions.map(subscription => [subscription.planId, subscription]));
  if (plansLoading) return <><div className="pagehead"><h2>Choose your plan</h2><p>Unlock more chats and eligible Diamond rewards.</p></div><DiamondLoader mode="content" size="small" message="Loading plans"/></>;
  if (!plansAvailable) return <><div className="pagehead"><h2>Choose your plan</h2><p>Unlock more chats and eligible Diamond rewards.</p></div><div className="notice" role="alert">{plansError.startsWith('PLAN_CATALOG_CONFIGURATION_MISSING') ? 'Membership plans are temporarily unavailable while service configuration is updated.' : plansError ? 'Plan details could not be loaded.' : 'Plan details are unavailable right now.'}{plansError && <small className="help" style={{ display: 'block', marginTop: 8 }}>Reference: {plansError}</small>}<div className="actions" style={{ marginTop: 12 }}><Button onClick={() => void retryPlans()}>Try again</Button></div></div></>;
  const slotFull = entitlements.activeSubscriptionCount >= 3;
  const effectiveAt = plans.find((item) => item.rewardPolicyEffectiveAt)?.rewardPolicyEffectiveAt;
  return <div className="account-page membership-page">
    <div className="pagehead" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
      <div><h2>Choose your plan</h2><p>Unlock more chats and eligible Diamond rewards.</p></div>
      <Link className="btn btn-primary" href="/reward-policy">Reward Policy</Link>
    </div>
    <section className="card" aria-labelledby="membership-summary-heading">
      <h3 id="membership-summary-heading" className="section-title">Your Membership</h3>
      <dl className="membership-summary">
        <div><dt>Active paid plans</dt><dd>{entitlementsLoaded ? `${entitlements.activeSubscriptionCount} of 3` : '—'}</dd></div>
        <div><dt>Combined chats/day</dt><dd>{entitlementsLoaded ? entitlements.dailyChatLimit.toLocaleString() : '—'}</dd></div>
        <div><dt>Reward budget left</dt><dd>{entitlementsLoaded && entitlements.policyActive ? `${entitlements.dailyDiamondPotential.toLocaleString()} ◆` : '—'}</dd></div>
      </dl>
      <p className="help">{entitlements.policyActive ? 'Free is included once and uses no paid slot.' : 'Free uses no paid slot. Current subscription terms apply.'}</p>
      {slotFull && <p className="notice" role="status">All three paid slots are in use. You can add another plan when a slot opens.</p>}
    </section>
    {plans.some((item) => item.rewardPolicyUpcoming) && effectiveAt && <div className="notice" role="status">A reward policy change is scheduled for {new Date(effectiveAt).toLocaleString(undefined, { timeZone: 'UTC' })} UTC. The cards show current benefits.</div>}
    <div className="plan-grid">{plans.map((item) => {
      const isFree = item.id === 'free';
      const current = isFree ? undefined : activePlans.get(item.id as Exclude<PlanId, 'free'>);
      const actionState = current ? 'active' : isFree ? 'included' : !item.enabled ? 'unavailable' : slotFull ? 'limit' : entitlementsLoaded ? 'available' : 'checking';
      const expired = !isFree && !current && subscriptions.some((subscription) => subscription.planId === item.id &&
        (subscription.status === 'expired' || Date.parse(subscription.expiresAt) <= Date.now()));
      const popular = item.id === 'pro';
      const offer = promotions.find((promotion) => promotion.planId === item.id);
      const discountCents = !offer ? 0 : offer.discountType === 'percentage' ? Math.floor(item.monthlyPriceUsdc * 100 * offer.discountValue / 100) : Math.round(offer.discountValue * 100);
      const sale = item.monthlyPriceUsdc * 100 - discountCents;
      const totalChats = item.totalChatsPerUtcDay ?? item.maxChatsPerUtcDay;
      const totalDiamonds = item.totalDiamondsPerUtcDay ?? item.diamondsPerEligibleChat * item.maxChatsPerUtcDay;
      const complimentaryFreeDays = complimentaryFreeDaysByPlan[item.id];
      const includesFree = !isFree && item.paidChatsPerUtcDay != null && item.dailyDiamondBudget != null &&
        item.totalChatsPerUtcDay != null && item.totalDiamondsPerUtcDay != null;
      const canBuy = actionState === 'available';
      return <article key={item.id} className={`card plan membership-plan ${popular ? 'featured' : ''}`}>
        <div className="account-row membership-plan-heading">
          <h3>{item.name}</h3>
          <div>{popular && <Badge>Popular</Badge>}{isFree ? <Badge good>Included</Badge> : current ? <Badge good>Active</Badge> : !item.enabled ? <Badge>Unavailable</Badge> : canBuy ? <Badge>Available</Badge> : slotFull ? <Badge>Slots full</Badge> : null}</div>
        </div>
        <p className="plan-price">{offer ? <><s>${item.monthlyPriceUsdc}</s> <b>${(sale / 100).toFixed(2)}</b></> : isFree ? '$0' : `$${item.monthlyPriceUsdc}`} <small>{isFree ? 'USDC' : 'USDC / 30 days'}</small></p>
        {offer && <small className="help">{offer.discountType === 'percentage' ? `${offer.discountValue}% off` : `$${offer.discountValue} off`} · {offer.bannerText || offer.name} · ends {new Date(offer.endAt).toLocaleDateString()}</small>}
        <dl className="account-pair membership-plan-benefits">
          <div><dt>Total chats/day</dt><dd>{totalChats.toLocaleString()}</dd>{includesFree && <small>{item.paidChatsPerUtcDay} {item.name} + {totalChats - item.paidChatsPerUtcDay!} Free</small>}</div>
          <div><dt>Eligible Diamonds/day</dt><dd>{totalDiamonds.toLocaleString()} ◆</dd>{includesFree && <small>{item.dailyDiamondBudget} {item.name} + {totalDiamonds - item.dailyDiamondBudget!} Free</small>}</div>
        </dl>
        <div className="plan-stat"><span>Referral limit</span><b>{item.referralLimit === null ? 'Unlimited' : item.referralLimit}</b></div>
        {complimentaryFreeDays && <div className="plan-stat"><span>Complimentary Free access after expiry</span><b>{complimentaryFreeDays} days</b></div>}
        {current && <p className="help">Expires {new Date(current.expiresAt).toLocaleString()}</p>}
        {expired && <p className="help">Previous subscription expired.</p>}
        {actionState === 'active' ? <Button className="btn-wide plan-action-disabled" disabled>Active subscription</Button>
          : actionState === 'included' ? <Button className="btn-wide plan-action-disabled" disabled>Always included</Button>
            : actionState === 'unavailable' ? <Button className="btn-wide plan-action-disabled" disabled>Unavailable</Button>
              : actionState === 'limit' ? <Button className="btn-wide plan-action-disabled" disabled>Plan limit reached</Button>
                : actionState === 'checking' ? <Button className="btn-wide plan-action-disabled" disabled>Eligibility unavailable</Button>
                : <Button kind="primary" className="btn-wide plan-action-available" onClick={() => { setSelectedPlan(item.id); goto('/deposit'); }}>Add subscription</Button>}
      </article>;
    })}</div>
    <details className="card membership-rules">
      <summary>How subscriptions work</summary>
      <p>Up to three different paid plans can run at the same time. Each lasts 30 days and expires independently. You can purchase an eligible plan when a slot opens.</p>
      <p>{entitlements.policyActive ? 'Each paid card shows that plan paired with Free. Your combined allowance counts Free once. Diamond rewards depend on eligibility and applicable caps.' : 'The cards show current plan allowances. Free applies when you have no active paid plan under the current reward policy.'}</p>
    </details>
    {subscriptions.some((subscription) => subscription.status !== 'active' || Date.parse(subscription.expiresAt) <= Date.now()) && <div className="card" style={{ marginTop: 16 }}>
      <h3 className="section-title">Subscription history</h3><div className="subscription-list">{subscriptions.filter((subscription) => subscription.status !== 'active' || Date.parse(subscription.expiresAt) <= Date.now()).map((subscription) => <div className="subscription-row" key={subscription.id}>
        <div><b>{plans.find((plan) => plan.id === subscription.planId)?.name ?? subscription.planId}</b><span>{new Date(subscription.activatedAt).toLocaleString()} – {new Date(subscription.expiresAt).toLocaleString()}</span></div>
        <div><small>Status</small><b>{Date.parse(subscription.expiresAt) <= Date.now() ? 'Expired' : subscription.status}</b></div>
      </div>)}</div>
    </div>}
  </div>;
}

function DepositAddress({ address, copy }: { address: string; copy: (value: string, showConfirmation?: boolean) => Promise<boolean> }) {
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const copied = copiedAt !== null;

  useEffect(() => {
    if (copiedAt === null) return;
    const timeout = window.setTimeout(() => setCopiedAt(null), 2400);
    return () => window.clearTimeout(timeout);
  }, [copiedAt]);

  async function copyAddress() {
    setCopiedAt(await copy(address, false) ? Date.now() : null);
  }

  return <div className="field">
    <label htmlFor="deposit-receiving-address">Deposit address</label>
    <div className="deposit-address-row">
      <input id="deposit-receiving-address" value={address} title={address} readOnly aria-describedby="deposit-address-help"/>
      <button type="button" className="deposit-address-copy" onClick={() => void copyAddress()} disabled={!address}
        aria-label="Copy deposit address" title={copied ? 'Copied' : 'Copy deposit address'}>
        {copied ? <Check size={18} aria-hidden="true"/> : <Copy size={18} aria-hidden="true"/>}
      </button>
      <span className="deposit-address-feedback" role="status">{copied ? 'Copied' : ''}</span>
    </div>
    <small id="deposit-address-help" className="help">Send native USDC on Solana mainnet to this address.</small>
  </div>;
}

function Deposit({ plans, plansAvailable, plansLoading, plansError, retryPlans, selectedPlan, setSelectedPlan, status, setStatus, notify, copy }: { plans: MembershipPlan[]; plansAvailable: boolean; plansLoading: boolean; plansError: string; retryPlans: () => Promise<void>; selectedPlan: PlanId; setSelectedPlan: (id: PlanId) => void; status: string; setStatus: (s: string) => void; notify: (s: string) => void; copy: (value: string, showConfirmation?: boolean) => Promise<boolean> }) {
  const [intent, setIntent] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [txSignature, setTxSignature] = useState('');
  const [senderDetails, setSenderDetails] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [showManualReview, setShowManualReview] = useState(false);
  const [clockMs, setClockMs] = useState(() => Date.now());
  useEffect(() => { if (intent?.status === 'approved') window.dispatchEvent(new Event('subscription-entitlements-changed')); }, [intent?.status]);
  const paidPlans = plans.filter((item) => item.enabled && item.monthlyPriceUsdc > 0);
  const chosen = paidPlans.find((item) => item.id === selectedPlan) ?? paidPlans[0] ?? null;
  useEffect(() => {
    const id = typeof intent?.id === 'string' ? intent.id : '';
    if (!id || ['approved','rejected','expired','cancelled'].includes(String(intent?.status))) return;
    let inFlight = false;
    const controller = new AbortController();
    const refresh = async () => {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
      const token = getAccessToken(); if (!token) return;
      const response = await fetch(`/api/payments/${id}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
      const data = await response.json(); if (!controller.signal.aborted && response.ok && data.intent) setIntent(data.intent);
      } catch { /* Keep the current intent; manual status checks remain available. */ }
      finally { inFlight = false; }
    };
    const timer = window.setInterval(() => void refresh(), 10000);
    document.addEventListener('visibilitychange', refresh);
    void refresh(); return () => { window.clearInterval(timer); controller.abort(); document.removeEventListener('visibilitychange', refresh); };
  }, [intent?.id, intent?.status]);
  useEffect(() => {
    if (!intent?.expires_at) return;
    const timer = window.setInterval(() => setClockMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [intent?.expires_at]);
  const createRequest = async () => {
    const token = getAccessToken(); if (!token) { setStatus('Sign in before requesting a payment address.'); return; }
    setBusy(true); setStatus('');
    try {
      if (!chosen) throw new Error('PLAN_CATALOG_UNAVAILABLE');
      const response = await fetch('/api/payments/create-intent', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ planId: chosen.id, promoCode: promoCode.trim() || undefined, idempotencyKey: crypto.randomUUID() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.message || data.code || 'PAYMENT_REQUEST_FAILED');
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
  const checkOnchainPayment = async () => {
    const token = getAccessToken(); const id = typeof intent?.id === 'string' ? intent.id : '';
    if (!token || !id) { setStatus('Sign in and open a payment request before checking the chain.'); return; }
    setBusy(true); setStatus('Checking recent finalized Solana transfers…');
    try {
      const response = await fetch(`/api/payments/${id}/check`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const data = await response.json(); if (!response.ok) throw new Error(data.code || 'PAYMENT_CHECK_UNAVAILABLE');
      const refreshed = await fetch(`/api/payments/${id}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const current = await refreshed.json(); if (refreshed.ok && current.intent) setIntent(current.intent);
      setStatus(data.status === 'approved'
        ? 'Payment verified on Solana. Your subscription is active.'
        : data.status === 'manual_review'
          ? 'The transfer was found and sent for administrator review.'
          : 'No exact matching finalized transfer was found in the recent transactions. If you sent the payment, try again shortly or submit its transaction signature.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'PAYMENT_CHECK_UNAVAILABLE'); }
    finally { setBusy(false); }
  };
  const submitSenderDetails = async () => {
    const token = getAccessToken(); const id = typeof intent?.id === 'string' ? intent.id : '';
    if (!token || !id || senderDetails.trim().length < 10) { setStatus('Enter at least 10 characters describing your transfer.'); return; }
    setBusy(true); setStatus('');
    try {
      const response = await fetch(`/api/payments/${id}/manual-review`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ senderDetails: senderDetails.trim() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.message || data.code || 'PAYMENT_REVIEW_SUBMISSION_FAILED');
      setSenderDetails(''); setStatus('Your information was sent to the administrator for manual review. This report does not confirm payment; review target is within 24 hours.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not send information for review.'); }
    finally { setBusy(false); }
  };
  const rawBaseUnits = intent?.amount_usdc_base_units;
  const baseUnits = typeof rawBaseUnits === 'string' && /^\d+$/.test(rawBaseUnits)
    ? BigInt(rawBaseUnits)
    : typeof rawBaseUnits === 'number' && Number.isSafeInteger(rawBaseUnits) && rawBaseUnits >= 0
      ? BigInt(rawBaseUnits)
      : null;
  const amount = baseUnits === null ? null : `${baseUnits / 1_000_000n}.${String(baseUnits % 1_000_000n).padStart(6,'0')}`;
  const address = String(intent?.receiving_wallet || '');
  const paymentStatus = String(intent?.status || '');
  const expiryMs = typeof intent?.expires_at === 'string' ? Date.parse(intent.expires_at) : Number.NaN;
  const remainingSeconds = Number.isFinite(expiryMs) ? Math.max(0, Math.ceil((expiryMs - clockMs) / 1000)) : null;
  const countdown = remainingSeconds === null ? 'Unavailable' : remainingSeconds === 0 ? 'Expired' : (() => {
    const days = Math.floor(remainingSeconds / 86_400);
    const hours = Math.floor((remainingSeconds % 86_400) / 3_600);
    const minutes = Math.floor((remainingSeconds % 3_600) / 60);
    const seconds = remainingSeconds % 60;
    return days > 0 ? `${days}d ${hours}h ${minutes}m ${seconds}s` : hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : `${minutes}m ${seconds}s`;
  })();
  if (plansLoading) return <><div className="pagehead"><h2>Subscribe with USDC</h2><p>Pay the exact quoted amount for automatic plan activation.</p></div><DiamondLoader mode="content" size="small" message="Loading plans"/></>;
  if (!plansAvailable) return <><div className="pagehead"><h2>Subscribe with USDC</h2><p>Pay the exact quoted amount for automatic plan activation.</p></div><div className="notice" role="alert">{plansError.startsWith('PLAN_CATALOG_CONFIGURATION_MISSING') ? 'Subscription payments are temporarily unavailable while service configuration is updated.' : plansError ? 'Subscription plan settings could not be loaded.' : 'Subscription plan settings are unavailable.'}{plansError && <small className="help" style={{ display: 'block', marginTop: 8 }}>Reference: {plansError}</small>}<div className="actions" style={{ marginTop: 12 }}><Button onClick={() => void retryPlans()}>Try again</Button></div></div></>;
  return <><div className="pagehead"><h2>Subscribe with USDC</h2><p>Pay the exact server verified quote for automatic plan activation.</p></div><div className="mobile-shortcuts mobile-wallet-shortcut"><div><b>Wallet</b><span>Your wallet actions are here.</span></div><Link className="btn" href="/wallet"><Wallet size={16}/> My Wallet</Link></div>{!plansAvailable || !chosen ? <div className="notice">Subscription plan settings are unavailable. Try again shortly.</div> : <div className="grid2"><section className="card form-card" style={{ maxWidth: 'none' }}><h3 className="section-title" style={{ marginBottom: 20 }}>Payment request</h3><div className="form"><div className="field"><label>Membership plan</label><select className="input" value={chosen.id} disabled={Boolean(intent)} onChange={(e) => setSelectedPlan(e.target.value as PlanId)}>{paidPlans.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.monthlyPriceUsdc} USDC / 30 days</option>)}</select></div><Field label="Regular plan price" value={`${chosen.monthlyPriceUsdc.toFixed(2)} USDC`} disabled/>{!intent && <Field label="Promotion code (optional)" value={promoCode} onChange={setPromoCode} placeholder="Enter a coupon code"/>}<Field label="Network" value="Solana mainnet-beta" disabled/>{intent ? <><div className="notice"><b>Regular price: ${(Number(intent.regular_price_usd_cents || chosen.monthlyPriceUsdc * 100)/100).toFixed(2)} USDC</b>{Number(intent.discount_amount_usd_cents || 0) > 0 && <><br/><b>Promotion discount: −${(Number(intent.discount_amount_usd_cents)/100).toFixed(2)} USDC</b><br/><b>Final subscription price: ${(Number(intent.final_price_usd_cents)/100).toFixed(2)} USDC</b></>}</div><div className="payment-amount-panel" role="status"><span>Exact USDC amount to deposit</span><strong>{amount ? `${amount} USDC` : "Unavailable"}</strong><p>Send this exact amount of native USDC on Solana mainnet for faster automatic verification. Different amounts may need manual review.</p><Button disabled={!amount} onClick={() => { if (amount) void copy(amount); }}>Copy exact USDC amount</Button></div><DepositAddress key={address} address={address} copy={copy}/>{(paymentStatus === 'pending' || paymentStatus === 'expired') && <div className="form"><small className="help">After sending the exact USDC amount, tap below to check the finalized Solana transfer.</small><Button disabled={busy} onClick={() => void checkOnchainPayment()}>{busy ? "Checking recent transfers…" : "I’ve paid — check Solana"}</Button><small className="help">Only an exact verified match can activate automatically.</small></div>}<div className="section-row"><Badge good={paymentStatus === 'approved'}>{paymentStatus === 'approved' ? 'Plan active' : paymentStatus.replaceAll('_',' ')}</Badge><small aria-live="off">{remainingSeconds === 0 ? "Expired" : `Expires in ${countdown}`}</small></div>{paymentStatus !== "approved" && <><button type="button" className="btn payment-manual-review-toggle" aria-expanded={showManualReview} onClick={() => setShowManualReview((open) => !open)}>{showManualReview ? "Close manual review" : "Submit a transaction hash or deposit wallet for manual review (optional)"}</button>{showManualReview && <div className="payment-manual-review form" style={{ marginTop: 12 }}><p className="help">Use this only if automatic detection missed your transfer, the sent amount differed, or your payment has not appeared after 30 minutes.</p><Field label="Transaction hash / signature" placeholder="Paste the transaction signature from your wallet" value={txSignature} onChange={setTxSignature} help="A finalized transaction signature lets us verify your transfer."/><Button disabled={busy || !txSignature.trim()} onClick={() => void submitForReview()}>{busy ? "Verifying…" : "Submit transaction for review"}</Button><div className="field"><label htmlFor="payment-sender-details">Other sender or transfer information</label><textarea id="payment-sender-details" className="input" rows={5} maxLength={3000} value={senderDetails} onChange={(event) => setSenderDetails(event.target.value)} placeholder="For example: exchange or wallet used, sender wallet address, withdrawal reference, amount sent, and approximate date and time."/><small className="help">The administrator will also receive your account email and username. Do not include passwords, recovery phrases, or private keys.</small></div><Button disabled={busy || senderDetails.trim().length < 10} onClick={() => void submitSenderDetails()}>{busy ? "Submitting…" : "Send information for manual review"}</Button></div>}</>}<div className="actions"><Button onClick={() => { setIntent(null); setTxSignature(''); setStatus(''); }}>New request</Button></div></> : <Button kind="primary" className="btn-wide" disabled={busy} onClick={() => void createRequest()}>{busy ? 'Creating verified quote…' : `Create ${chosen.name} payment request`}</Button>}{status && <div className="notice" role="status">{status}</div>}</div></section><div className="card"><h3 className="section-title">How deposit review works</h3><p className="help" style={{ lineHeight: 1.75 }}>Exact, verified payments activate the plan automatically after Solana finalizes the transfer. If the amount does not match, submit the transaction signature and an administrator will review it; the target is within 24 hours.</p><div className="notice">Only send native USDC on Solana mainnet to the address shown for your active request. Copy the exact amount to avoid delays.</div></div></div>}</>;
}

function Rewards({ diamonds, diamondBalanceLoaded, diamondBalanceUnavailable, todayEarned, activity, goto }: { diamonds: string; diamondBalanceLoaded: boolean; diamondBalanceUnavailable: boolean; todayEarned: number | null; activity: Activity[]; goto: (s: string) => void }) { return <><div className="pagehead"><h2>Diamond Rewards</h2><p>Your balance and activity are loaded from the account reward records.</p></div><div className="grid2"><div className="card balance"><div className="card-label">Total Diamond Balance <Diamond/></div><div className="big-number">{diamondBalanceLoaded ? formatTotalDiamonds(diamonds) : '—'} ◆</div><div className="card-foot">Includes admin gifts and reserved diamonds; completed withdrawals reduce this total.{diamondBalanceUnavailable ? ' Balance refresh failed; retrying automatically.' : ''}</div></div><div className="card"><div className="card-label">Today’s Diamonds <CalendarDays/></div><div className="big-number">{todayEarned === null ? '—' : `+${todayEarned.toLocaleString()} ◆`}</div><div className="card-foot">Today’s confirmed activity, based on UTC.</div></div></div><div className="actions"><Button kind="primary" disabled={!diamondBalanceLoaded} onClick={() => goto('/withdraw')}><Gift/> Redeem diamonds</Button><Button onClick={() => goto('/chat')}><MessageCircle/> Start a chat</Button></div><div className="card" style={{ marginBottom: 22 }}><h3 className="section-title">When diamonds are credited</h3><p className="help" style={{ lineHeight: 1.8 }}>Only a completed chat response can earn chat diamonds. The server enforces daily chat limits, plan rates, and earning caps before crediting the wallet. Admin gifts are recorded with an administrator and reason. A verified plan payment activates plan benefits; it does not directly mint diamonds.</p><div className="notice">Chat earnings are capped by the active plan. Failed or repeated requests cannot credit the same chat twice.</div></div><div className="section-row"><h3 className="section-title">Diamond activity</h3></div><ActivityTable activity={activity}/></>; }

type ReferralDashboardData = {
  code: string | null;
  referralCount: number;
  limit: number | null;
  unlimited: boolean;
  remaining: number | null;
  newReferralsLocked: boolean;
  activeEarningReferrals: number;
  pendingFractionalUnits: string;
  claimableDiamonds: string;
  claimedDiamonds: string;
  claimEligible: boolean;
  lifetimeCommissionFractionalUnits: string;
  referrals: Array<{ displayName: string; joinedAt: string; earningRecently: boolean; commissionFractionalUnits: string }>;
  settlements: Array<{ date: string; eligibleCommissionFractionalUnits: string; diamondsCredited: number; fractionalUnitsCarriedForward: number; status: string }>;
};
const formatReferralDiamonds = (units: string) => {
  try { const value = BigInt(units); return `${(value / 10n).toLocaleString()}.${value % 10n} ◆`; }
  catch { return '0.0 ◆'; }
};

function ReferralPage({ accessToken, refreshDiamondBalance }: { accessToken?: string; refreshDiamondBalance: () => Promise<void> }) {
  const [data, setData] = useState<ReferralDashboardData | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [loading, setLoading] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [claimNotice, setClaimNotice] = useState('');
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
  const claim = async () => {
    if (!accessToken || claiming || !data?.claimEligible || BigInt(data.claimableDiamonds || '0') <= 0n) return;
    setClaiming(true); setClaimError(''); setClaimNotice('');
    try {
      const response = await fetch('/api/referrals/claim', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' });
      const result = await response.json().catch(() => ({})) as { diamonds?: string; message?: string };
      if (!response.ok) throw new Error(result.message || 'Referral rewards could not be claimed. Please try again.');
      const credited = BigInt(result.diamonds || '0');
      if (credited <= 0n) throw new Error('No referral rewards were available to claim.');
      setClaimNotice(`${credited.toLocaleString()} ◆ added to your diamond balance.`);
      await Promise.all([load(), refreshDiamondBalance()]);
    } catch (cause) {
      setClaimError(cause instanceof Error ? cause.message : 'Referral rewards could not be claimed. Please try again.');
    } finally { setClaiming(false); }
  };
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
    <aside className="referral-policy" aria-labelledby="referral-policy-title">
      <TriangleAlert size={17} aria-hidden="true"/>
      <div>
        <strong id="referral-policy-title">Referral Policy</strong>
        <p>Using multiple accounts to manipulate Free rewards or referral commissions is strictly prohibited. Accounts involved in such activities may be suspended or permanently banned.</p>
      </div>
    </aside>
    {!accessToken ? <div className="notice"><b>Sign in to view your referral details.</b> Your code, referral counts, and rewards are private to your account.</div> : error ? <div className="notice" role="alert"><b>Could not load referral information.</b> {error} <button className="subtle-link" onClick={() => void load()} disabled={loading}>Try again</button></div> : !data && <div className="notice" role="status">Loading your referral account…</div>}
    <div className="three"><div className="mini-card"><small>Total direct referrals</small><b>{data ? data.referralCount.toLocaleString() : '—'}</b><small>{data ? `${data.activeEarningReferrals} earned eligible chat diamonds in the last 30 days` : 'Your referral count'}</small></div><div className="mini-card"><small>Referral allowance</small><b>{data ? allowance : '—'}</b></div><div className="mini-card"><small>Total referral rewards earned</small><b>{data ? formatReferralDiamonds(data.lifetimeCommissionFractionalUnits) : '—'}</b><small>Includes settled and pending commissions</small></div></div>
    <section className="card" style={{ marginTop: 18 }}><h3 className="section-title">Referral rewards</h3><div className="three"><div className="mini-card"><small>Pending · not yet settled</small><b>{data ? formatReferralDiamonds(data.pendingFractionalUnits) : '—'}</b></div><div className="mini-card"><small>Available to claim</small><b>{data ? `${BigInt(data.claimableDiamonds).toLocaleString()} ◆` : '—'}</b></div><div className="mini-card"><small>Previously claimed</small><b>{data ? `${BigInt(data.claimedDiamonds).toLocaleString()} ◆` : '—'}</b></div></div><Button kind="primary" className="btn-wide" style={{ marginTop: 16 }} disabled={!data || claiming || !data.claimEligible || BigInt(data.claimableDiamonds || '0') <= 0n} onClick={() => void claim()}>{claiming ? 'Claiming referral rewards…' : 'Claim Referral Rewards'}</Button>{!data?.claimEligible && data && <p className="help" role="status" style={{ marginTop: 10 }}>Verify your account before claiming referral rewards.</p>}{claimError && <p className="error" role="alert">{claimError}</p>}{claimNotice && <p className="notice" role="status" style={{ marginTop: 10 }}>{claimNotice}</p>}</section>
    <div className="grid2" style={{ marginTop: 18 }}><section className="card"><h3 className="section-title">Your referral code</h3><p className="help" style={{ lineHeight: 1.7 }}>Share your code or link. Attribution is recorded after a referred user verifies their account.</p><div className="wallet-placeholder">{data?.code ?? (loading ? 'Loading…' : 'Not available')}</div><div className="actions" style={{ marginTop: 14 }}><Button disabled={!data?.code} onClick={() => data?.code && void copy(data.code, 'Referral code')}><Copy size={15}/> Copy code</Button><Button kind="primary" disabled={!referralLink} onClick={() => referralLink && void copy(referralLink, 'Referral link')}><Copy size={15}/> Copy referral link</Button></div>{copied && <small className="help" role="status">{copied}</small>}{data?.newReferralsLocked && <div className="notice" style={{ marginTop: 12 }}>Your current referral allowance is full. Upgrade your active plan to increase the limit.</div>}</section><section className="card"><h3 className="section-title">Daily rewards</h3><p className="help" style={{ lineHeight: 1.7 }}>You earn 10% of eligible chat diamonds generated by direct referrals. The referred user keeps all of their chat diamonds. Fractional commissions carry forward; whole diamonds become available to claim after the daily UTC settlement.</p><Badge>Daily settlement · 00:00 UTC, with hourly retries</Badge></section></div>
    <div className="card" style={{ marginTop: 18 }}><h3 className="section-title">Referral limits</h3><div className="plan-stat"><span>Free</span><b>5 direct referrals</b></div><div className="plan-stat"><span>Starter</span><b>20 direct referrals</b></div><div className="plan-stat"><span>Basic</span><b>50 direct referrals</b></div><div className="plan-stat"><span>Pro, Business, Elite</span><b>Unlimited</b></div><p className="help" style={{ marginTop: 12 }}>With multiple active plans, the highest active tier sets your limit. Existing relationships and eligible commissions remain after a plan expires.</p></div>
    <div className="section-row"><h3 className="section-title">Your direct referrals</h3></div><div className="tablewrap"><table className="table"><thead><tr><th>Referral</th><th>Joined</th><th>Recent eligible activity</th><th>Commission earned</th></tr></thead><tbody>{data?.referrals.length ? data.referrals.map((item, index) => <tr key={`${item.displayName}-${index}`}><td>{item.displayName}</td><td>{new Date(item.joinedAt).toLocaleDateString()}</td><td>{item.earningRecently ? 'Active · last 30 days' : 'No eligible chat in last 30 days'}</td><td>{formatReferralDiamonds(item.commissionFractionalUnits)}</td></tr>) : <tr><td colSpan={4}>{data ? 'No direct referrals yet. Share your link to get started.' : loading ? 'Loading referrals…' : 'Sign in to view referrals.'}</td></tr>}</tbody></table></div>
    <div className="section-row"><h3 className="section-title">Daily settlement history</h3></div><div className="tablewrap"><table className="table"><thead><tr><th>UTC date</th><th>Commission settled</th><th>Diamonds made available</th><th>Status</th></tr></thead><tbody>{data?.settlements.length ? data.settlements.map((item) => <tr key={item.date}><td>{item.date}</td><td>{formatReferralDiamonds(item.eligibleCommissionFractionalUnits)}</td><td>{Number(item.diamondsCredited).toLocaleString()} ◆</td><td><Badge good={item.status === 'complete'}>{item.status}</Badge></td></tr>) : <tr><td colSpan={4}>{data ? 'No daily settlements yet. Pending commission appears above.' : loading ? 'Loading settlements…' : 'Sign in to view settlements.'}</td></tr>}</tbody></table></div>
  </>;
}

function SettingsPage({ username, email, setUsername, wallet, setWallet, notify, accessToken, managementRole, goto, darkMode, setDarkMode }: { username: string; email: string; setUsername: (s: string) => void; wallet: string; setWallet: (s: string) => void; notify: (s: string) => void; accessToken: string | null; managementRole: 'super_admin' | 'moderator' | null; goto: (path: string) => void; darkMode: boolean; setDarkMode: (enabled: boolean) => void }) {
  const [name, setName] = useState(username);
  useEffect(() => setName(username), [username]);
  const [productNotifications, setProductNotifications] = useState(true);
  const [emailUpdates, setEmailUpdates] = useState(true);
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const [marketingTopics, setMarketingTopics] = useState<NewsletterTopic[]>([]);
  const [marketingConsentAt, setMarketingConsentAt] = useState<string | null>(null);
  const [marketingPreferencesLoaded, setMarketingPreferencesLoaded] = useState(false);
  const [marketingPreferencesAvailable, setMarketingPreferencesAvailable] = useState(false);
  const [marketingPreferenceError, setMarketingPreferenceError] = useState('');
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

  useEffect(() => {
    let active = true;
    setMarketingPreferencesLoaded(false); setMarketingPreferencesAvailable(false); setMarketingPreferenceError('');
    if (!accessToken) { setMarketingOptIn(false); setMarketingTopics([]); setMarketingConsentAt(null); setMarketingPreferencesLoaded(true); return () => { active = false; }; }
    void fetch('/api/profile/email-preferences', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { marketingOptIn?: boolean; topics?: string[]; consentAt?: string | null; verifiedEmail?: boolean; code?: string };
        if (!response.ok) throw new Error(data.code === 'AUTH_REQUIRED' ? 'Verify your account email before managing marketing updates.' : 'Email preferences could not be loaded.');
        if (data.verifiedEmail !== true) throw new Error('A verified email address is required to manage marketing updates.');
        if (active) { setMarketingOptIn(data.marketingOptIn === true); setMarketingTopics(parseTopics(data.topics) ?? []); setMarketingConsentAt(data.consentAt ?? null); setMarketingPreferencesAvailable(true); }
      }).catch((error) => { if (active) setMarketingPreferenceError(error instanceof Error ? error.message : 'Email preferences could not be loaded.'); })
      .finally(() => { if (active) setMarketingPreferencesLoaded(true); });
    return () => { active = false; };
  }, [accessToken]);

  const saveMarketingPreference = async (topics: NewsletterTopic[]) => {
    if (!accessToken || !marketingPreferencesAvailable) return;
    setSettingsBusy(true); setMarketingPreferenceError('');
    try {
      const response = await fetch('/api/profile/email-preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ topics }) });
      const data = await response.json().catch(() => ({})) as { marketingOptIn?: boolean; topics?: string[]; consentAt?: string | null; verifiedEmail?: boolean; code?: string };
      if (!response.ok) throw new Error(data.code === 'MARKETING_SUPPRESSED' ? 'This address is suppressed from marketing delivery and cannot be resubscribed.' : data.code === 'VERIFIED_EMAIL_REQUIRED' ? 'A verified email address is required to manage marketing updates.' : 'Email preference could not be saved.');
      if (data.verifiedEmail !== true) throw new Error(data.code === 'MARKETING_SUPPRESSED' ? 'This address is suppressed from marketing delivery and cannot be resubscribed.' : 'A verified email address is required to manage marketing updates.');
      setMarketingOptIn(data.marketingOptIn === true); setMarketingTopics(parseTopics(data.topics) ?? []); setMarketingConsentAt(data.consentAt ?? null);
      notify(topics.length ? 'Marketing consent saved.' : 'Marketing emails turned off.');
    } catch (error) { setMarketingPreferenceError(error instanceof Error ? error.message : 'Email preference could not be saved.'); }
    finally { setSettingsBusy(false); }
  };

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

  const changeTheme = (enabled: boolean) => {
    persistThemePreference(enabled ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark-mode', enabled);
    setDarkMode(enabled);
  };

  return <><div className="pagehead"><h2>Settings</h2><p>Manage your profile and preferences.</p></div><div className="settings-layout">
    <div className="settings-column settings-column-left">
    <section className="card mobile-shortcuts mobile-settings-shortcuts"><h3 className="section-title">Quick links</h3><Button onClick={() => goto('/referrals')}><Users size={16}/> Referrals</Button><Button onClick={() => goto('/roadmap')}><MapIcon size={16}/> Roadmap</Button><a className="btn" href="https://x.com/AiearnChat" target="_blank" rel="noopener noreferrer">X: @AiearnChat</a><a className="btn" href="mailto:Aiearnchat@gmail.com">Aiearnchat@gmail.com</a>{managementRole === 'super_admin' && <Button onClick={() => goto('/admin')}><ShieldCheck size={16}/> Admin panel</Button>}{managementRole === 'moderator' && <Button onClick={() => goto('/moderator')}><ShieldCheck size={16}/> Moderator</Button>}</section>
    <section className="card appearance-card"><h3 className="section-title">Appearance</h3><label className="theme-setting"><span><b>Dark Mode</b><small>Choose the app color theme.</small></span><span className="theme-toggle"><input type="checkbox" role="switch" aria-label="Dark Mode" checked={darkMode} onChange={(event) => changeTheme(event.target.checked)}/><span className="theme-toggle-track" aria-hidden="true"/></span><strong className="theme-state" aria-live="polite">{darkMode ? 'ON' : 'OFF'}</strong></label></section>
    <section className="card form-card settings-wallet" style={{ maxWidth: 'none' }}><h3 className="section-title" style={{ marginBottom: 18 }}>Wallet</h3><div className="form"><Field label="Solana wallet address" placeholder="Add a wallet address" value={wallet} onChange={setWallet} help="Saved privately to your account. This does not connect or authorize a wallet."/><Button disabled={!settingsLoaded || settingsBusy || !accessToken || Boolean(settingsError)} onClick={() => void saveSettings('Wallet address saved to your account.')}>{settingsBusy ? 'Saving…' : 'Save wallet'}</Button></div><hr className="divider"/><h3 className="section-title">Email Preferences</h3><p className="help" style={{ marginTop: 10 }}>Account, security, payment, subscription, and withdrawal emails are always enabled.</p><label className="checkrow" style={{ marginTop: 15 }}><input type="checkbox" checked={marketingOptIn} disabled={!marketingPreferencesLoaded || !marketingPreferencesAvailable || settingsBusy || !accessToken} onChange={(event) => void saveMarketingPreference(event.target.checked ? ['updates', 'offers'] : [])}/> Marketing &amp; Community Updates</label><p className="help" style={{ marginTop: 10 }}>Receive AI EARN product announcements, promotions, community rewards, special offers, and other marketing updates by email.</p>{newsletterTopics.map(topic => <label key={topic} className="checkrow" style={{ marginTop: 8 }}><input type="checkbox" checked={marketingTopics.includes(topic)} disabled={!marketingPreferencesLoaded || !marketingPreferencesAvailable || settingsBusy || !accessToken} onChange={event => void saveMarketingPreference(event.target.checked ? [...marketingTopics, topic] : marketingTopics.filter(item => item !== topic))}/>{audienceLabels[topic]}</label>)}<Button disabled={!marketingOptIn || !marketingPreferencesAvailable || settingsBusy} onClick={() => void saveMarketingPreference([])}>Unsubscribe from all marketing</Button><p className="help" style={{ marginTop: 5 }}>{!marketingPreferencesLoaded ? 'Loading your saved email preference…' : marketingOptIn && marketingConsentAt ? `Subscribed. Consent recorded ${new Date(marketingConsentAt).toLocaleDateString()}.` : marketingConsentAt ? `Not subscribed. Previous consent recorded ${new Date(marketingConsentAt).toLocaleDateString()}.` : 'Off until you choose to subscribe. You can opt out at any time.'}</p>{marketingPreferenceError && <div className="notice" role="alert">{marketingPreferenceError}</div>}<hr className="divider"/><h3 className="section-title">Preferences</h3><label className="checkrow" style={{ marginTop: 15 }}><input type="checkbox" checked={productNotifications} disabled={!settingsLoaded || settingsBusy || !accessToken} onChange={(e) => setProductNotifications(e.target.checked)}/> Product and reward notifications</label><p className="help" style={{ marginTop: 10 }}>Marketing consent is stored separately and is required for promotional campaigns.</p><hr className="divider"/><Button disabled={!settingsLoaded || settingsBusy || !accessToken || Boolean(settingsError)} onClick={() => void saveSettings('Preferences saved to your account.')}>{settingsBusy ? 'Saving…' : 'Save preferences'}</Button>{!accessToken && <small className="help">Sign in to manage account settings.</small>}{settingsError && <div className="notice" role="alert">{settingsError} Refresh the page before saving to avoid overwriting saved settings.</div>}</section>
    </div>
    <div className="settings-column settings-column-right">
    <section className="card form-card settings-profile" style={{ maxWidth: 'none' }}><h3 className="section-title" style={{ marginBottom: 19 }}>Profile</h3><div className="form"><div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><div className="avatar" style={{ width: 54, height: 54 }}><UserRound/></div><div><b>@{username}</b><div className="help">Your AI EARN account</div></div></div><Field label="Username" value={name} onChange={setName} help="3–20 characters; letters, numbers, underscores."/><Field label="Email address" value={email} disabled help="Your email on the signed-in account."/><Button kind="primary" onClick={async () => { if (!/^[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)*$/.test(name) || name.length < 3 || name.length > 20) { notify('Use 3–20 letters or numbers, with single underscores between words.'); return; } if (!accessToken) { notify('Sign in to save your username.'); return; } try { const response = await fetch('/api/profile/username', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ username: name }) }); if (!response.ok) throw new Error(); setUsername(name); notify('Username saved.'); } catch { notify('Username unavailable or could not be saved.'); } }}>Save profile</Button><hr className="divider"/><h3 className="section-title">Security</h3><p className="help">Change your password for this account. You’ll stay signed in on this device.</p><Button disabled={!accessToken || passwordBusy} onClick={() => setChangingPassword((value) => !value)}>{changingPassword ? 'Cancel password change' : 'Change password'}</Button>{changingPassword && <><Field label="New password" type="password" value={newPassword} onChange={setNewPassword} help="Use at least 8 characters."/><Field label="Confirm new password" type="password" value={confirmPassword} onChange={setConfirmPassword}/><Button kind="primary" disabled={passwordBusy} onClick={() => void savePassword()}>{passwordBusy ? 'Saving…' : 'Update password'}</Button></>}</div></section>
    <FeedbackSettingsSection accessToken={accessToken}/>
    </div>
  </div><AccountDeletionRequest accessToken={accessToken}/></>;
}

type PublicPlatformInfo = { diamondsPerUsdc: number | null; processingNoticeHours: number | null; withdrawalFeeBps: number | null; minWithdrawalDiamonds: number | null; maxDailyWithdrawalDiamonds: number | null; supportEmail: string | null; dailyResetSchedule: string | null };

function AboutFaqSections() {
  const [aboutOpen, setAboutOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState(false);
  const [openFaqs, setOpenFaqs] = useState<Set<number>>(() => new Set());
  const [info, setInfo] = useState<PublicPlatformInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let active = true;
    void fetch('/api/public/platform-info', { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) throw new Error('Unavailable');
      const value = await response.json() as PublicPlatformInfo;
      if (active) setInfo(value);
    }).catch(() => { if (active) setLoadError(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  const faq: Array<[string, ReactNode]> = [
    ['What is AI EARN?', <>AI EARN is an AI-powered chat platform where users can earn diamonds through eligible conversations and redeem qualifying rewards according to the platform’s current rules.</>],
    ['How do I create an account?', <>Open the registration page, enter the required information, complete any required human verification, and follow the account confirmation instructions. Once your account is ready, sign in to access the AI chat dashboard.</>],
    ['How do I start earning diamonds?', <>Open the AI Chat page and send a message. Eligible conversations earn diamonds according to your current subscription plan, per-chat reward and remaining daily allowance.</>],
    ['Do I need a paid subscription?', <>No. AI EARN provides a Free plan with its own chat and reward limits. Paid plans provide additional benefits according to the currently available subscription options.</>],
    ['How do subscription plans work?', <>Subscription prices, chat allowances, and reward amounts are set by the AI EARN team and may change. Review the current details on the Plans page before purchasing. Any scheduled reward policy changes are shown there.</>],
    ['How do I deposit for a subscription?', <>Open Plans, select the subscription you want, and create a payment request. Copy the exact USDC amount and deposit address shown for that active request, then send that exact amount as native USDC on Solana mainnet. Automatic plan activation or upgrade requires an exact amount match; a different amount may need manual review and delay. Do not use an expired payment request—create a new one.</>],
    ['Can I activate multiple subscription plans?', <>Yes. Users may activate up to three different paid plans simultaneously. The same paid plan cannot be purchased twice while an instance of that plan remains active. Each active plan has its own expiration date.</>],
    ['What happens when my subscription expires?', <>The expired subscription stops contributing new rewards and chat allowances. Other active subscriptions remain available until their respective expiration dates.</>],
    ['What are diamonds?', <>Diamonds are AI EARN’s internal reward units. Eligible diamonds can be redeemed according to the platform’s current conversion rate and withdrawal requirements.</>],
    ['How much is one diamond worth?', <>{info?.diamondsPerUsdc ? `The configured conversion is ${info.diamondsPerUsdc.toLocaleString()} diamonds per 1 USDC (one diamond converts to ${Number((1 / info.diamondsPerUsdc).toFixed(6))} USDC before fees).` : 'The current conversion rate is temporarily unavailable. Check the withdrawal screen for the applicable rate before submitting a request.'}</>],
    ['When do my daily chat allowances reset?', <>{info?.dailyResetSchedule ? `Daily allowances reset at ${info.dailyResetSchedule}.` : 'The current reset schedule is unavailable. Check the dashboard for the applicable schedule.'}</>],
    ['How do referrals work?', <>Open the Referral section and copy your unique referral link or code. Share it with friends. When eligible referred users join and generate qualifying activity, referral commissions accrue according to the platform’s current referral rules.</>],
    ['How do I claim referral rewards?', <>Open the Referral page and check your available claimable referral rewards. If the “Claim Referral Rewards” action is available, use it to credit eligible settled referral diamonds to your existing reward balance. Pending or already claimed rewards cannot be claimed again.</>],
    ['How do I withdraw my diamonds?', <>Open the Wallet or Withdraw page. Enter the amount you want to withdraw and a valid Solana receiving wallet address. Review the withdrawal fee and estimated payout, then submit your request and monitor its status.</>],
    ['What cryptocurrency will I receive?', <>Eligible withdrawals are paid in USDC on the Solana network. You must provide a compatible Solana wallet address.</>],
    ['What is the minimum withdrawal amount?', <>{info?.minWithdrawalDiamonds !== null && info?.minWithdrawalDiamonds !== undefined ? `The current minimum is ${info.minWithdrawalDiamonds.toLocaleString()} diamonds.` : 'The current minimum withdrawal requirement is temporarily unavailable. Review the withdrawal screen before submitting.'}</>],
    ['Is there a withdrawal fee?', <>{info?.withdrawalFeeBps !== null && info?.withdrawalFeeBps !== undefined ? `The current fee is ${(info.withdrawalFeeBps / 100).toFixed(2)}%.` : 'The current withdrawal fee is temporarily unavailable. Review the withdrawal screen before submitting.'}</>],
    ['Is there a daily withdrawal limit?', <>{info?.maxDailyWithdrawalDiamonds !== null && info?.maxDailyWithdrawalDiamonds !== undefined ? `The current daily limit is ${info.maxDailyWithdrawalDiamonds.toLocaleString()} diamonds.` : 'The current daily withdrawal limit is temporarily unavailable. Review the withdrawal screen before submitting.'}</>],
    ['How long does withdrawal processing take?', <>{info?.processingNoticeHours ? `Withdrawal requests are normally processed within approximately ${info.processingNoticeHours} hours, subject to review and blockchain confirmation.` : 'The current estimated processing duration is temporarily unavailable. Review the withdrawal screen before submitting. Processing is subject to review and blockchain confirmation.'}</>],
    ['How can I track my withdrawal?', <>Open the Wallet or Withdrawal History section to view the current status of your request. Where available, completed withdrawals may include a verified Solana transaction signature.</>],
    ['What should I do if my payment or withdrawal is delayed?', <>Check the transaction status in your account. If the issue remains unresolved, contact AI EARN support using the configured support email and include the relevant transaction reference. Never provide passwords, private keys or seed phrases.</>],
    ['How can I keep my account secure?', <>Use a strong, unique account password. Keep your email account secure. Do not share your password, recovery links, wallet private keys or seed phrases. Only use official AI EARN pages when accessing your account.</>],
    ['How do I contact support?', <>Email <a href="mailto:aiearnchat@gmail.com">aiearnchat@gmail.com</a> for account access, subscriptions, payment issues, referrals, or withdrawal questions.</>],
  ];
  const rowStyle: React.CSSProperties = { width: '100%', border: 0, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '15px 0', font: 'inherit' };
  const bodyStyle: React.CSSProperties = { lineHeight: 1.75, padding: '0 0 16px', overflowWrap: 'anywhere' };
  const toggleFaq = (index: number) => setOpenFaqs(current => { const next = new Set(current); if (next.has(index)) next.delete(index); else next.add(index); return next; });
  return <div style={{ display: 'grid', gap: 12, marginTop: 18 }}>
    <section className="card"><button type="button" style={rowStyle} aria-expanded={aboutOpen} aria-controls="about-ai-earn-content" onClick={() => setAboutOpen(value => !value)}><b style={{ display: 'flex', gap: 10, alignItems: 'center' }}><Info size={18}/> About AI EARN</b><ChevronDown size={18} style={{ transform: aboutOpen ? 'rotate(180deg)' : undefined, transition: 'transform 160ms ease' }}/></button>
      {aboutOpen && <div id="about-ai-earn-content" style={bodyStyle}><h3 style={{ margin: '0 0 5px' }}>Chat. Earn Diamonds. Redeem Rewards.</h3><p>AI EARN is an AI-powered chat platform that rewards eligible user interactions with diamonds. Users can ask questions, learn, explore ideas, and earn rewards through everyday conversations with AI.</p><p>Our goal is to make AI more engaging and accessible by combining helpful conversations with a transparent, points-based reward system.</p><h4>What you can do on AI EARN</h4><ul><li>Chat with AI for everyday questions, learning, writing and exploring ideas.</li><li>Earn diamonds through eligible AI conversations.</li><li>Choose subscription plans with different daily chat allowances and diamond rewards.</li><li>Activate up to three different paid subscription plans simultaneously, subject to existing purchase rules.</li><li>Invite friends through your unique referral link and earn referral commissions from eligible activity.</li><li>Claim available referral rewards through the Referral page.</li><li>Redeem eligible diamonds for USDC on the Solana network.</li><li>Monitor balances, subscriptions, referrals and withdrawal history.</li><li>View your leaderboard position and verified payout activity where available.</li></ul><h4>How rewards work</h4><p>Diamond rewards depend on eligible conversations, active subscription plans and the platform’s current reward settings. Each plan has its own chat allowance, reward rate and subscription duration. When a subscription expires, its rewards and allowances stop contributing to future earnings. Other active subscriptions continue according to their own expiration dates.</p><h4>Transparency and withdrawals</h4><p>AI EARN displays the applicable diamond conversion rate, withdrawal fees, minimum withdrawal amount, daily withdrawal limits and estimated processing duration before a request is submitted. These values may be updated by the platform administrator. Withdrawal requests are processed according to current platform rules and are subject to review and successful blockchain settlement.</p><h4>Contact and support</h4><p>For account assistance, subscription payments, referrals, withdrawals or technical issues:{' '}{info?.supportEmail ? <a href={`mailto:${encodeURIComponent(info.supportEmail)}`}>{info.supportEmail}</a> : 'Public support email is not currently available.'}</p><h4>Platform information</h4><p>AI EARN · <a href="https://aiearn.chat" target="_blank" rel="noopener noreferrer">aiearn.chat</a> · Reward currency: Diamonds · Withdrawal network: Solana · Withdrawal asset: USDC</p>{loading && <small className="help">Loading current platform settings…</small>}{loadError && <small className="help" role="status">Some current settings could not be loaded. Values that need configuration are not shown.</small>}</div>}</section>
    <section className="card"><button type="button" style={rowStyle} aria-expanded={faqOpen} aria-controls="faq-content" onClick={() => setFaqOpen(value => !value)}><b style={{ display: 'flex', gap: 10, alignItems: 'center' }}><CircleHelp size={18}/> Frequently Asked Questions (FAQ)</b><ChevronDown size={18} style={{ transform: faqOpen ? 'rotate(180deg)' : undefined, transition: 'transform 160ms ease' }}/></button>
      {faqOpen && <div id="faq-content" style={bodyStyle}>{loading && <p className="help" role="status">Loading current platform settings…</p>}{loadError && <p className="notice" role="status">Some current settings could not be loaded. Current configured values will appear here when available.</p>}{faq.map(([question, answer], index) => <div key={question} style={{ borderTop: '1px solid var(--line, #eee)' }}><button type="button" style={{ ...rowStyle, padding: '12px 0' }} aria-expanded={openFaqs.has(index)} aria-controls={`faq-answer-${index}`} onClick={() => toggleFaq(index)}><span>{question}</span><ChevronDown size={16} style={{ flex: '0 0 auto', transform: openFaqs.has(index) ? 'rotate(180deg)' : undefined, transition: 'transform 160ms ease' }}/></button>{openFaqs.has(index) && <div id={`faq-answer-${index}`} style={{ padding: '0 0 14px', lineHeight: 1.7, overflowWrap: 'anywhere' }}>{answer}</div>}</div>)}</div>}</section>
  </div>;
}

function PayoutVisibilitySetting({ accessToken, notify }: { accessToken: string | null; notify: (message: string) => void }) {
  const [enabled, setEnabled] = useState(true); const [busy, setBusy] = useState(false);
  useEffect(() => { if (!accessToken) return; void fetch('/api/profile/payout-visibility', { headers: { Authorization: `Bearer ${accessToken}` }, cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(data => { if (data && typeof data.enabled === 'boolean') setEnabled(data.enabled); }); }, [accessToken]);
  const save = async (next: boolean) => { if (!accessToken) { notify('Sign in to change payout visibility.'); return; } setBusy(true); try { const response = await fetch('/api/profile/payout-visibility', { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ enabled: next }) }); if (!response.ok) throw new Error(); setEnabled(next); notify(next ? 'Public payout visibility enabled.' : 'Your payouts are no longer public.'); } catch { notify('Could not save this privacy setting.'); } finally { setBusy(false); } };
  return <section className="card" style={{ marginTop: 18 }}><h3 className="section-title">Public payout privacy</h3><p className="help" style={{ margin: '10px 0 16px', lineHeight: 1.6 }}>Completed, verified payouts appear in the public feed by default. Uncheck this box to keep your payouts private. A public event shows a masked username, amount, time, and an on-chain transaction link. Masking does not hide your wallet activity on Solana.</p><label className="checkrow"><input type="checkbox" checked={enabled} disabled={busy || !accessToken} onChange={e => void save(e.target.checked)}/> Allow my completed, verified USDC payouts to appear in the public feed</label>{!accessToken && <small className="help">Sign in to manage this setting.</small>}</section>;
}

function AuthPage({ googleAuthEnabled, path, goto, setUsername, setAccountEmail, notify, showPass, setShowPass, linkedReferralCode }: { googleAuthEnabled: boolean; path: string; goto: (s: string) => void; setUsername: (s: string) => void; setAccountEmail: (s: string) => void; notify: (s: string) => void; showPass: boolean; setShowPass: (s: boolean) => void; linkedReferralCode: string }) {
  const [username, setLocalUsername] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [confirm, setConfirm] = useState(''); const [terms, setTerms] = useState(false); const [showTerms, setShowTerms] = useState(false); const [rememberMe, setRememberMe] = useState(true); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [registrationNotice, setRegistrationNotice] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendOpen, setResendOpen] = useState(false);
  const [verifiedNotice, setVerifiedNotice] = useState(false); const [verificationProblem, setVerificationProblem] = useState(false); const [recoveryNotice, setRecoveryNotice] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null); const confirmInput = useRef<HTMLInputElement>(null);
  const usernameInput = useRef<HTMLInputElement>(null); const emailInput = useRef<HTMLInputElement>(null); const termsInput = useRef<HTMLInputElement>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SignupField, string>>>({});
  const [usernameAvailability, setUsernameAvailability] = useState('');
  const [captchaToken, setCaptchaToken] = useState(''); const [captchaError, setCaptchaError] = useState(''); const [captchaReset, setCaptchaReset] = useState(0);
  const captchaProofRef = useRef<{ token: string; issuedAt: number } | null>(null);
  const captchaWidgetStatusRef = useRef<TurnstileWidgetStatus>('loading');
  const authAttemptInFlightRef = useRef(false);
  const usernameAvailabilityRequestRef = useRef<AbortController | null>(null);
  const [referralCode, setReferralCode] = useState(linkedReferralCode);
  useEffect(() => { if (linkedReferralCode) setReferralCode(linkedReferralCode); }, [linkedReferralCode]);
  const register = path === '/register'; const forgot = path === '/forgot-password'; const verify = path === '/verify-email'; const callback = path === '/auth/callback' || path === '/auth/confirm'; const reset = path === '/reset-password';
  useEffect(() => {
    if (verify || register) { const pending = sessionStorage.getItem('aiearn-pending-confirmation-email'); if (pending) setEmail(pending); }
    if (verify) { const params = new URLSearchParams(window.location.search); setVerifiedNotice(params.get('verified') === '1'); setVerificationProblem(['expired', 'invalid'].includes(params.get('error') || '')); setRecoveryNotice(params.get('flow') === 'recovery'); setResendOpen(params.get('resend') === '1'); }
    const until = Number(localStorage.getItem('aiearn-confirmation-resend-until') || 0);
    setResendCooldown(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    const timer = window.setInterval(() => setResendCooldown(Math.max(0, Math.ceil((Number(localStorage.getItem('aiearn-confirmation-resend-until') || 0) - Date.now()) / 1000))), 1000);
    return () => window.clearInterval(timer);
  }, [verify, register]);
  useEffect(() => { const params = new URLSearchParams(window.location.search); if (params.get('reason') === 'session_expired') setError('Your session expired or needs fresh verification. Sign in again and complete the security check to continue.'); if (params.get('error') === 'expired') setError('That password reset link is invalid or expired. Request a fresh reset email to continue.'); }, []);
  useEffect(() => { setTerms(false); setFieldErrors({}); setError(''); }, [path]);
  useEffect(() => { captchaProofRef.current = null; setCaptchaToken(''); setCaptchaError(''); setCaptchaReset((value) => value + 1); }, [path]);
  useEffect(() => {
    const status = new URLSearchParams(window.location.search).get('google');
    setGoogleError(status === 'cancelled' ? 'Google sign-in was cancelled. You can try again.'
      : status === 'restricted' ? GOOGLE_RESTRICTED_ERROR : status === 'failed' ? GOOGLE_AUTH_ERROR : '');
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted || !takeGoogleAttempt()) return;
      authAttemptInFlightRef.current = false;
      setGoogleBusy(false);
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, [path]);

  const continueWithGoogle = async () => {
    if (authAttemptInFlightRef.current) return;
    authAttemptInFlightRef.current = true;
    setGoogleBusy(true);
    setGoogleError('');
    try {
      storeGoogleAttempt(register ? '/register' : '/login', referralCode);
      await startGoogleSignIn(register || rememberMe);
    } catch {
      takeGoogleAttempt();
      setGoogleError(GOOGLE_AUTH_ERROR);
      setGoogleBusy(false);
      authAttemptInFlightRef.current = false;
    }
  };
  const setCaptchaWidgetStatus = (status: TurnstileWidgetStatus) => { captchaWidgetStatusRef.current = status; };
  const focusRegistrationField = (field: SignupField | 'captcha') => {
    const target = field === 'username' ? usernameInput.current : field === 'email' ? emailInput.current : field === 'password' ? passwordInput.current : field === 'confirm' ? confirmInput.current : field === 'terms' ? termsInput.current : document.querySelector<HTMLElement>('.turnstile-widget');
    if (!target) return;
    window.requestAnimationFrame(() => { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); window.setTimeout(() => target.focus({ preventScroll: true }), 120); });
  };
  const setRegistrationFieldError = (field: SignupField, message: string) => setFieldErrors(current => ({ ...current, [field]: message || undefined }));
  const changeUsername = (value: string) => { setLocalUsername(value); setUsernameAvailability(''); setRegistrationFieldError('username', value ? usernameFormatError(value) : ''); setError(''); };
  const changeEmail = (value: string) => { setEmail(value); if (register) setRegistrationFieldError('email', value ? emailFormatError(value) : ''); setError(''); };
  const changePassword = (value: string) => { setPassword(value); if (register) setRegistrationFieldError('password', value ? passwordFormatError(value) : ''); setRegistrationFieldError('confirm', value && value !== (confirmInput.current?.value ?? confirm) ? 'Passwords do not match.' : ''); setError(''); };
  const changeConfirm = (value: string) => { setConfirm(value); if (register) setRegistrationFieldError('confirm', value === (passwordInput.current?.value ?? password) ? '' : 'Passwords do not match.'); setError(''); };
  const beginCaptchaAttempt = (flow: 'signup' | 'password_login' | 'password_recovery' | 'signup_resend') => {
    const proof = captchaProofRef.current;
    const ageMs = proof ? Math.max(0, Date.now() - proof.issuedAt) : null;
    console.info('[auth-diagnostic]', {
      event: 'captcha_submission', flow, tokenPresent: Boolean(proof?.token), tokenLength: proof?.token.length ?? 0,
      tokenAgeMs: ageMs, widgetStatus: captchaWidgetStatusRef.current,
      projectReference: getSupabaseProjectReference(), siteKeyHint: getTurnstileSiteKeyHint(),
    });
    if (authAttemptInFlightRef.current) return null;
    if (!proof?.token || ageMs === null || ageMs >= 270_000) {
      captchaProofRef.current = null;
      setCaptchaToken('');
      setCaptchaReset((value) => value + 1);
      const message = proof?.token ? 'Security verification expired. Please try again.' : 'Please complete security verification.';
      if (flow === 'signup' || flow === 'signup_resend') { setCaptchaError(message); focusRegistrationField('captcha'); }
      else setError(message);
      return null;
    }
    authAttemptInFlightRef.current = true;
    captchaProofRef.current = null;
    setCaptchaToken('');
    return proof.token;
  };
  const finishCaptchaAttempt = () => {
    captchaProofRef.current = null;
    setCaptchaToken('');
    setCaptchaReset((value) => value + 1);
    authAttemptInFlightRef.current = false;
  };
  useEffect(() => {
    usernameAvailabilityRequestRef.current?.abort();
    if (!register || !username || usernameFormatError(username) || !supabaseAuthConfigured()) { setUsernameAvailability(''); return; }
    const controller = new AbortController(); usernameAvailabilityRequestRef.current = controller;
    setUsernameAvailability('Checking username…');
    const timer = window.setTimeout(() => {
      void fetch(`/api/usernames/availability?username=${encodeURIComponent(username)}`, { cache: 'no-store', signal: controller.signal })
        .then(r => r.ok ? r.json() : null)
        .then(data => { if (!controller.signal.aborted) setUsernameAvailability(data ? (data.available ? 'Username available' : 'Username is already taken') : 'Username check unavailable'); })
        .catch(() => { if (!controller.signal.aborted) setUsernameAvailability('Username check unavailable'); });
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [register, username]);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError('');
    if (authAttemptInFlightRef.current) return;
    const enteredPassword = passwordInput.current?.value ?? password;
    const enteredConfirm = confirmInput.current?.value ?? confirm;
    if (!supabaseAuthConfigured()) { setError('Supabase authentication is not configured. Add NEXT_PUBLIC_SUPABASE_URL and a public Supabase anon or publishable key, then restart the app.'); return; }
    if (reset) {
      if (enteredPassword.length < 8 || !/[A-Z]/.test(enteredPassword) || !/[a-z]/.test(enteredPassword) || !/[0-9]/.test(enteredPassword)) { setError('Use 8+ characters with uppercase, lowercase, and a number.'); return; }
      if (enteredPassword !== enteredConfirm) { setError('Passwords do not match. Re-enter both passwords, then try again.'); return; }
      authAttemptInFlightRef.current = true; setBusy(true); try { await updatePassword(enteredPassword); goto('/dashboard'); notify('Password updated successfully.'); } catch (e) { setError(e instanceof Error ? e.message : 'Password update failed.'); } finally { authAttemptInFlightRef.current = false; setBusy(false); } return;
    }
    if (verify) {
      const emailError = emailFormatError(email); if (emailError) { setRegistrationFieldError('email', emailError); focusRegistrationField('email'); return; }
      if (resendCooldown > 0) return;
      const captchaForRequest = beginCaptchaAttempt('signup_resend'); if (!captchaForRequest) return;
      setBusy(true); setError(''); setCaptchaError('');
      try { await resendSignupConfirmation(email, captchaForRequest); sessionStorage.setItem('aiearn-pending-confirmation-email', email.trim()); const until = Date.now() + 60_000; localStorage.setItem('aiearn-confirmation-resend-until', String(until)); setResendCooldown(60); setResendOpen(false); setError('If this email has an unverified account, a new confirmation email has been requested. Check your inbox and spam folder.'); }
      catch (e) { const message = e instanceof Error ? e.message : 'The request could not be completed. Please wait and try again.'; if (/captcha|security check/i.test(message)) setCaptchaError('Security verification failed. Please try again.'); else setError(message); }
      finally { finishCaptchaAttempt(); setBusy(false); } return;
    }
    if (forgot) { const emailError = emailFormatError(email); if (emailError) { setError(emailError); focusRegistrationField('email'); return; } const captchaForRequest = beginCaptchaAttempt('password_recovery'); if (!captchaForRequest) return; setBusy(true); try { await requestPasswordReset(email, captchaForRequest); goto('/verify-email?flow=recovery'); notify('If the account exists, password reset instructions have been sent.'); } catch (e) { setError(e instanceof Error ? e.message : 'Password reset could not be requested.'); } finally { finishCaptchaAttempt(); setBusy(false); } return; }
    if (register) {
      const errors = validateSignupFields({ username, email, password: enteredPassword, confirm: enteredConfirm, termsAccepted: terms, usernameTaken: usernameAvailability === 'Username is already taken' });
      setFieldErrors(errors);
      const firstInvalid = (['username', 'email', 'password', 'confirm', 'terms'] as const).find(field => Boolean(errors[field]));
      if (firstInvalid) { focusRegistrationField(firstInvalid); return; }
      const captchaForRequest = beginCaptchaAttempt('signup'); if (!captchaForRequest) return;
      setBusy(true); setError(''); setCaptchaError(''); try { const result = await registerEmail(email, enteredPassword, username, captchaForRequest, getAuthCallbackUrl('/auth/confirm'), referralCode); if (result.access_token) { setAccountEmail(email.trim()); setUsername(username); goto(getPostAuthDestination(window.location.search)); notify('Account created and signed in.'); } else { sessionStorage.setItem('aiearn-pending-confirmation-email', email.trim()); setRegistrationNotice('Your account was created. Verify your email to finish setting up your account.'); if (getPostAuthDestination(window.location.search) === '/careers/workspace?section=profile') {
        try { sessionStorage.setItem('aiearn-careers-after-signup', '/careers/workspace?section=profile'); } catch {}
      } setAccountEmail(email.trim()); goto('/verify-email'); } } catch (e) {
        if (e instanceof SupabaseAuthError) {
          const field = signupFieldForAuthError(e.code, e.message);
          if (field) { setRegistrationFieldError(field, field === 'username' ? 'This username is unavailable. Try another.' : field === 'password' ? 'Password does not meet the required security rules.' : 'Enter a valid email address.'); focusRegistrationField(field); }
          else if (e.code === 'captcha_failed' || /captcha|security check/i.test(e.message)) { setCaptchaError('Security verification failed. Please try again.'); focusRegistrationField('captcha'); }
          else setError('Unable to complete registration. Check your details or try signing in.');
        } else setError('Unable to complete registration. Check your details or try signing in.');
      } finally { finishCaptchaAttempt(); setBusy(false); } return;
    }
    const loginEmailError = emailFormatError(email); if (loginEmailError) { setError(loginEmailError); focusRegistrationField('email'); return; }
    if (!enteredPassword) { setError('Enter your password.'); return; }
    const captchaForRequest = beginCaptchaAttempt('password_login'); if (!captchaForRequest) return;
    setBusy(true); try {
      const session = await loginEmail(email, enteredPassword, captchaForRequest, rememberMe);
      setAccountEmail(session.user?.email || email.trim());
      if (session.user?.user_metadata?.username) setUsername(session.user.user_metadata.username);
      else await loadAccountUsername(session.access_token, setUsername);
      goto(getPostAuthDestination(window.location.search));
      notify('Signed in successfully.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Login failed. Please retry.'); } finally { finishCaptchaAttempt(); setBusy(false); }
  };
  if (verify) return <VerificationPage
    verified={verifiedNotice} expired={verificationProblem} recovery={recoveryNotice} resendOpen={resendOpen}
    registrationNotice={registrationNotice}
    setResendOpen={setResendOpen} email={email} changeEmail={changeEmail} emailError={fieldErrors.email}
    resendCooldown={resendCooldown} busy={busy} error={error} captchaError={captchaError} captchaToken={captchaToken} captchaReset={captchaReset} onLogin={() => goto('/login')}
    onSubmit={submit} onRetry={() => { captchaProofRef.current = null; setCaptchaToken(''); setCaptchaError(''); setCaptchaReset(value => value + 1); }}
    onToken={token => { if (authAttemptInFlightRef.current) return; captchaProofRef.current = { token, issuedAt: Date.now() }; setCaptchaToken(token); setCaptchaError(''); }}
    onExpired={() => { captchaProofRef.current = null; setCaptchaToken(''); setCaptchaReset(value => value + 1); setCaptchaError('Security verification expired. Please try again.'); }}
    onError={message => { captchaProofRef.current = null; setCaptchaToken(''); setCaptchaError(message); }} onStatus={setCaptchaWidgetStatus}
  />;
  return <main className="auth-screen"><section className={register ? "auth-card auth-register-card" : "auth-card"}><div className="auth-logo"><Brand/></div>{callback ? <><h1>Confirming your email</h1><p className="auth-sub">Verifying your secure confirmation link…</p><div className="notice" role="status">Keep this page open while confirmation completes.</div></> : <><h1>{reset ? 'Choose a new password' : forgot ? 'Reset your password' : register ? 'Create your account' : 'Welcome back'}</h1><p className="auth-sub">Chat with AI. Earn diamonds. Explore rewards.</p>{!forgot && <div className="tabs"><button className={register ? 'active' : ''} onClick={() => goto('/register')}>Sign Up</button><button className={!register ? 'active' : ''} onClick={() => goto('/login')}>Log In</button></div>}{googleAuthEnabled && (register || path === '/login') && <div className="google-auth">
  <button className="btn btn-wide google-auth-button" type="button" disabled={busy || googleBusy} aria-busy={googleBusy}
    onClick={() => void continueWithGoogle()}>
    <Image src="/branding/google-g.png" alt="" width={20} height={20}/>
    {googleBusy ? 'Connecting to Google…' : 'Continue with Google'}
  </button>
  {googleError && <p className="error" role="alert">{googleError}</p>}
  <div className="google-auth-divider"><span>or continue with email</span></div>
</div>}<form className="form" onSubmit={submit} noValidate={register}>{register && <><Field id="signup-username" inputRef={usernameInput} label="Username" placeholder="Choose a username" value={username} onChange={changeUsername} onBlur={() => setRegistrationFieldError('username', usernameFormatError(username))} error={fieldErrors.username || (usernameAvailability === 'Username is already taken' ? 'This username is already taken. Try another.' : '')} help={usernameAvailability || '3–20 letters and numbers; single underscores allowed between words.'}/></>}{register && <Field label="Referral code (optional)" placeholder="Enter a friend’s code" value={referralCode} onChange={setReferralCode}/>}{!reset && <Field id="auth-email" inputRef={emailInput} label="Email address" placeholder="you@example.com" type="email" value={email} onChange={changeEmail} onBlur={() => { if (register) setRegistrationFieldError('email', emailFormatError(email)); }} error={register ? fieldErrors.email : undefined}/>}{!forgot && <div className="field"><label>Password</label><div style={{ position: 'relative' }}><input id="signup-password" ref={passwordInput} className="input" style={{ paddingRight: 48 }} type={showPass ? 'text' : 'password'} value={password} onChange={(event) => changePassword(event.target.value)} onBlur={() => { if (register) setRegistrationFieldError('password', passwordFormatError(password)); }} aria-invalid={register && fieldErrors.password ? true : undefined} aria-describedby={register && fieldErrors.password ? 'signup-password-error' : undefined} autoComplete={register || reset ? 'new-password' : 'current-password'} placeholder="Enter your password"/><button type="button" aria-label="Show or hide password" onClick={() => setShowPass(!showPass)} style={{ position: 'absolute', right: 12, top: 12, border: 0, background: 'none', color: '#888' }}>{showPass ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div>{register && fieldErrors.password && <small id="signup-password-error" className="field-error" role="alert">{fieldErrors.password}</small>}</div>}{(register || reset) && <div className="field"><label htmlFor="signup-confirm">Confirm password</label><input id="signup-confirm" ref={confirmInput} className="input" type={showPass ? 'text' : 'password'} autoComplete="new-password" placeholder="Confirm your password" value={confirm} onChange={event => changeConfirm(event.target.value)} onBlur={() => { if (register) setRegistrationFieldError('confirm', confirm === (passwordInput.current?.value ?? password) ? '' : 'Passwords do not match.'); }} aria-invalid={register && fieldErrors.confirm ? true : undefined} aria-describedby={register && fieldErrors.confirm ? 'signup-confirm-error' : undefined}/>{register && fieldErrors.confirm && <small id="signup-confirm-error" className="field-error" role="alert">{fieldErrors.confirm}</small>}</div>}{register && <div className="signup-terms"><label className="checkrow"><input ref={termsInput} type="checkbox" checked={terms} aria-invalid={fieldErrors.terms ? true : undefined} aria-describedby={fieldErrors.terms ? 'signup-terms-error' : undefined} onChange={(event) => { setTerms(event.target.checked); setRegistrationFieldError('terms', event.target.checked ? '' : fieldErrors.terms || ''); }}/> I agree to the Terms &amp; Conditions.</label>{fieldErrors.terms && <small id="signup-terms-error" className="field-error" role="alert">{fieldErrors.terms}</small>}<button type="button" className="subtle-link terms-review" aria-haspopup="dialog" onClick={() => setShowTerms(true)}>Review Terms &amp; Conditions</button></div>}{!register && !forgot && !reset && <div className="checkrow" style={{ justifyContent: 'space-between' }}><label className="checkrow"><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)}/> Keep me signed in on this device</label><a className="subtle-link" href="/forgot-password">Forgot password?</a></div>}{(!reset && !verify && !callback) && <><TurnstileWidget key={path} disabled={busy} resetKey={captchaReset} onRetry={() => { captchaProofRef.current = null; setCaptchaToken(''); setCaptchaError(''); setCaptchaReset((value) => value + 1); }} onToken={(token) => { if (authAttemptInFlightRef.current) return; captchaProofRef.current = { token, issuedAt: Date.now() }; setCaptchaToken(token); setCaptchaError(''); }} onExpired={() => { captchaProofRef.current = null; setCaptchaToken(''); setCaptchaReset((value) => value + 1); setCaptchaError('Verification expired. Complete the security check again.'); }} onError={(message) => { captchaProofRef.current = null; setCaptchaToken(''); setCaptchaError(message); }} onStatus={setCaptchaWidgetStatus}/>{captchaError && <div className="error" role="alert">{captchaError}</div>}</>}{error && <div className="error" role="alert">{error}</div>}<Button type="submit" kind="primary" className="btn-wide" disabled={busy || googleBusy || (!register && ((!reset && !verify && !callback) && !captchaToken))}>{busy ? 'Please wait…' : forgot ? 'Send reset instructions' : reset ? 'Update password' : register ? 'Create Account' : 'Log In'} <ChevronRight size={16}/></Button></form><p className="auth-foot">{reset ? <button className="subtle-link" onClick={() => goto('/login')}>Return to login</button> : forgot ? <button className="subtle-link" onClick={() => goto('/login')}>Back to log in</button> : register ? <>Already have an account? <a className="subtle-link" href="/login">Log in</a></> : <>New to AI EARN? <a className="subtle-link" href="/register">Create an account</a></>}</p>{!register && !forgot && !reset && <p className="auth-foot"><a className="subtle-link" href="/verify-email?resend=1" onClick={() => { if (email) sessionStorage.setItem('aiearn-pending-confirmation-email', email.trim()); }}>Didn’t receive your verification email?</a></p>}<p className="footer-note">Need help? <a className="subtle-link" href="mailto:aiearnchat@gmail.com">aiearnchat@gmail.com</a></p></>}<p className="auth-foot"><Link className="subtle-link" href="/privacy-policy">Privacy Policy</Link><span aria-hidden="true"> · </span><Link className="subtle-link" href="/terms-of-service">Terms of Service</Link></p></section>{showTerms && <TermsDialog onClose={() => setShowTerms(false)}/>}</main>;
}

function VerificationPage({ verified, expired, recovery, resendOpen, setResendOpen, registrationNotice, email, changeEmail, emailError, resendCooldown, busy, error, captchaError, captchaToken, captchaReset, onLogin, onSubmit, onRetry, onToken, onExpired, onError, onStatus }: {
  verified: boolean; expired: boolean; recovery: boolean; resendOpen: boolean; setResendOpen: (open: boolean) => void; registrationNotice: string;
  email: string; changeEmail: (value: string) => void; emailError?: string; resendCooldown: number; busy: boolean;
  error: string; captchaError: string; captchaToken: string; captchaReset: number; onLogin: () => void; onSubmit: (event: FormEvent) => void; onRetry: () => void;
  onToken: (token: string) => void; onExpired: () => void; onError: (message: string) => void; onStatus: (status: TurnstileWidgetStatus) => void;
}) {
  const heading = verified ? 'Email Verified Successfully' : expired ? 'Verification Link Expired' : 'Check your inbox';
  const description = verified
    ? 'Your email address is confirmed. You can now sign in to AI EARN.'
    : expired
      ? 'This verification link is invalid, expired, or already used. Request a fresh email to finish verifying your account.'
      : 'If the address is valid, we sent you an email with your confirmation or password reset link.';
  const notice = verified
    ? 'Your email has been verified. Continue to log in.'
    : expired
      ? 'Your verification link can no longer be used.'
      : recovery
        ? 'Open the email link to continue resetting your password.'
        : 'Your account is not signed in until you complete the email link.';
  return <main className="auth-verify-screen"><section className="auth-verify-content" aria-labelledby="verify-heading">
    <div className="auth-logo"><Brand/></div>
    <h1 id="verify-heading">{heading}</h1>
    <p className="auth-sub">{description}</p>
    <div className="notice auth-verify-notice" role="status">{notice}</div>
    {registrationNotice && <div className="notice" role="status">{registrationNotice}</div>}
    {error && <div className="notice auth-verify-feedback" role="status">{error}</div>}
    <Button className="btn-wide auth-verify-login" kind={verified ? 'primary' : 'default'} onClick={onLogin}>{verified ? 'Continue to Login' : 'Return to log in'}</Button>
    <p className="auth-foot"><Link className="subtle-link" href="/privacy-policy">Privacy Policy</Link></p>
    {!verified && !recovery && <>
      <button type="button" className="subtle-link auth-resend-toggle" aria-expanded={resendOpen} onClick={() => setResendOpen(!resendOpen)}>
        {resendOpen ? 'Cancel resend' : "Didn't receive the email? Resend verification"}
      </button>
      {resendCooldown > 0 && <small className="auth-resend-cooldown" role="status">You can request another email in {resendCooldown} seconds.</small>}
      {resendOpen && <form className="auth-resend-panel" onSubmit={onSubmit} noValidate>
        {email ? <p className="help auth-resend-address">A new link will be requested for <strong>{email}</strong>.</p> : <Field id="resend-email" label="Email address" placeholder="you@example.com" type="email" value={email} onChange={changeEmail} error={emailError}/>}
        {resendCooldown === 0 && <TurnstileWidget disabled={busy} resetKey={captchaReset} onRetry={onRetry} onToken={onToken} onExpired={onExpired} onError={onError} onStatus={onStatus}/>}
        {captchaError && <div className="error" role="alert">{captchaError}</div>}
        <button className="subtle-link auth-resend-submit" type="submit" disabled={busy || resendCooldown > 0 || !captchaToken}>{busy ? 'Requesting…' : resendCooldown > 0 ? `Available in ${resendCooldown}s` : 'Send a new verification email'}</button>
      </form>}
    </>}
  </section></main>;
}

function TermsText() {
  return <div className="terms-content"><p>AI EARN does not provide financial or investment advice. <strong>Invest and participate at your own risk.</strong> Profits, earnings, and returns are not guaranteed.</p><p>Users are strictly prohibited from sharing, requesting, uploading, or generating private, confidential, sexually explicit, pornographic, abusive, or otherwise inappropriate content on the platform. Respect the privacy and rights of others.</p><p>AI EARN reserves the right to suspend, freeze, restrict, or permanently terminate accounts involved in fraud, cheating, system manipulation, exploitation, privacy violations, or other prohibited activities.</p><p>By using AI EARN, you agree to follow our platform policies and comply with all applicable laws and regulations in your country of residence. You are responsible for ensuring that your activities comply with local laws.</p></div>;
}

function TermsDialog({ onClose }: { onClose: () => void }) {
  return <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="dialog terms-dialog" role="dialog" aria-modal="true" aria-labelledby="terms-title"><button className="close" type="button" aria-label="Close terms and conditions" onClick={onClose}><X size={17}/></button><h3 id="terms-title">AI EARN Terms &amp; Conditions</h3><TermsText/><p><Link className="subtle-link" href="/terms-of-service">Read the full Terms of Service</Link></p><div className="actions"><button className="btn btn-primary" type="button" onClick={onClose}>Close</button></div></section></div>;
}
