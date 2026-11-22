'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, CircleDot, Coins, Gamepad2, Gem, Hash, Layers3, ListTodo, RefreshCw, Trophy, X } from 'lucide-react';
import { getAccessToken, initializeAuthSession } from '@/lib/supabase/auth';
import { predictionLifecycle } from '@/lib/earn-more/lifecycle';
import { predictionOptions } from '@/lib/earn-more/options';
import { announceEarnMoreNotificationChange, useEarnMoreNotifications } from '@/lib/earn-more/useNotifications';
import { DiamondLoader } from '@/components/DiamondLoader';
import { GameAccessButton } from '@/components/GameAccessButton';
import { PredictionNumberGrid } from '@/components/PredictionNumberGrid';
import { CampaignCards } from '@/components/campaigns/CampaignCards';
import { socialApi, type SocialTask } from '@/components/SocialTaskPage';

type Round = {
  id: string; status: string; entry_cost: string; max_user_diamonds: string; max_pool: string;
  fee_bps: number; audience: string; number_min: number; number_max: number; number_options: number;
  terms_version: string; opens_at: string; closes_at: string; seed_commitment: string;
  seed_reveal: string | null; draw_counter: number | null; winning_number: number | null;
  pool: string; entry_count: number; completed_at: string | null;
};
type Allocation = { id: string; amount: string; claimed_at: string | null };
type Refund = { amount: string; reason: string };
type CurrentEntry = {
  id: string; round_id: string; number: number; stake: string; created_at: string;
  prediction_allocations: Allocation | Allocation[] | null; prediction_refunds: Refund | Refund[] | null;
};
type Entry = CurrentEntry & { prediction_rounds: Round };
type RecentRound = Pick<Round, 'id' | 'number_min' | 'number_max' | 'winning_number' | 'completed_at' | 'seed_commitment' | 'seed_reveal' | 'draw_counter'>;
type Data = {
  enabled: boolean; serverTime: string; diamondFlipUnavailable?: boolean; stakeEnabled?: boolean; platformFeeBps: number | null;
  activities: Array<{ id: string; activity_type: 'game' | 'task'; display_name: string; description: string; route: string; enabled: boolean; configuration?: { reward_diamonds?: string | number; state?: string; launchAt?: string | null; deployment?: string } }>;
  round: Round | null; recentRound: RecentRound | null; currentEntries: CurrentEntry[]; currentEntryCount: string;
  terms: { version: string; reference: string; body: string } | null; termsAccepted: boolean;
  availableDiamonds: string; hasPaidMembership: boolean; unclaimedDiamonds: string; unclaimedCount: number;
};
type Result = {
  id: string; opens_at: string; completed_at: string; winning_number: number;
  number_min: number; number_max: number; seed_commitment: string; seed_reveal: string;
  draw_counter: number; winningEntries: number | null;
};
type Winner = { username: string; amount: string; status: 'Won' | 'Claimed' };
type WinnerPage = { winners: Winner[]; hasMore: boolean; nextCursor: string | null };
const categories = ['All', 'Stake', 'Games', 'Tasks'] as const;
const fallbackOptions = Array.from({ length: 9 }, (_, index) => index + 1);
const predictionRoundIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fmt = (value: string | number | undefined) => BigInt(value ?? 0).toLocaleString();
const feeText = (basisPoints: number | null) => basisPoints === null ? '—' : `${(basisPoints / 100).toFixed(2).replace(/\.00$/, '')}%`;
const single = <T,>(value: T | T[] | null | undefined): T | null => Array.isArray(value) ? value[0] ?? null : value ?? null;
function remaining(target: string, now: number) {
  const seconds = Math.max(0, Math.ceil((Date.parse(target) - now) / 1000));
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s`;
}
function roundLabel(opensAt: string) {
  return `Round · ${new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: 'UTC', timeZoneName: 'short',
  }).format(new Date(opensAt))}`;
}
async function api(path: string, init: RequestInit = {}) {
  const token = getAccessToken();
  const response = await fetch(path, {
    ...init, cache: 'no-store',
    headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.code || 'Request failed');
  return data;
}

export function EarnMorePage({ view }: { view: 'landing' | 'game' | 'history' }) {
  const [category, setCategory] = useState<typeof categories[number]>('All');
  const [data, setData] = useState<Data | null>(null);
  const [socialTasks, setSocialTasks] = useState<SocialTask[]>([]);
  const [socialLoading, setSocialLoading] = useState(true);
  const [socialError, setSocialError] = useState('');
  const [landingReady, setLandingReady] = useState(false);
  const [landingAuthReady, setLandingAuthReady] = useState(false);
  const landingLoadedOnce = useRef(false);
  const initialSections = useRef(new Set<string>());
  const [entries, setEntries] = useState<Entry[]>([]);
  const [historyPage, setHistoryPage] = useState(0);
  const [historyMore, setHistoryMore] = useState(false);
  const historyCursors = useRef<string[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [resultsPage, setResultsPage] = useState(0);
  const [resultsHasNext, setResultsHasNext] = useState(false);
  const [resultWinners, setResultWinners] = useState<Record<string, WinnerPage>>({});
  const [expandedResult, setExpandedResult] = useState<string | null>(null);
  const [winnerPages, setWinnerPages] = useState<Record<string, number>>({});
  const winnerCursors = useRef<Record<string, string[]>>({});
  const [numbers, setNumbers] = useState<number[]>([]);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [serverOffset, setServerOffset] = useState(0);
  const [clock, setClock] = useState(Date.now());
  const submission = useRef<{ roundId: string; entries: Array<{ number: number; key: string }> } | null>(null);
  const predictionActivityViewed = useRef<string | null>(null);
  const requestedResultId = useRef<string | null>(null);
  const deepLinkedResultOpened = useRef<string | null>(null);
  const loadInFlight = useRef<Promise<void> | null>(null);
  const socialLoadInFlight = useRef<Promise<void> | null>(null);
  const socialTasksLoaded = useRef(false);
  const activitiesLoaded = useRef(false);
  const activityNotifications = useEarnMoreNotifications(view === 'landing');
  const settleLandingSection = useCallback((section: string) => {
    initialSections.current.add(section);
    if (['activities', 'social', 'official', 'community'].every((key) => initialSections.current.has(key))) {
      landingLoadedOnce.current = true;
      setLandingReady(true);
    }
  }, []);
  const clearSubmission = () => { submission.current = null; window.sessionStorage.removeItem('prediction-pending-entry'); };

  const loadSocialTasks = useCallback(async (force = false) => {
    if (socialTasksLoaded.current && !force) return;
    if (socialLoadInFlight.current) return socialLoadInFlight.current;
    setSocialLoading(true);
    setSocialError('');
    const request = (async () => {
      try {
        const result = await socialApi('/api/social-tasks', { signal: AbortSignal.timeout(15000) }) as { tasks?: SocialTask[] };
        if (!Array.isArray(result.tasks)) throw new Error('The task list response was invalid.');
        setSocialTasks(result.tasks);
        socialTasksLoaded.current = true;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'Social tasks are temporarily unavailable.';
        setSocialError(message);
        throw cause;
      } finally {
        settleLandingSection('social');
      }
    })();
    socialLoadInFlight.current = request;
    try { await request; }
    finally {
      if (socialLoadInFlight.current === request) socialLoadInFlight.current = null;
      setSocialLoading(false);
    }
  }, [settleLandingSection]);

  useEffect(() => {
    if (view !== 'landing') return;
    let active = true;
    void initializeAuthSession().finally(() => {
      if (active) setLandingAuthReady(true);
    });
    return () => { active = false; };
  }, [view]);
  useEffect(() => {
    if (view !== 'landing') { initialSections.current.clear(); return; }
    if (!landingAuthReady) return;
    if (landingLoadedOnce.current) { setLandingReady(true); return; }
    setLandingReady(false);
    if (socialTasksLoaded.current) settleLandingSection('social');
    else void loadSocialTasks().catch(() => {});
    if (activitiesLoaded.current) settleLandingSection('activities');
  }, [landingAuthReady, loadSocialTasks, settleLandingSection, view]);
  const load = useCallback(async () => {
    if (loadInFlight.current) return loadInFlight.current;
    const request = (async () => {
      try {
        const result = await api('/api/earn-more', { signal: AbortSignal.timeout(15000) }) as Data;
        if (!result || !Array.isArray(result.activities)) throw new Error('The activity list response was invalid.');
        setData(result);
        if (view === 'landing') setError('');
        else if (!activitiesLoaded.current) setError('');
        activitiesLoaded.current = true;
        setServerOffset(Date.parse(result.serverTime) - Date.now());
      } catch (cause) {
        throw cause;
      } finally {
        settleLandingSection('activities');
      }
    })();
    loadInFlight.current = request;
    try { await request; }
    finally { if (loadInFlight.current === request) loadInFlight.current = null; }
  }, [settleLandingSection, view]);
  const loadHistory = useCallback(async (page = 0) => {
    const cursor = page > 0 ? historyCursors.current[page - 1] : null;
    if (page > 0 && !cursor) throw new Error('History page is no longer available. Refresh and try again.');
    const result = await api(`/api/earn-more/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`) as { entries: Entry[]; hasMore: boolean; nextCursor: string | null };
    if (page === 0) historyCursors.current = [];
    if (result.nextCursor) historyCursors.current[page] = result.nextCursor;
    else historyCursors.current.length = page;
    setEntries((prior) => page ? [...prior, ...result.entries] : result.entries);
    setHistoryPage(page);
    setHistoryMore(result.hasMore);
  }, []);
  const loadResults = useCallback(async (page = 0, roundId?: string) => {
    const query = new URLSearchParams({ page: String(page) });
    if (roundId) query.set('roundId', roundId);
    const result = await api(`/api/earn-more/results?${query.toString()}`) as { results: Result[]; hasNext: boolean };
    setResults(result.results);
    setResultsPage(page);
    setResultsHasNext(result.hasNext);
    setExpandedResult(null);
  }, []);
  const loadResultWinners = useCallback(async (roundId: string, page = 0) => {
    const cursor = page > 0 ? winnerCursors.current[roundId]?.[page - 1] : null;
    if (page > 0 && !cursor) throw new Error('Winner page is no longer available. Refresh the result and try again.');
    const query = new URLSearchParams({ page: String(page) });
    if (cursor) query.set('cursor', cursor);
    const result = await api(`/api/earn-more/results/${roundId}/winners?${query.toString()}`) as WinnerPage;
    if (page === 0) winnerCursors.current[roundId] = [];
    if (result.nextCursor) winnerCursors.current[roundId][page] = result.nextCursor;
    else winnerCursors.current[roundId].length = page;
    setResultWinners((prior) => ({ ...prior, [`${roundId}:${page}`]: result }));
  }, []);

  useEffect(() => {
    if (view !== 'game') {
      requestedResultId.current = null;
      deepLinkedResultOpened.current = null;
      return;
    }
    const requested = new URLSearchParams(window.location.search).get('roundId');
    requestedResultId.current = requested && predictionRoundIdPattern.test(requested) ? requested : null;
    void loadResults(0, requestedResultId.current ?? undefined).catch((cause) => setError(cause.message));
  }, [loadResults, view]);

  useEffect(() => {
    const roundId = requestedResultId.current;
    if (view !== 'game' || !roundId || !results.some((result) => result.id === roundId)) return;
    setExpandedResult(roundId);
    if (deepLinkedResultOpened.current !== roundId) {
      deepLinkedResultOpened.current = roundId;
      void loadResultWinners(roundId).catch((cause) => setError(cause.message));
    }
    requestAnimationFrame(() => document.getElementById(`prediction-result-${roundId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  }, [loadResultWinners, results, view]);

  const visibleRoundId = data?.round?.id;
  useEffect(() => { setAccepted(false); }, [data?.terms?.version]);
  const visibleRoundStatus = data?.round?.status;
  const latestResultId = data?.recentRound?.id;
  useEffect(() => {
    if (view === 'landing' && !landingAuthReady) return;
    const refresh = () => { if (document.visibilityState === 'visible') void load().catch((cause) => setError(cause.message)); };
    refresh();
    if (view === 'history') void loadHistory().catch(() => {});
    if (view === 'history') return;
    const timer = view === 'game' ? window.setInterval(refresh, 10_000) : undefined;
    document.addEventListener('visibilitychange', refresh);
    return () => { if (timer !== undefined) window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [landingAuthReady, load, loadHistory, loadResults, view]);
  useEffect(() => {
    if (view !== 'game') {
      predictionActivityViewed.current = null;
      return;
    }
    const roundId = data?.round?.id;
    if (!data || !roundId || data.round?.status !== 'open' || predictionActivityViewed.current === roundId) return;
    // A retry is restricted to the round currently rendered, so a failed old
    // acknowledgement cannot clear a later round's unread opportunity.
    void api('/api/earn-more/notifications', {
      method: 'PATCH', body: JSON.stringify({ activityId: 'predict_number', roundIds: [roundId] }),
    }).then(() => {
      predictionActivityViewed.current = roundId;
      announceEarnMoreNotificationChange();
    }).catch((cause) => setError(cause instanceof Error ? cause.message : 'Unable to update activity status'));
  }, [data, data?.round?.id, data?.round?.status, view]);
  useEffect(() => {
    if (view === 'game' && latestResultId) void loadResults(0, requestedResultId.current ?? undefined).catch(() => {});
  }, [latestResultId, loadResults, view]);
  useEffect(() => {
    setNumbers([]);
    setSelectedNumber(null);
    setConfirming(false);
    submission.current = null;
    window.sessionStorage.removeItem('prediction-pending-entry');
  }, [visibleRoundId]);
  useEffect(() => {
    if (view === 'history' && visibleRoundStatus === 'completed') void loadHistory().catch(() => {});
  }, [visibleRoundStatus, loadHistory, view]);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try {
      await action();
      await Promise.all([load(), ...(view === 'history' ? [loadHistory()] : [])]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Request failed'); }
    finally { setBusy(false); window.dispatchEvent(new Event('diamond-wallet-changed')); }
  };

  const renderLanding = (activities: Data['activities']) => {
    const games = activities.filter((activity) => activity.activity_type === 'game');
    const gameOrder = ['diamond_flip', 'predict_number', 'diamond_spin'];
    games.sort((left, right) => (gameOrder.includes(left.id) ? gameOrder.indexOf(left.id) : gameOrder.length) -
      (gameOrder.includes(right.id) ? gameOrder.indexOf(right.id) : gameOrder.length));
    const socialTaskIds = new Set(socialTasks.map((task) => task.id));
    const registeredTasks = activities.filter((activity) => activity.activity_type === 'task' && !socialTaskIds.has(activity.id));
    const tasks = socialTasks.filter(task => !task.hidden && !task.archived && !task.deleted_at);
    const renderActivity = (activity: Data['activities'][number]) => {
      const unreadCount = activityNotifications.activities.find((item) => item.activityId === activity.id)?.unreadCount ?? 0;
      const unreadLabel = `${unreadCount} new available ${activity.display_name} ${unreadCount === 1 ? 'opportunity' : 'opportunities'}`;
      const isGame = activity.activity_type === 'game';
      const state = activity.configuration?.state;
      const restricted = activity.id === 'predict_number' && data?.round?.audience === 'subscribers' && !data.hasPaidMembership;
      const status = restricted ? 'Members only' : state === 'coming_soon' ? 'Coming soon' : state === 'paused' ? 'Paused' : activity.enabled ? 'Live' : 'Unavailable';
      const launchAt = activity.configuration?.launchAt;
      const Icon = activity.id === 'diamond_flip' ? Coins : activity.id === 'diamond_spin' ? CircleDot : activity.id === 'predict_number' ? Hash : isGame ? Gamepad2 : ListTodo;
      const action = isGame && activity.enabled ? 'Play game' : isGame ? 'View game' : 'View Task';
      const label = `${isGame && activity.enabled ? 'Play' : 'View'} ${activity.display_name}${unreadCount > 0 ? ' — new available content' : ''}`;
      return <article className={isGame ? 'card earn-activity' : 'earn-task-row'} key={activity.id}>
        {isGame && <div className="earn-activity-top"><Icon className="account-accent" size={22} aria-hidden="true"/>{unreadCount > 0 && <span className="earn-activity-badge" role="img" aria-label={unreadLabel}>{unreadCount > 99 ? '99+' : unreadCount}</span>}</div>}
        <div className="earn-activity-copy">
          <h4 title={activity.display_name}>{activity.display_name}</h4>
          {isGame ? <><p>{activity.description}</p><p className="help"><strong>{status}</strong>{state === 'coming_soon' && launchAt && <> · {new Date(launchAt).toLocaleString()} · {remaining(launchAt, clock + serverOffset)}</>}</p></> : <>{activity.configuration?.reward_diamonds != null && <p className="earn-task-reward">+{activity.configuration.reward_diamonds} ◆</p>}<span className="earn-task-status">{activity.enabled ? 'Available' : 'Unavailable'}</span></>}
        </div>
        {activity.id === 'predict_number' || activity.id === 'diamond_flip' ?
          <GameAccessButton game={activity.id} name={activity.display_name} href={activity.route} label={label}>{action} <ArrowUpRight size={15} aria-hidden="true"/></GameAccessButton> :
          <Link className={`btn ${isGame ? activity.enabled ? 'btn-primary' : '' : 'btn-primary'}`} href={activity.route} aria-label={label}>{action} <ArrowUpRight size={15} aria-hidden="true"/></Link>}
      </article>;
    };
    return <div className="earn-page earn-hub account-page">
    <div className="account-filters" role="group" aria-label="Earn More categories">
      {categories.map(item => <button className="btn" aria-pressed={category === item} key={item} type="button" onClick={() => setCategory(item)}>{item}</button>)}
    </div>
    {error && <div className="notice" role="alert"><p>{error}</p><button className="btn" onClick={() => void load().then(() => setError('')).catch((cause) => setError(cause.message))}>Retry activities</button></div>}
    <section className="earn-hub-section" aria-labelledby="earn-stake-heading" hidden={category !== 'All' && category !== 'Stake'}>
      <h3 id="earn-stake-heading">Stake</h3>
      {data?.stakeEnabled ? <div className="card earn-stake-card">
        <div className="account-inline"><Layers3 className="account-accent" size={23} aria-hidden="true"/><h4>Universal Stake Pool</h4></div>
        <p>Provide Diamond liquidity for eligible games and share in pool results. Returns vary and losses are possible.</p>
        <Link className="btn btn-primary btn-wide" href="/earn-more/stake">Explore Stake <ArrowUpRight size={16} aria-hidden="true"/></Link>
      </div> : <p className="help">Staking is currently unavailable.</p>}
    </section>
    <section className="earn-hub-section" aria-labelledby="earn-games-heading" hidden={category !== 'All' && category !== 'Games'}>
      <h3 id="earn-games-heading">Games</h3>
      {data?.diamondFlipUnavailable && <p className="notice" role="status">Diamond Flip status is temporarily unavailable.</p>}
      {games.length > 0 ? <div className="earn-activity-grid">{games.map(renderActivity)}</div> : <p className="help">No games are available right now.</p>}
    </section>
    <section className="earn-hub-section" aria-labelledby="earn-tasks-heading" hidden={category !== 'All' && category !== 'Tasks'}>
      <h3 id="earn-tasks-heading">Community Tasks</h3><div className="earn-task-list">{socialError && <p className="notice campaign-list-notice" role="alert">Social tasks could not be loaded. <button className="btn" disabled={socialLoading} onClick={() => void loadSocialTasks(true).catch(() => {})}>Retry social tasks</button></p>}{registeredTasks.map(renderActivity)}{tasks.map(task => {
        const taskStatus = task.submission?.status === 'approved' ? 'Completed'
          : task.submission?.status === 'pending' ? 'Pending review'
          : task.submission?.status === 'rejected' ? 'Rejected'
          : task.is_open ? 'Available' : 'Unavailable';
        return <article className="earn-task-row" key={task.id}>
          <div className="earn-activity-copy"><h4>{task.title}</h4><p className="earn-task-reward">+{task.reward_diamonds} ◆</p><span className="earn-task-status">{taskStatus}</span></div>
          <Link className="btn btn-primary" href={`/earn-more/social/${task.id}`} aria-label={`View Task: ${task.title}`}>View Task</Link>
        </article>;
      })}<CampaignCards onInitialSettled={() => settleLandingSection('official')}/></div>
    <CampaignCards community onInitialSettled={() => settleLandingSection('community')}/>
    </section>
  </div>;
  };

  if (view === 'landing') {
    return <div className="earn-more-initial">
      {!landingReady && <DiamondLoader mode="content" message="Loading activities" accessibleLabel="Loading activities"/>}
      <div hidden={!landingReady}>{renderLanding(data?.activities ?? [])}</div>
    </div>;
  }
  if (!data) return <section className="card"><h2>{view === 'history' ? 'My Predictions' : 'Predict Number'}</h2><p role="status">{error || 'Loading…'}</p><button className="btn" onClick={() => void load().catch((cause) => setError(cause.message))}>Retry</button></section>;
  const r = data.enabled ? data.round : null;
  const now = clock + serverOffset;
  const lifecycle = r ? predictionLifecycle(r, now) : null;
  const own = r ? data.currentEntries : [];
  const balance = BigInt(data.availableDiamonds);
  const entryCost = BigInt(r?.entry_cost ?? 0);
  const remainingUserEntries = r && entryCost > 0n ? Math.max(0, Number(BigInt(r.max_user_diamonds) / entryCost - BigInt(data.currentEntryCount))) : 0;
  const remainingPoolEntries = r && entryCost > 0n ? Math.max(0, Number((BigInt(r.max_pool) - BigInt(r.pool)) / entryCost)) : 0;
  const remainingEntries = Math.min(remainingUserEntries, remainingPoolEntries);
  const eligible = r?.audience !== 'subscribers' || data.hasPaidMembership;
  const total = entryCost * BigInt(numbers.length);
  const options = r ? predictionOptions(r) : fallbackOptions;
  const chosenNumber = selectedNumber !== null && options.includes(selectedNumber) ? selectedNumber : options[0];
  const accepting = Boolean(data.enabled && r && lifecycle?.canEnter && remainingPoolEntries > 0);
  const canAdd = Boolean(accepting && eligible && data.termsAccepted && options.length > 0 && remainingEntries > numbers.length && balance >= entryCost * BigInt(numbers.length + 1));
  const counts = numbers.reduce<Record<number, number>>((result, number) => { result[number] = (result[number] ?? 0) + 1; return result; }, {});
  const gameStatus = !data.enabled || !r ? 'Not Available' : r.status === 'entries_closed' && now < Date.parse(r.closes_at) ? 'Pool Full' : lifecycle?.statusLabel === 'Result pending' ? 'Results Pending' : lifecycle?.statusLabel === 'Waiting for round activation' ? 'Scheduled' : lifecycle?.statusLabel ?? 'Not Available';
  const gameClock = !r ? 'No active prediction round' : lifecycle?.countdownTarget ? remaining(lifecycle.countdownTarget, now) : lifecycle?.statusLabel === 'Result pending' || r.status === 'settling' ? 'Finalizing result' : r.status === 'scheduled' ? 'Waiting for round activation' : r.status === 'settlement_failed' ? 'Result under review' : 'Finalizing result';
  const gameClockLabel = !r ? 'Game status' : lifecycle?.countdownTarget ? r.status === 'scheduled' ? 'Game opens in' : 'Result in' : 'Result status';
  const latestWinningNumber = data.recentRound?.winning_number;

  if (view === 'game' && data.enabled && data.terms && !data.termsAccepted) {
    return <div className="earn-page predict-terms-page">
      <Link className="predict-back" href="/earn-more"><ArrowLeft size={16}/> Earn More</Link>
      <section className="card"><p className="eyebrow">BEFORE YOU PLAY</p><h2>Predict Number Terms & Conditions</h2>
        <p className="help">Version {data.terms.version}. Please read and accept these terms to enter the game.</p>
        <div className="earn-terms" tabIndex={0}>{data.terms.body.split('\n').map((line, index) => <p key={index}>{line}</p>)}</div>
        <label className="earn-checkbox"><input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)}/> I have read and accept the Predict Number Terms & Conditions.</label>
        {error && <p className="notice" role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={!accepted || busy} onClick={() => void run(async () => {
          await api('/api/earn-more/terms', { method: 'POST', body: JSON.stringify({ version: data.terms?.version, accepted: true }) });
          setAccepted(false);
        })}>Accept & Continue</button>
      </section>
    </div>;
  }

  if (view === 'history') return <div className="earn-page">
    <div className="predict-page-top"><div><Link className="predict-back" href="/earn-more/predict-number"><ArrowLeft size={16}/> Predict Number</Link><h2>My Predictions</h2></div><button className="btn" onClick={() => void loadHistory().catch((cause) => setError(cause.message))}><RefreshCw size={15}/> Refresh</button></div>
    {error && <p className="notice" role="alert">{error}</p>}{notice && <p className="notice" role="status">{notice}</p>}
    <section className="card"><h3>Entries and claims</h3>{data.unclaimedCount > 1 && <button className="btn btn-primary" disabled={busy} onClick={() => void run(async () => { const result = await api('/api/earn-more/claim', { method: 'POST', body: JSON.stringify({ claimAll: true }) }) as { claimed_count: number }; setNotice(`${result.claimed_count} winning allocations claimed.`); })}>Claim All Winnings{data.unclaimedDiamonds !== '0' ? ` · ${fmt(data.unclaimedDiamonds)} ◆` : ''}</button>}{entries.length ? <div className="tablewrap"><table className="table"><thead><tr><th>Round</th><th>Number</th><th>Entered</th><th>Result</th><th>Diamonds</th><th>Action</th></tr></thead><tbody>{entries.map((entry) => {
      const allocation = single(entry.prediction_allocations), refund = single(entry.prediction_refunds), round = entry.prediction_rounds;
      return <tr key={entry.id}><td>{round ? roundLabel(round.opens_at || round.closes_at) : new Date(entry.created_at).toLocaleDateString()}<small style={{display:'block'}}>Numbers {round?.number_min}–{round?.number_max}</small></td><td>{entry.number}</td><td>{fmt(entry.stake)} ◆</td><td>{round?.status === 'completed' ? `Winning number: ${round.winning_number}` : round?.status === 'cancelled' ? 'Cancelled' : round?.status?.replaceAll('_', ' ')}</td><td>{allocation ? `${fmt(allocation.amount)} ◆ won` : refund ? `${fmt(refund.amount)} ◆ refunded` : round?.status === 'completed' ? entry.number === round.winning_number ? 'Winning entry · 0 ◆' : 'No win' : 'Pending'}</td><td>{allocation && !allocation.claimed_at ? <button className="btn btn-primary" disabled={busy} onClick={() => void run(async () => { await api('/api/earn-more/claim', { method: 'POST', body: JSON.stringify({ allocationId: allocation.id }) }); setNotice('Winnings claimed.'); })}>Claim</button> : allocation?.claimed_at ? 'Claimed' : '—'}</td></tr>;
    })}</tbody></table></div> : <p>No predictions yet.</p>}{historyMore && <button className="btn" onClick={() => void loadHistory(historyPage + 1)}>Older predictions</button>}</section>
  </div>;

  return <div className="earn-page predict-page">
    <div className="predict-page-top"><Link className="predict-back" href="/earn-more"><ArrowLeft size={16}/> Earn More</Link><div className="predict-actions"><Link className="btn btn-primary predict-my-predictions" href="/earn-more/my-predictions">Claim/View My Predictions{BigInt(data.unclaimedDiamonds) > 0n ? ` · ${fmt(data.unclaimedDiamonds)} ◆` : ''}</Link><button className="btn predict-refresh" aria-label="Refresh game" onClick={() => void Promise.all([load(), loadResults(resultsPage)]).catch((cause) => setError(cause.message))}><RefreshCw size={15}/></button></div></div>
    {error && <p className="notice" role="alert">{error}</p>}{notice && <p className="notice" role="status">{notice}</p>}

    <section className="card predict-section" aria-labelledby="predict-status-heading">
      <div className="predict-section-head"><div><p className="eyebrow">GAME STATUS & STATISTICS</p><h2 id="predict-status-heading">Predict Number</h2></div><span className="predict-state">{gameStatus}</span></div>
      <div className="predict-countdown"><span>{gameClockLabel}</span><strong role="timer">{gameClock}</strong></div>
      {!r && <p className="predict-note">No prediction game is available right now.</p>}
      <div className="predict-stats"><div><span>Current Pool</span><strong>{fmt(r?.pool)} ◆</strong></div><div><span>Maximum Pool</span><strong>{fmt(r?.max_pool)} ◆</strong></div><div><span>Entry Cost</span><strong>{fmt(r?.entry_cost)} ◆</strong></div><div><span>Platform Fee</span><strong>{feeText(r?.fee_bps ?? data.platformFeeBps)}</strong></div></div>
      {r && <><p className="predict-meta">Numbers {r.number_min}–{r.number_max} · {r.audience === 'subscribers' ? 'Subscribers only' : 'Everyone'} · {r.entry_count} entries</p><details className="predict-fairness"><summary>How the winning number is chosen</summary><p>When the countdown ends, the server makes a cryptographic draw that selects one number uniformly from this round’s displayed range. The draw uses a private seed that stays hidden while entries are open; the winning number is shown after the round closes.</p></details></>}
    </section>

    <section className="card predict-section" aria-labelledby="predict-choose-heading">
      <div className="predict-section-head"><div><p className="eyebrow">PLAY</p><h2 id="predict-choose-heading">Choose Your Predictions</h2></div>{r && <span className="predict-small-count">{remainingUserEntries} entries left</span>}</div>
      <p className="predict-balance">Available balance <strong>{fmt(data.availableDiamonds)} ◆</strong></p>
      <PredictionNumberGrid options={options} selected={canAdd ? chosenNumber : undefined} onSelect={setSelectedNumber} disabled={!canAdd} counts={counts}/>
      {!r ? <p className="predict-note">Predictions are unavailable until a new game starts.</p>
        : options.length === 0 ? <p className="predict-note">Prediction numbers are temporarily unavailable.</p>
        : !eligible ? <div className="predict-note">An active paid membership is required for this round. <Link href="/premium">View Membership Plans</Link></div>
        : !accepting ? <p className="predict-note">{r.status === 'scheduled' ? 'Predictions open when this round starts.' : r.status === 'entries_closed' ? 'The pool is full. Results will be published at the scheduled time.' : 'Entries are closed for this round.'}</p>
        : remainingUserEntries === 0 ? <p className="predict-note">You have reached your entry limit for this round.</p>
        : remainingPoolEntries === 0 ? <p className="predict-note">The pool is full. No more entries can be submitted.</p>
        : balance < entryCost * BigInt(numbers.length + 1) ? <p className="predict-note">You need more diamonds to add another prediction.</p>
        : <p className="predict-note">Tap a number, then add it to your predictions. You can choose a number more than once.</p>}
      {r && <><button className="btn predict-add" disabled={!canAdd || chosenNumber === undefined} onClick={() => { clearSubmission(); setNumbers((prior) => [...prior, chosenNumber]); }}>Add {chosenNumber ?? 'number'}</button>
        {numbers.length > 0 && <div className="predict-selection"><div className="predict-selection-head"><strong>Your selections ({numbers.length})</strong><span>Total {fmt(total.toString())} ◆</span></div><div className="predict-chips">{numbers.map((number, index) => <span className="predict-chip" key={`${number}-${index}`}>{number}<button type="button" aria-label={`Remove prediction ${index + 1}`} onClick={() => { clearSubmission(); setNumbers((prior) => prior.filter((_, selectedIndex) => selectedIndex !== index)); }}>×</button></span>)}</div><p className="predict-note">Platform fee on completed rounds: {feeText(r.fee_bps)}. Correct entries share the pool after the fee; if nobody wins, entries are refunded after the fee.</p>
          {!confirming ? <button className="btn btn-primary" disabled={!accepting || !eligible || total > balance || busy || numbers.length > remainingEntries} onClick={() => setConfirming(true)}>Review & Confirm</button>
            : <div className="predict-confirm"><p>Confirm {numbers.length} {numbers.length === 1 ? 'entry' : 'entries'} for {fmt(total.toString())} ◆? Selected: {numbers.join(', ')}.</p><button className="btn btn-primary" disabled={busy || !accepting || numbers.length > remainingEntries} onClick={() => void run(async () => {
              const saved = window.sessionStorage.getItem('prediction-pending-entry');
              const previous = saved ? JSON.parse(saved) as { roundId: string; entries: Array<{ number: number; key: string }> } : null;
              const payload = submission.current ?? (previous?.roundId === r.id && previous.entries?.map((entry) => entry.number).join(',') === numbers.join(',') ? previous : null) ?? { roundId: r.id, entries: numbers.map((number) => ({ number, key: crypto.randomUUID() })) };
              submission.current = payload;
              window.sessionStorage.setItem('prediction-pending-entry', JSON.stringify(payload));
              await api('/api/earn-more/entries', { method: 'POST', body: JSON.stringify(payload) });
              clearSubmission(); setNumbers([]); setConfirming(false); setNotice('Predictions entered.');
            })}>Confirm entries</button><button className="btn" onClick={() => setConfirming(false)}>Back</button></div>}
        </div>}
        {BigInt(data.currentEntryCount) > 0n && <div className="predict-confirmed"><strong>Your confirmed predictions</strong><p>{own.map((entry) => entry.number).join(', ')}{BigInt(data.currentEntryCount) > BigInt(own.length) ? ' …' : ''} · {fmt(data.currentEntryCount)} {BigInt(data.currentEntryCount) === 1n ? 'entry' : 'entries'}</p></div>}
      </>}
    </section>

    <section className="card predict-section" aria-labelledby="predict-results-heading">
      <div className="predict-section-head"><div><p className="eyebrow">PAST ROUNDS</p><h2 id="predict-results-heading">Game Results</h2></div><Trophy size={19} aria-hidden="true"/></div>
      <div className="predict-latest"><div><span>LATEST WINNING NUMBER</span><p>{latestWinningNumber === null || latestWinningNumber === undefined ? 'No results yet.' : 'Most recently completed round'}</p></div><strong>{latestWinningNumber ?? '—'}</strong></div>
      {results.length ? <div className="predict-results-list">{results.map((result) => {
        const winnersPageData = resultWinners[`${result.id}:${winnerPages[result.id] ?? 0}`];
        const winnersPage = winnerPages[result.id] ?? 0;
        const shownWinners = winnersPageData?.winners ?? [];
        const expanded = expandedResult === result.id;
        return <article className="predict-result" id={`prediction-result-${result.id}`} key={result.id}>
          <div className="predict-result-head"><div><strong>{roundLabel(result.opens_at)}</strong><span>{new Date(result.completed_at).toLocaleString()}</span></div><span className="predict-result-number">{result.winning_number}</span></div>
          {result.winningEntries === null ? <p className="predict-note">Result details are temporarily unavailable.</p> : result.winningEntries === 0 ? <p className="predict-no-winners"><strong>No Winners</strong><span>Refunded After Fee</span></p> : <><p className="predict-note">{result.winningEntries} winning {result.winningEntries === 1 ? 'entry' : 'entries'}</p><button className="predict-text-button" onClick={() => { if (expanded) { setExpandedResult(null); return; } setExpandedResult(result.id); if (!winnersPageData) void loadResultWinners(result.id, winnersPage).catch((cause) => { setError(cause.message); setExpandedResult(null); }); }}>{expanded ? 'Hide winners' : 'View winners'}</button>
            {expanded && (winnersPageData ? <div className="predict-winners">{shownWinners.length ? shownWinners.map((winner, index) => <div key={`${winner.username}-${winnersPage}-${index}`}><span>{winner.username}</span><strong>{fmt(winner.amount)} ◆</strong><small>{winner.status}</small></div>) : <p>There are no diamond allocations for this result.</p>}{(winnersPage > 0 || winnersPageData.hasMore) && <div className="predict-pagination"><button className="btn" disabled={winnersPage === 0} onClick={() => { const next = winnersPage - 1; setWinnerPages((prior) => ({ ...prior, [result.id]: next })); if (!resultWinners[`${result.id}:${next}`]) void loadResultWinners(result.id, next).catch((cause) => setError(cause.message)); }}>Previous</button><span>Page {winnersPage + 1}</span><button className="btn" disabled={!winnersPageData.hasMore} onClick={() => { const next = winnersPage + 1; setWinnerPages((prior) => ({ ...prior, [result.id]: next })); if (!resultWinners[`${result.id}:${next}`]) void loadResultWinners(result.id, next).catch((cause) => setError(cause.message)); }}>Next</button></div>}</div> : <p className="predict-note">Loading winners…</p>)}
          </>}
        </article>;
      })}</div> : <p className="predict-note">No results yet.</p>}
      <div className="predict-pagination"><button className="btn" disabled={resultsPage === 0} onClick={() => void loadResults(resultsPage - 1).catch((cause) => setError(cause.message))}>Previous</button><span>Page {resultsPage + 1}</span><button className="btn" disabled={!resultsHasNext} onClick={() => void loadResults(resultsPage + 1).catch((cause) => setError(cause.message))}>Next</button></div>
    </section>
  </div>;
}
