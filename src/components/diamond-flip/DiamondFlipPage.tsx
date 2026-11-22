'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GoldCoin } from './GoldCoin';
import { FlipApiError, countdownText, diamondFormat as fmt, flipApi, flipPost } from './client';
import { countdownSeconds, quoteWager, feePercent, type CoinFace } from '@/lib/diamond-flip/rules';
import { verifyAcceptedFlip, type AcceptedFlipReceipt } from '@/lib/diamond-flip/verify';
import type { ClaimQuote, Flip, FlipSnapshot } from '@/lib/diamond-flip/types';
import { AccessibleDialog } from '@/components/AccessibleDialog';
import { DiamondLoader } from '@/components/DiamondLoader';
import { WithdrawalTiming } from './WithdrawalTiming';
import { getAuthSession } from '@/lib/supabase/auth';
import { announceEarnMoreNotificationChange } from '@/lib/earn-more/useNotifications';
import styles from './DiamondFlip.module.css';

type PendingFlip = { action: 'flip'; id: string; choice: CoinFace; wager: string; clientSeed: string; feeBps: number; commitment?:string; protocol?:'diamond-flip:v1';originalObserved?:boolean };
type LiquidityPayload = { action:'deposit'|'withdraw'|'mode'; key:string; amount:string; auto:boolean; preferenceRevision?:string };
type TermsIntent = 'flip'|'deposit'|'reinvest'|'read';
type FlipPhase = 'idle'|'processing'|'uncertain';
const pendingKey = 'diamond-flip-pending-v1';
const storageKey = (kind: string) => `${kind}:${getAuthSession()?.user.id || 'signed-out'}`;
const globalAmount = (value?: string) => value !== undefined && /^\d+$/.test(value) ? fmt(value) : '—';

