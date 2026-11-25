'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Bookmark, BookOpen, Copy, Play } from 'lucide-react';
import { AccessibleDialog } from '@/components/AccessibleDialog';
import { getAuthSession, initializeAuthSession, subscribeAuthState } from '@/lib/supabase/auth';
import { getLoginHref } from '@/lib/supabase/auth-navigation';
import { promptRequest, PromptRequestError } from '@/lib/prompts/client';
import { normalizePromptAccount, promptAccessLabel } from '@/lib/prompts/normalize';
import { PROMPT_MAX_OFFSET, type PromptAccount, type PromptCard, type PromptCatalog } from '@/lib/prompts/catalog';
import styles from './PromptLibrary.module.css';

export function PromptLibrary({ catalog, category, selected, query, offset, unavailable }: {
  catalog: PromptCatalog; category?: string; selected?: PromptCard; query: string; offset: number; unavailable: boolean;
}) {
  const [signedIn,setSignedIn] = useState(false);
  const [authReady,setAuthReady] = useState(false);
  const [preview,setPreview]=useState<string>();
  const [account,setAccount] = useState<PromptAccount>();
  const [accountOwner,setAccountOwner] = useState<string | null>(null);
  const accountOwnerRef = useRef<string | null>(null);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [accessError,setAccessError] = useState(false);
  const [limited,setLimited] = useState(false);
  const [favorites,setFavorites] = useState(false);
  const [pagePending,startPageTransition] = useTransition();
  const [opened,setOpened] = useState<{item:PromptCard;content:string}>();
  const inFlight = useRef(false);
  const pageRequestInFlight = useRef(false);
  const router = useRouter();
  const accountRequest = useRef(0);
  useEffect(()=>{
    if (!pagePending) pageRequestInFlight.current=false;
  },[pagePending,offset]);
  const refresh = async () => normalizePromptAccount(await promptRequest<unknown>('/api/prompts?account=1'));
  useEffect(()=>{
    let active=true;
    const sync=(session: Awaited<ReturnType<typeof initializeAuthSession>>) => {
      if (!active) return;
      const generation=++accountRequest.current;
      const actor=session?.user.id ?? null;
      setAuthReady(true);
      setSignedIn(Boolean(session));
      if (actor !== accountOwnerRef.current) {
        setAccount(undefined);
        setAccountOwner(actor);
        accountOwnerRef.current=actor;
        setOpened(undefined);
        setPreview(undefined);
        setFavorites(false);
      }
      setAccessError(false);
      if (!session) { setAccount(undefined); setAccountOwner(null); accountOwnerRef.current=null; return; }
      void refresh().then(value=>{
        if(active && generation===accountRequest.current && getAuthSession()?.user.id===actor) {
          setAccount(value); setAccountOwner(actor);
        }
      }).catch(()=>{
        if(active && generation===accountRequest.current && getAuthSession()?.user.id===actor) setAccessError(true);
      });
    };
    const unsub=subscribeAuthState(sync);
    void initializeAuthSession().then(sync).catch(()=>{});
    const visible = () => {
      if (document.visibilityState === 'visible') void initializeAuthSession().then(session=>{
        if (!active) return;
        if ((session?.user.id ?? null) === accountOwnerRef.current) {
          setAuthReady(true);
          setSignedIn(Boolean(session));
          if (session) {
            const generation=++accountRequest.current;
            void refresh().then(value=>{
              if (active && generation===accountRequest.current && getAuthSession()?.user.id===session.user.id) {
                setAccount(value); setAccessError(false);
              }
            }).catch(()=>{
              if (active && generation===accountRequest.current && getAuthSession()?.user.id===session.user.id) setAccessError(true);
            });
          }
        } else sync(session);
      }).catch(()=>{});
    };
    document.addEventListener('visibilitychange',visible);
    return ()=>{ active=false; unsub(); document.removeEventListener('visibilitychange',visible); };
  },[]);

  useEffect(()=>{
    if (!account) return;
    const reset=Date.parse(account.day+'T00:00:00Z')+86400000;
    const expiry=account.paidUntil ? Date.parse(account.paidUntil) : Infinity;
    const remaining=Math.max(1000,Math.min(reset,expiry)-Date.now()+1000);
    const timer=window.setTimeout(()=>{
      setOpened(undefined);setPreview(undefined);setLimited(false);
      const session=getAuthSession();
      const actor=session?.user.id;
      setAccount(undefined);
      setAccessError(false);
      if (session) {
        const generation=++accountRequest.current;
        void refresh().then(value=>{
          if (generation===accountRequest.current && getAuthSession()?.user.id===actor) setAccount(value);
        }).catch(()=>{if (generation===accountRequest.current && getAuthSession()?.user.id===actor) setAccessError(true);});
      }
    },remaining);
    return ()=>window.clearTimeout(timer);
  },[account]);
  useEffect(()=>{
    if (!selected || !account) return;
    let active=true;
    void promptRequest<{content?:string}>('/api/prompts',{id:selected.id,action:'preview'})
      .then(data=>{if(active) setPreview(data.content);}).catch(()=>{});
    return ()=>{active=false;};
  },[selected,account]);

  async function act(item: PromptCard, action: 'open'|'copy'|'launch'|'save'|'remove') {
    if (inFlight.current) return;
    if (!signedIn) { window.location.assign(getLoginHref('/prompts/'+item.slug,'')); return; }
    const actor=getAuthSession()?.user.id;
    if (!actor) { window.location.assign(getLoginHref('/prompts/'+item.slug,'')); return; }
    inFlight.current=true;
    setBusy(true); setError(''); setNotice(''); setLimited(false);
    try {
      const result = await promptRequest<{content?:string;launch?:string}>('/api/prompts',{
        id:item.id,action:action==='copy'?'open':action,...(action==='launch'?{token:crypto.randomUUID()}:{}),
      });
      if (getAuthSession()?.user.id!==actor) return;
      if (result.launch) {
        window.location.assign('/chat?promptLaunch='+encodeURIComponent(result.launch));
        return;
      }
      if (result.content) {
        if (action==='copy') {
          try { await navigator.clipboard.writeText(result.content); setNotice('Prompt copied.'); }
          catch { setOpened({item,content:result.content}); setNotice('Select the prompt text to copy it.'); }
        } else setOpened({item,content:result.content});
      }
      const next=await refresh();
      if (getAuthSession()?.user.id===actor) setAccount(next);
    } catch (cause) {
      if (cause instanceof PromptRequestError && cause.code==='AUTH_REQUIRED') {
        window.location.assign(getLoginHref('/prompts/'+item.slug,''));
      } else if (cause instanceof PromptRequestError && cause.code==='PROMPT_LIMIT') {
        setLimited(true);
        void refresh().then(value=>{if (getAuthSession()?.user.id===actor) setAccount(value);}).catch(()=>{});
      } else setError(cause instanceof Error ? cause.message : 'Prompt request failed.');
    } finally { setBusy(false); inFlight.current=false; }
  }
  const list = favorites ? account?.favorites ?? [] : selected ? [selected] : catalog.items;
  const base = category ? `/prompts/${category}` : '/prompts';
  const url = (position: number) => {
    const params=new URLSearchParams();
    if (query) params.set('q',query);
    if (position) params.set('offset',String(position));
    return params.size ? base+'?'+params.toString() : base;
  };
  const movePage = (position: number) => {
    if (pagePending || pageRequestInFlight.current || position < 0 || position === offset) return;
    pageRequestInFlight.current=true;
    startPageTransition(()=>router.push(url(position),{scroll:false}));
  };
  const card = (item: PromptCard, badge?: string) => {
    const saved=account?.favorites.some(favorite=>favorite.id===item.id);
    const label=badge ?? (item.featured?'Featured':'');
    return <article className={`card ${styles.prompt}`} key={item.id}>
      <small>{catalog.categories.find(entry=>entry.slug===item.category)?.name ?? item.category}{label?' · '+label:''}</small>
      <h3><Link href={`/prompts/${item.slug}`}>{item.title}</Link></h3><p>{item.description}</p>
      <div className={styles.actions}>
        <button className="btn btn-primary" disabled={busy} onClick={()=>void act(item,'launch')}><Play/> Try Prompt</button>
        <button className="btn" disabled={busy} onClick={()=>void act(item,'open')}><BookOpen/> View Prompt</button>
        {signedIn && <>
          <button className="btn" disabled={busy} onClick={()=>void act(item,'copy')}><Copy/> Copy Prompt</button>
          <button className="btn" disabled={busy} aria-pressed={Boolean(saved)} onClick={()=>void act(item,saved?'remove':'save')}>
            <Bookmark/> {saved?'Saved':'Save Favorite'}
          </button>
        </>}
      </div>
    </article>;
  };
  return <div className={styles.page}>
    <form action={base} className={styles.search} role="search">
      <label>Search prompts<input name="q" type="search" className="input" defaultValue={query} maxLength={120} placeholder="Search prompts..."/></label>
      <button className="btn" type="submit">Search</button>
    </form>
    <nav className={styles.filters} aria-label="Prompt categories">
      <Link href="/prompts" aria-current={!category&&!selected?'page':undefined} className="btn">All Categories</Link>
      {catalog.categories.map(item=><Link key={item.slug} href={`/prompts/${item.slug}`} aria-current={category===item.slug?'page':undefined} className="btn">{item.name}</Link>)}
      {signedIn && <button className="btn" aria-pressed={favorites} onClick={()=>setFavorites(value=>!value)}>Favorites</button>}
    </nav>
    <p className={styles.access} role="status">{promptAccessLabel(
      account && accountOwner === getAuthSession()?.user.id ? account : undefined,
      authReady,signedIn,unavailable,accessError,
    )}</p>
    {unavailable && <p className="notice" role="status">The catalog is temporarily unavailable. <Link className="subtle-link" href={base}>Refresh library</Link></p>}
    {error && <p className="notice" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {limited && <div className="notice" role="alert"><p>{account ? `You’ve used your ${account.limit} prompt${account.limit===1?'':'s'} for today.` : 'You’ve reached today’s prompt access limit.'} Access resets at 00:00 UTC.</p><Link className="btn" href="/premium">View plans</Link></div>}
    {!selected && !category && !query && !offset && !favorites && <>
      {!!catalog.picks.length && <section><h2>Today&apos;s AI Picks</h2><div className={styles.grid}>{catalog.picks.map(item=>card(item,item.publishedAt.slice(0,10)===new Date().toISOString().slice(0,10)?'New Today':undefined))}</div></section>}
      {!!catalog.trending.length && <section><h2>Trending</h2><div className={styles.grid}>{catalog.trending.map(item=>card(item,'Trending'))}</div></section>}
    </>}
    <section>
      <h2>{favorites?'Favorites':selected?'Prompt Preview':category?catalog.categories.find(item=>item.slug===category)?.name:'All Prompts'}</h2>
      {list.length ? <div className={styles.grid}>{list.map(item=>card(item))}</div> : <p>{favorites?'Your saved prompts will appear here.':query?'No prompts match this search.':'No prompts have been published here yet.'}</p>}
    </section>
    {selected&&preview&&!favorites&&<section className="card"><h2>Full Prompt</h2><p className={styles.content}>{preview}</p></section>}
    {!favorites&&!selected&&<nav className={styles.pagination} aria-label="Prompt pages" aria-busy={pagePending}>
      <button className="btn" type="button" disabled={pagePending||offset===0}
        onClick={()=>movePage(Math.max(0,offset-catalog.perPage))}>Previous</button>
      <span aria-live="polite">Page {catalog.page}</span>
      <button className="btn" type="button" disabled={pagePending||!catalog.hasNext||offset>=PROMPT_MAX_OFFSET}
        onClick={()=>movePage(offset+catalog.perPage)}>Next</button>
    </nav>}
    {opened&&<AccessibleDialog titleId="prompt-view-title" busy={false} onClose={()=>setOpened(undefined)} className={styles.dialog}>
      <h3 id="prompt-view-title">{opened.item.title}</h3><p className={styles.content}>{opened.content}</p>
      <button className="btn" onClick={()=>setOpened(undefined)}>Close</button>
    </AccessibleDialog>}
  </div>;
}