export function DiamondFlipPage({ view = 'game', embedded = false }: { view?: 'game'|'liquidity'; embedded?: boolean }) {
 const [data,setData] = useState<FlipSnapshot|null>(null), [error,setError] = useState(''), [notice,setNotice] = useState('');
 const [verificationNotice,setVerificationNotice] = useState('');
 const [wager,setWager] = useState('10'), [choice,setChoice] = useState<CoinFace>('heads'), [deposit,setDeposit] = useState(''), [withdraw,setWithdraw] = useState('');
 const [auto,setAuto] = useState(true), [busy,setBusy] = useState(false), [clock,setClock] = useState(Date.now()), [offset,setOffset] = useState(0), [page,setPage] = useState(0);
 const [confirm,setConfirm] = useState<'flip'|'deposit'|'withdraw'|'claim'|null>(null), [prepared,setPrepared] = useState<{id:string;commitment:string;feeBps:number;protocol:'diamond-flip:v1'}|null>(null);
 const [result,setResult] = useState<Flip|null>(null), [animating,setAnimating] = useState(false), [pending,setPending] = useState<PendingFlip|null>(null);
 const [flipPhase,setFlipPhase] = useState<FlipPhase>('idle');
 const [statusCheckReady,setStatusCheckReady] = useState(false);
 const [claimQuote,setClaimQuote] = useState<ClaimQuote|null>(null), [pendingClaim,setPendingClaim] = useState<string|null>(null);
 const [pendingLiquidity,setPendingLiquidity] = useState<LiquidityPayload|null>(null);
 const [termsOpen,setTermsOpen] = useState(false), [termsChecked,setTermsChecked] = useState(false), [termsIntent,setTermsIntent] = useState<TermsIntent>('read');
 const preferenceDirty=useRef(false),preferenceBase=useRef<string|null>(null);
 const [preferenceConflict,setPreferenceConflict]=useState(false);
 const latest = useRef<FlipSnapshot|null>(null), initialized = useRef(false);
 useEffect(()=>{setTermsChecked(false);},[data?.terms.version]);
 const fetching = useRef<{page:number;promise:Promise<FlipSnapshot>}|null>(null), fetchSequence = useRef(0);
 const inFlight = useRef(false), timer = useRef<ReturnType<typeof setTimeout>|null>(null), mounted = useRef(true);
 const confirmedFlipIds = useRef(new Set<string>()), statusSequence = useRef(0);
 const pollTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
 const liquidityKey = useRef<{signature:string;key:string}|null>(null);
 const load = useCallback(async () => {
   if(fetching.current?.page===page)return fetching.current.promise;
   const sequence=++fetchSequence.current;
   const promise=(async()=>{
   const next = await flipApi<FlipSnapshot>(`/api/diamond-flip?page=${page}`);
   if (!mounted.current||sequence!==fetchSequence.current) return next;
   if (latest.current && latest.current.availableDiamonds !== next.availableDiamonds) window.dispatchEvent(new Event('diamond-wallet-changed'));
   if(!preferenceDirty.current){setAuto(next.position.autoReinvest);preferenceBase.current=next.position.preferenceRevision;}
   else if(preferenceBase.current!==next.position.preferenceRevision){setPreferenceConflict(true);}
   latest.current = next;
   initialized.current=true;
   const accepted=next.flips.find(f=>f.status==='accepted');
   if(accepted&&!confirmedFlipIds.current.has(accepted.id)){setPending(current=>current||{action:'flip',id:accepted.id,choice:accepted.choice,wager:accepted.wager,feeBps:accepted.feeBps,clientSeed:accepted.client_seed,commitment:accepted.commitment,protocol:'diamond-flip:v1',originalObserved:false});setStatusCheckReady(true);setFlipPhase(current=>current==='uncertain'?'uncertain':'processing');}
   const completed=next.flips.find(f=>f.status==='completed'&&confirmedFlipIds.current.has(f.id));
   if(completed){setPending(current=>current?.id===completed.id?null:current);setFlipPhase('idle');}
   setData(next); setOffset(Date.parse(next.serverTime)-Date.now());
   return next;
   })();
   fetching.current={page,promise};
   try{return await promise;}finally{if(fetching.current?.promise===promise)fetching.current=null;}
 },[page]);
 useEffect(()=>{
   mounted.current=true; let stopped=false;
   const refresh=()=>{if(!stopped&&document.visibilityState==='visible'&&!inFlight.current)void load().catch(e=>setError(e.message));};
   refresh();
   const interval=setInterval(()=>{const state=latest.current;if(state&&(state.state==='coming_soon'||state.pendingFlips.length>0||state.withdrawals.some(w=>w.status!=='completed')))refresh();},15000);
   document.addEventListener('visibilitychange',refresh);
   try{const value=localStorage.getItem(storageKey(pendingKey))||sessionStorage.getItem(storageKey(pendingKey));if(value){setPending(JSON.parse(value));setFlipPhase('processing');setStatusCheckReady(true);}}catch{/* Server history remains authoritative. */}
   try{const value=sessionStorage.getItem(storageKey('diamond-flip-liquidity-v1'));if(value){const previous=JSON.parse(value) as LiquidityPayload;setPendingLiquidity(previous);liquidityKey.current={signature:JSON.stringify({action:previous.action,amount:previous.amount,mode:previous.auto}),key:previous.key};}}catch{/* Authenticated history can recover a completed operation. */}
   try{const id=sessionStorage.getItem(storageKey('diamond-flip-claim-v1'));if(id)setPendingClaim(id);}catch{/* Completed claims remain in authenticated history. */}
   return()=>{stopped=true;mounted.current=false;clearInterval(interval);document.removeEventListener('visibilitychange',refresh);};
 },[load]);
 useEffect(()=>{
  if(!pending||flipPhase!=='processing'||!statusCheckReady)return;
  const id=pending.id, sequence=++statusSequence.current;let stopped=false,attempts=0;
  const check=async()=>{
   if(stopped||sequence!==statusSequence.current||!mounted.current)return;
   attempts++;
   try{
    const response=await flipApi<{status:string;flip?:Flip}>(`/api/diamond-flip?flipId=${encodeURIComponent(id)}`);
    if(stopped||sequence!==statusSequence.current||!mounted.current)return;
    if(response.status==='completed'&&response.flip){confirmedFlipIds.current.add(id);setError('');setNotice('');setResult(response.flip);setPending(null);setFlipPhase('idle');localStorage.removeItem(storageKey(pendingKey));sessionStorage.removeItem(storageKey(pendingKey));await verify(response.flip);const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;setAnimating(!reduced);if(!reduced)timer.current=setTimeout(()=>setAnimating(false),2400);return;}
    if(response.status==='expired'){setPending(null);setFlipPhase('idle');localStorage.removeItem(storageKey(pendingKey));sessionStorage.removeItem(storageKey(pendingKey));setNotice('The request was not accepted. No wager was charged.');return;}
    if(response.status==='not_found'&&attempts<6){pollTimer.current=setTimeout(check,2000);return;}
    if(response.status==='accepted'&&attempts<6){pollTimer.current=setTimeout(check,2000);return;}
    setFlipPhase('uncertain');
   }catch{
    if(attempts<6){pollTimer.current=setTimeout(check,2000);return;}
    setFlipPhase('uncertain');
   }
  };
  pollTimer.current=setTimeout(check,1200);
  return()=>{stopped=true;if(pollTimer.current)clearTimeout(pollTimer.current);};
 },[pending,flipPhase,statusCheckReady]);
 useEffect(()=>{const tick=setInterval(()=>{if(document.visibilityState==='visible')setClock(Date.now());},1000);return()=>clearInterval(tick);},[]);
 useEffect(()=>()=>{if(timer.current)clearTimeout(timer.current);},[]);
 useEffect(()=>{if(!data)return;void flipPost({action:'view',version:data.availabilityVersion}).then(announceEarnMoreNotificationChange).catch(()=>{});},[data?.availabilityVersion]); // eslint-disable-line react-hooks/exhaustive-deps
 const now=clock+offset;
 const run=async(fn:()=>Promise<void>)=>{
  if(inFlight.current)return;
  inFlight.current=true;setBusy(true);setError('');setNotice('');
  try{await fn();await load();window.dispatchEvent(new Event('diamond-wallet-changed'));}
  catch(e){setError(e instanceof Error?e.message:'Request failed');void load().catch(()=>{});}
  finally{inFlight.current=false;setBusy(false);}
 };
 const openTerms=(intent:TermsIntent)=>{setTermsIntent(intent);setTermsChecked(false);setTermsOpen(true);};
 const acceptTerms=()=>void run(async()=>{
  if(!data||!termsChecked)return;
  await flipPost({action:'terms',version:data.terms.version});
  setData(current=>current?{...current,termsAccepted:true}:current);
  setTermsOpen(false);setTermsChecked(false);
  setNotice(termsIntent==='deposit'?'Terms accepted. Return to My Liquidity and press Add liquidity when you are ready.':termsIntent==='reinvest'?'Terms accepted. Return to My Liquidity and save your reinvestment preference when you are ready.':'Terms accepted. Return to the game and press Flip Now when you are ready.');
 });
 const prepare=()=>void run(async()=>{
  const value=await flipPost<{id:string;commitment:string;protocol:'diamond-flip:v1'}>({action:'prepare'});
  setPrepared({...value,feeBps:data!.traderFeeBps});setConfirm('flip');
 });
 const beginFlip=()=>{if(!data?.termsAccepted){openTerms('flip');return;}void prepare();};
 const submitFlip=(body?:PendingFlip)=>void run(async()=>{
  if(!body&&!prepared)return;
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  const payload:PendingFlip=body||{action:'flip',id:prepared!.id,choice,wager,feeBps:prepared!.feeBps,commitment:prepared!.commitment,protocol:prepared!.protocol,originalObserved:true,clientSeed:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')};
  localStorage.setItem(storageKey(pendingKey),JSON.stringify(payload));
  if(payload.commitment&&payload.protocol&&payload.originalObserved!==false){const quoted=quoteWager(BigInt(payload.wager),BigInt(payload.feeBps));const receipt:AcceptedFlipReceipt={id:payload.id,commitment:payload.commitment,protocol:payload.protocol,clientSeed:payload.clientSeed,choice:payload.choice,wager:payload.wager,fee:quoted.fee.toString(),feeBps:payload.feeBps,netWager:quoted.netWager.toString()};const receiptKey=storageKey('diamond-flip-receipt')+':'+payload.id;if(!localStorage.getItem(receiptKey))localStorage.setItem(receiptKey,JSON.stringify(receipt));}
  sessionStorage.setItem(storageKey(pendingKey),JSON.stringify(payload));setPending(payload);setFlipPhase('processing');setStatusCheckReady(false);setConfirm(null);setResult(null);setAnimating(false);
  try{await flipPost(payload);setStatusCheckReady(true);}catch(cause){if(cause instanceof FlipApiError&&cause.requestRejected){setPending(null);setFlipPhase('idle');setStatusCheckReady(false);localStorage.removeItem(storageKey(pendingKey));sessionStorage.removeItem(storageKey(pendingKey));throw cause;}setStatusCheckReady(true);throw cause;}
  setPage(0);
  const next=await flipApi<FlipSnapshot>('/api/diamond-flip');if(confirmedFlipIds.current.has(payload.id))return;setData(next);latest.current=next;
  const settled=next.flips.find(f=>f.id===payload.id);
  if(settled?.status==='completed'){
   confirmedFlipIds.current.add(payload.id);localStorage.removeItem(storageKey(pendingKey));sessionStorage.removeItem(storageKey(pendingKey));setPending(null);setFlipPhase('idle');setPrepared(null);setResult(settled);await verify(settled);
   const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;setAnimating(!reduceMotion);
   if(!reduceMotion)timer.current=setTimeout(()=>setAnimating(false),2400);
  }else {setFlipPhase('processing');setNotice('Your wager was accepted. The result is processing.');}
 });
 const liquidity=(action:'deposit'|'withdraw'|'mode',amount='0',mode=auto,revision=preferenceBase.current||data?.position.preferenceRevision)=>void run(async()=>{
  const signature=JSON.stringify({action,amount,mode});
  if(liquidityKey.current?.signature!==signature)liquidityKey.current={signature,key:crypto.randomUUID()};
  const payload:LiquidityPayload={action,key:liquidityKey.current.key,amount,auto:mode,...(action==='mode'?{preferenceRevision:revision}:{})};
  sessionStorage.setItem(storageKey('diamond-flip-liquidity-v1'),JSON.stringify(payload));setPendingLiquidity(payload);
  try{await flipPost(payload);}catch(cause){if(cause instanceof FlipApiError&&cause.requestRejected){sessionStorage.removeItem(storageKey('diamond-flip-liquidity-v1'));setPendingLiquidity(null);liquidityKey.current=null;}throw cause;}
  if(action==='mode'){preferenceDirty.current=false;setPreferenceConflict(false);}
  sessionStorage.removeItem(storageKey('diamond-flip-liquidity-v1'));setPendingLiquidity(null);liquidityKey.current=null;setConfirm(null);
  window.dispatchEvent(new Event('diamond-wallet-changed'));
  setNotice(action==='withdraw'?'Withdrawal reserved. Your 24-hour cooldown has started.':'Liquidity settings updated.');
 });
 const startDeposit=()=>{if(!data?.termsAccepted){openTerms('deposit');return;}setConfirm('deposit');};
 const saveReinvestment=()=>{if(auto&&!data?.termsAccepted){openTerms('reinvest');return;}liquidity('mode','0',auto);};
 const previewClaim=()=>void run(async()=>{const preview=await flipPost<ClaimQuote>({action:'claim-preview'});setClaimQuote(preview);setConfirm('claim');});
 const claim=(id=claimQuote?.id)=>void run(async()=>{
  if(!id)return;sessionStorage.setItem(storageKey('diamond-flip-claim-v1'),id);setPendingClaim(id);
  try{const value=await flipPost<ClaimQuote>({action:'claim',id});sessionStorage.removeItem(storageKey('diamond-flip-claim-v1'));setPendingClaim(null);setClaimQuote(null);setConfirm(null);setNotice(`Successfully claimed ${fmt(value.net)} diamonds. ${fmt(value.fee)} diamonds were burned as the claim fee.`);}
  catch(cause){if(cause instanceof FlipApiError&&cause.requestRejected){sessionStorage.removeItem(storageKey('diamond-flip-claim-v1'));setPendingClaim(null);setClaimQuote(null);setConfirm(null);}throw cause;}
 });
 let quote:ReturnType<typeof quoteWager>|null=null;
 try{quote=quoteWager(BigInt(wager),BigInt(confirm==='flip'&&prepared?prepared.feeBps:data?.traderFeeBps??1000));}catch{/* Input feedback below. */}
 const eligible=Boolean(data&&(data.audience==='everyone'||data.hasPaidMembership));
 const canStartParticipation=Boolean(data?.participationEnabled&&data.state==='active'&&eligible);
 const validWager=Boolean(quote&&data&&quote.wager>=BigInt(data.minWager)&&quote.wager<=BigInt(data.maxWager)&&quote.wager%BigInt(data.wagerIncrement)===0n);
 const launchSeconds=data?.launchAt?Math.max(0,Math.ceil((Date.parse(data.launchAt)-now)/1000)):null;
 useEffect(()=>{if(data?.state!=='coming_soon'||!data.launchAt||Date.parse(data.launchAt)>now)return;void load().catch(()=>{});},[launchSeconds===0]); // eslint-disable-line react-hooks/exhaustive-deps
 if(!data)return error
  ? <section className="card"><h2>Diamond Flip</h2><p role="alert">{error}</p><button className="btn" onClick={()=>void load().catch(e=>setError(e.message))}>Refresh</button></section>
  : <DiamondLoader mode="content" message="Loading game and liquidity" accessibleLabel="Loading Diamond Flip game and liquidity"/>;
 const verify=async(f:Flip)=>{
  if(!f.outcome||!f.seed_reveal)return;
  let original:AcceptedFlipReceipt|null=null;
  try{const value=localStorage.getItem(storageKey('diamond-flip-receipt')+':'+f.id);if(value)original=JSON.parse(value);}catch{/* Database receipt remains available; do not claim an independent local receipt. */}
  const proof={roundId:f.id,commitment:f.commitment,serverSeed:f.seed_reveal,clientSeed:f.client_seed,outcome:f.outcome,choice:f.choice,wager:String(f.wager),fee:String(f.fee),feeBps:f.feeBps,payout:String(f.payout||'0')};
  const status=await verifyAcceptedFlip(proof,original||f.receipt);
  setVerificationNotice(status==='invalid'?'Fairness verification failed: proof or accepted receipt mismatch. Contact support with this flip ID.':status==='receipt-missing'?'Cryptographic proof is consistent, but original commitment evidence is missing. This flip is unverified.':original?'Fairness verified: proof, payout and original saved commitment receipt match.':'Proof and payout match the immutable accepted database receipt. No independently saved browser receipt is available; privileged operator control remains a limitation.');
 };


 const termsDialog=termsOpen&&<AccessibleDialog titleId="flip-terms-title" descriptionId="flip-terms-intro" busy={busy} onClose={()=>setTermsOpen(false)} className={styles.termsDialog}><h3 id="flip-terms-title">Diamond Flip — Terms &amp; Conditions</h3><p id="flip-terms-intro">Please read before playing.</p><div className={styles.termsBody}>{data.terms.body}</div>{!data.termsAccepted&&<label className={styles.termsCheck}><input type="checkbox" checked={termsChecked} onChange={event=>setTermsChecked(event.target.checked)}/> <span>I have read and agree to the Diamond Flip Terms &amp; Conditions.</span></label>}<div className="actions"><button className="btn" disabled={busy} onClick={()=>setTermsOpen(false)}>{data.termsAccepted?'Close':'Cancel'}</button>{!data.termsAccepted&&<button className="btn btn-primary" disabled={busy||!termsChecked} onClick={acceptTerms}>{busy?'Saving…':'I Agree & Continue'}</button>}</div></AccessibleDialog>;
 const confirmationPending=confirm==='claim'?Boolean(pendingClaim):confirm==='deposit'||confirm==='withdraw'?Boolean(pendingLiquidity):false;
 const confirmation=confirm&&<AccessibleDialog titleId="flip-confirm-title" descriptionId="flip-confirm-description" busy={busy||confirmationPending} onClose={()=>setConfirm(null)}><h3 id="flip-confirm-title">Confirm {confirm==='flip'?'your flip':confirm==='claim'?'staking profits':confirm==='withdraw'?'liquidity withdrawal':'liquidity deposit'}</h3><p id="flip-confirm-description" className="help">Review the details before submitting. Accepted requests remain recoverable.</p>{confirm==='claim'&&claimQuote?<><p>Claimable balance / gross claim: {fmt(claimQuote.gross)} diamonds.</p><p>Current profit claim fee: {feePercent(claimQuote.feeBps)}.</p><p>Diamonds burned: {fmt(claimQuote.fee)}.</p><p>You receive: <b>{fmt(claimQuote.net)} diamonds.</b></p><p className="help">Fractional claim fees carry forward. A changed fee or balance requires a refreshed confirmation.</p></>:confirm==='flip'&&quote?<><p>Wager: {wager} ◆ · Choice: {choice}</p><p>Trader fee: {feePercent(prepared?.feeBps??data.traderFeeBps)} · Burned once: {quote.fee.toString()} ◆</p><p>Possible winning payout: {quote.winningPayout.toString()} ◆. A loss forfeits your full wager.</p></>:<><p>Amount: {confirm==='deposit'?deposit:withdraw} ◆ · Fee: 0 ◆</p>{confirm==='withdraw'?<><p>Current position: {fmt(data.position.value)} ◆</p><p>Cooldown: 24 hours. Estimated earliest release: {new Date(now+86400000).toLocaleString()}. The server records the release timestamp when the request is accepted.</p><p>Accepted flip obligations can prevent safe reservation. Reserved funds stop earning or bearing pool losses.</p></>:<p>{data.position.deposited!=='0'?`Deposit preserves your saved Auto-Reinvest ${data.position.autoReinvest?'ON':'OFF'} preference. Save checkbox changes separately.`:`Initial Auto-Reinvest ${auto?'ON':'OFF'}.`} Liquidity can lose value.</p>}</>}<div className="actions"><button className="btn" disabled={busy||confirmationPending} onClick={()=>setConfirm(null)}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={()=>confirm==='claim'?claim():confirm==='flip'?submitFlip():liquidity(confirm==='deposit'?'deposit':'withdraw',confirm==='deposit'?deposit:withdraw)}>{confirm==='claim'?'Confirm Claim':'Confirm'}</button></div></AccessibleDialog>;

 if(view==='liquidity')return <div className={styles.page}>
  {!embedded && <Link href="/earn-more/diamond-flip" className="subtle-link">← Back to Game</Link>}
  <header className={styles.header}><div><p className="eyebrow">DIAMOND FLIP</p><h2>{embedded ? 'Diamond Flip Stake' : 'My Liquidity'}</h2><p>Manage your pool position, claims, and withdrawals.</p></div><span className={styles.badge}>{data.state.replaceAll('_',' ')}</span></header>
  {error&&<p className="notice" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}
  {verificationNotice&&<p className="notice" role="status">{verificationNotice}</p>}
  {pendingClaim&&<p className="notice">Your claim needs confirmation. <button className="btn" disabled={busy} onClick={()=>claim(pendingClaim)}>Recover the same claim</button></p>}
  {pendingLiquidity&&<p className="notice">Your previous {pendingLiquidity.action} request needs confirmation. <button className="btn" disabled={busy} onClick={()=>liquidity(pendingLiquidity.action,pendingLiquidity.amount,pendingLiquidity.auto,pendingLiquidity.preferenceRevision)}>Recover the same request</button></p>}
  {!data.participationEnabled&&<p className="notice" role="status">New wagers and deposits are disabled by the server feature flag. Existing claims and withdrawals remain available.</p>}
  <section className="card"><h3>Liquidity Management</h3>{preferenceConflict&&<p role="alert">Your saved preference changed in another session. Your unsaved selection has been kept. <button className="btn" onClick={()=>{setAuto(data.position.autoReinvest);preferenceDirty.current=false;preferenceBase.current=data.position.preferenceRevision;setPreferenceConflict(false);}}>Use current saved preference</button></p>}<label className="field"><span><input type="checkbox" checked={auto} onChange={e=>{if(!preferenceDirty.current)preferenceBase.current=data.position.preferenceRevision;preferenceDirty.current=true;setAuto(e.target.checked);}}/> Auto-reinvest future profits</span></label><p className="help">On: gains stay invested and share future losses. Off: realized whole-diamond gains become separately claimable. Existing claimable profits stay separate.</p><button className="btn" disabled={busy||Boolean(pendingLiquidity)||preferenceConflict||!/[1-9]/.test(data.position.shares)} onClick={saveReinvestment}>Save reinvestment preference</button><div className={styles.liquidityActions}><label className="field">Add liquidity<input className="input" inputMode="numeric" value={deposit} onChange={e=>setDeposit(e.target.value.replace(/\D/g,''))}/></label><button className="btn btn-primary" disabled={!canStartParticipation||busy||Boolean(pendingLiquidity)||!deposit} onClick={startDeposit}>Add liquidity · 0% fee</button><label className="field">Remove liquidity<input className="input" inputMode="numeric" value={withdraw} onChange={e=>setWithdraw(e.target.value.replace(/\D/g,''))}/></label><button className="btn" disabled={busy||Boolean(pendingLiquidity)||!withdraw} onClick={()=>setConfirm('withdraw')}>Remove liquidity · 24h cooldown · 0% fee</button></div><p className="help">Available to request: {data.pool.exposure==='0'?fmt(data.position.value):'0'} ◆. Accepted flip obligations must settle before a withdrawal can be reserved.</p><button className="btn btn-primary" disabled={busy||Boolean(pendingClaim)||data.position.claimable==='0'} onClick={previewClaim}>Claim Profits · {feePercent(data.claimFeeBps)} fee</button><p className="help">The exact claim fee and net amount are shown for review before confirmation. Fractional claim fees carry forward rather than being discarded.</p><button className="subtle-link" onClick={()=>openTerms('read')}>Read current terms and risk disclosures</button></section>
  <div className={styles.liquidityOverview}><section className="card"><h3>Community Pool Statistics</h3><dl className={styles.stats}><dt>Active liquidity</dt><dd>{fmt(data.pool.equity)} ◆</dd><dt>Reserved flip exposure</dt><dd>{fmt(data.pool.exposure)} ◆</dd><dt>Segregated profits</dt><dd>{fmt(data.pool.claimable)} ◆</dd><dt>Withdrawal reserves</dt><dd>{fmt(data.pool.withdrawals)} ◆</dd><dt>Liquidity providers</dt><dd>{data.pool.providers}</dd></dl></section>
  <section className="card"><h3>My Liquidity Statistics</h3><dl className={styles.stats}><dt>Current position</dt><dd>{fmt(data.position.value)} ◆</dd><dt>Total deposited</dt><dd>{fmt(data.position.deposited)} ◆</dd><dt>Profit / loss</dt><dd>{fmt(data.position.profitLoss)} ◆</dd><dt>Pool shares</dt><dd>{data.position.shares}</dd><dt>Pool ownership</dt><dd>{data.position.ownershipPercent}%</dd><dt>Claimable profits</dt><dd>{fmt(data.position.claimable)} ◆</dd><dt>Gross profits claimed</dt><dd>{fmt(data.position.claimed)} ◆</dd><dt>Net profits received</dt><dd>{fmt(data.position.claimedNet)} ◆</dd><dt>Claim fees burned</dt><dd>{fmt(data.position.claimFeesBurned)} ◆</dd><dt>Total game fees burned</dt><dd>{globalAmount(data.gameFeesBurned)} ◆</dd><dt>Withdrawal requests</dt><dd>{fmt(data.position.withdrawn)} ◆</dd><dt>Auto-reinvestment</dt><dd>{data.position.autoReinvest?'On':'Off'}</dd></dl></section></div>
  <section className="card"><h3>Withdrawal Requests</h3><p className="help">The cooldown uses each server-recorded request timestamp. Release can take longer when pool safety checks require it.</p><div className={styles.withdrawals}>{data.withdrawals.map(w=><article className={styles.withdrawal} key={w.id}><h4>{fmt(w.amount)} ◆ · {w.status}</h4><p>Fee: 0 diamonds</p><WithdrawalTiming requestedAt={w.requested_at} eligibleAt={w.eligible_at} completed={w.status==='completed'} now={now}/>{embedded && w.status!=='completed' && Date.parse(w.eligible_at)<=now && <button className="btn" disabled={busy} onClick={()=>void run(async()=>{
    await flipApi('/api/stake',{method:'POST',body:JSON.stringify({pool:'diamond_flip',action:'finalize',key:crypto.randomUUID(),unstake:w.id})});
    setNotice('Unstake credited to your wallet.');
  })}>Finalize Unstake</button>}{w.last_error&&<p role="alert">{w.last_error}. Reserved funds remain pending for safe retry.</p>}</article>)}</div>{!data.withdrawals.length&&<p className="help">No withdrawal requests yet.</p>}</section>
  <section className="card"><h3>Flip History</h3><div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Choice / result</th><th>Wager</th><th>Burn</th><th>Payout</th><th>Status</th><th>Fairness</th></tr></thead><tbody>{data.flips.map(f=><tr key={f.id}><td>{new Date(f.created_at).toLocaleString()}</td><td>{f.choice} / {f.outcome||'pending'}</td><td>{fmt(f.wager)}</td><td>{fmt(f.fee)} ({feePercent(f.feeBps)})</td><td>{fmt(f.payout||'0')}</td><td>{f.status}</td><td><button className="btn" disabled={f.status!=='completed'} onClick={()=>void verify(f)}>Verify</button></td></tr>)}</tbody></table></div></section>
  <section className="card"><h3>Liquidity &amp; Wallet History</h3><div className="tablewrap"><table className="table"><thead><tr><th>Date</th><th>Activity</th><th>Wallet change</th><th>Pool change</th><th>Burn</th><th>Fee / gross claim</th></tr></thead><tbody>{data.history.map(l=><tr key={l.id}><td>{new Date(l.created_at).toLocaleString()}</td><td>{l.event.replaceAll('_',' ')}</td><td>{fmt(l.available)}</td><td>{fmt(l.pool)}</td><td>{fmt(l.burn)}</td><td>{l.details.fee_bps!==undefined?feePercent(l.details.fee_bps):'—'}{l.details.gross?` · ${fmt(l.details.gross)} ◆ gross`:''}</td></tr>)}</tbody></table></div><div className="actions"><button className="btn" disabled={page===0} onClick={()=>setPage(page-1)}>Newer history</button><button className="btn" disabled={data.history.length<50&&data.flips.length<50&&data.withdrawals.length<50} onClick={()=>setPage(page+1)}>Older history</button><button className="btn" onClick={()=>void load().catch(e=>setError(e.message))}>Refresh status</button></div></section>
  {confirmation}{termsDialog}
 </div>;

 return <div className={styles.page}>
  <Link href="/earn-more" className={`subtle-link ${styles.gameBackLink}`}>← Back to Earn More</Link>
  <header className={`${styles.header} ${styles.gameHeader}`}><div><p className="eyebrow">THE COMMUNITY COIN</p><h2>Diamond Flip</h2><p>Pick a side. Every flip is verifiable.</p></div><div className={styles.headerActions}><span className={styles.badge}>{data.state.replaceAll('_',' ')}</span><span className={styles.liquiditySlot}><span className="btn btn-primary" aria-hidden="true">My Liquidity</span><Link className={`btn btn-primary ${styles.liquidityLink}`} href="/earn-more/stake">Stake</Link></span></div></header>
  {error&&<p className="notice" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}
  {verificationNotice&&<p className="notice" role="status">{verificationNotice}</p>}
  {!data.participationEnabled&&<p className="notice" role="status">New participation is disabled by the server feature flag. Existing wagers, claims and withdrawals remain available.</p>}
  {!eligible&&<p className="notice">New wagers and deposits are for paid subscribers. Existing liquidity, withdrawals, and claims remain accessible. <Link href="/premium">View memberships</Link></p>}
  <section className={styles.globalStats} aria-label="Global Diamond Flip statistics"><article><span>{data.stakeEnabled ? 'Game Liquidity' : 'Available Liquidity'}</span><strong>{globalAmount(data.stakeEnabled ? data.globalStats?.availableLiquidity : (data.globalStats?.legacyAvailableLiquidity ?? data.globalStats?.availableLiquidity))} ◆</strong></article><article><span>Total Diamonds Wagered</span><strong>{globalAmount(data.globalStats?.totalDiamondsWagered)} ◆</strong></article><article aria-label="Finalized Diamond Flip game fees burned"><span>Total Diamonds Burned</span><strong>{globalAmount(data.globalStats?.totalDiamondsBurned)} ◆</strong></article></section>
  <section className={`card ${styles.game}`}>
   {data.state==='coming_soon'?<><GoldCoin motion="preview" size={170}/><h3>Coming Soon</h3><p>{data.launchAt?new Date(data.launchAt).toLocaleString():'Launch date to be announced.'}</p>{launchSeconds!==null&&<p className={styles.countdown}>{launchSeconds>0?countdownText(launchSeconds):'Checking launch availability…'}</p>}</>:<GoldCoin key={result?.id||pending?.id||'selection'} face={result?.outcome||choice} motion={animating?'settled':flipPhase==='processing'?'showcase':'select'} size={170}/>}
   {flipPhase==='processing'&&<p className="help" role="status">{pending?'Processing your flip…':'Submitting your flip…'}</p>}
   {result?.status==='completed'&&result.outcome&&!animating&&<div className={`${styles.result} ${result.outcome===result.choice?styles.win:styles.loss}`} role="status">
    {result.outcome===result.choice?<><b>{`You won ${fmt(result.payout||'0')} diamonds.`}</b><span>{result.outcome} · Fee burned: {fmt(result.fee)} ◆</span></>
      :<><b>You lost!</b><span>{`Lost ${fmt(result.wager)} ◆`}</span></>}
   </div>}
   {pending&&flipPhase==='uncertain'&&<div className="notice" role="status"><p>We couldn&apos;t confirm the status of this flip. Check or recover the same request before placing another wager.</p><button className="btn" disabled={busy} onClick={()=>{setStatusCheckReady(true);setFlipPhase('processing');setNotice('Checking the existing flip…');}}>Check again</button><button className="btn" disabled={busy} onClick={()=>{setStatusCheckReady(true);setFlipPhase('processing');submitFlip(pending);}}>Recover the same flip</button><button className="btn" disabled={busy} onClick={()=>void run(async()=>{const response=await flipPost<{status:string}>({action:'abandon',id:pending.id});if(response.status==='expired'){localStorage.removeItem(storageKey(pendingKey));sessionStorage.removeItem(storageKey(pendingKey));setPending(null);setFlipPhase('idle');setNotice('Unaccepted request cleared. No wager was charged.');}else {setStatusCheckReady(true);setFlipPhase('processing');setNotice('This wager was accepted and will settle normally.');}})}>Clear only if unaccepted</button><button className="btn" disabled={busy} onClick={()=>{setStatusCheckReady(true);setFlipPhase('processing');setNotice('Checking the existing flip…');}}>Check result</button></div>}
   <div className={styles.choices}>{(['heads','tails'] as const).map(side=><button key={side} type="button" className={`${styles.side} ${choice===side?styles.selected:''}`} aria-pressed={choice===side} disabled={busy||animating||flipPhase!=='idle'||Boolean(pending)} onClick={()=>setChoice(side)}>{side==='heads'?'◇ Heads':'◇ Tails'}</button>)}</div>
   <label className="field">Your wager (diamonds)<input className="input" inputMode="numeric" value={wager} onChange={e=>setWager(e.target.value.replace(/\D/g,''))}/></label>
   <p className="help">Maximum available wager: {fmt(data.maxWager)} diamonds · Wallet: {fmt(data.availableDiamonds)} ◆</p>
   {quote?<div className={styles.quote}><span>Trader fee ({feePercent(data.traderFeeBps)}) <b>{quote.fee.toString()} ◆</b></span><span>Potential winning payout <b>{quote.winningPayout.toString()} ◆</b></span></div>:<p className="help">Enter a valid wager in increments of {data.wagerIncrement} diamonds.</p>}
   <button className="btn btn-primary" disabled={!canStartParticipation||busy||animating||flipPhase!=='idle'||!validWager||Boolean(pending)} onClick={beginFlip}>{busy||flipPhase==='processing'?'Processing…':result?'Flip Again':'Flip Now'}</button>
   {!data.termsAccepted&&<p className="help">Accept the current terms before your first wager or liquidity deposit.</p>}
   <button className="subtle-link" onClick={()=>openTerms('read')}>Read Diamond Flip terms</button>
   {data.state==='paused'&&<p className="help">New participation is paused. Existing settlements, claims and withdrawals remain available.</p>}
  </section>
  {confirm&&confirmation}{termsDialog}
 </div>;
}
