'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';

type RequestRow={requestId:string;status:'requested'|'burned';acknowledgedBalance:string;requestedAt:string;burnedAmount?:string|null};
type Snapshot={availableDiamonds:string;usdcEquivalent:string|null;diamondsPerUsdc:number|null;request:RequestRow|null;blockers:string[]};
const blockerNames:Record<string,string>={reserved_diamonds:'Reserved Diamonds must be released or settled.',pending_deposit:'A pending deposit must be completed or closed.',pending_withdrawal:'A pending withdrawal must be completed or refunded.',staking_position:'An active staking or liquidity position must be withdrawn.',pending_unstake:'A pending unstaking request must finish.',unsettled_game:'An open game or unclaimed game reward must settle.',referral_rewards:'Referral commissions must be settled or claimed.',pending_rewards:'A reward, task or campaign entitlement must be resolved.'};

export function AccountDeletionRequest({accessToken}:{accessToken:string|null}) {
 const [data,setData]=useState<Snapshot|null>(null);const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [ack,setAck]=useState(false);const [typed,setTyped]=useState('');
 const load=useCallback(async()=>{if(!accessToken){setData(null);return;}const response=await fetch('/api/account/deletion',{headers:{Authorization:`Bearer ${accessToken}`},cache:'no-store'});const result=await response.json();if(!response.ok)throw new Error('Account deletion status is temporarily unavailable.');setData(result);},[accessToken]);
 useEffect(()=>{let live=true;void load().catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[load]);
 const submit=async()=>{if(!accessToken||!data)return;setBusy(true);setError('');try{const response=await fetch('/api/account/deletion',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${accessToken}`},body:JSON.stringify({confirmation:typed,burnAcknowledged:ack,acknowledgedBalance:data.availableDiamonds})});const result=await response.json();if(!response.ok)throw new Error(result.message||'The request could not be submitted. Sign in again and retry.');await load();setTyped('');}catch(e){setError(e instanceof Error?e.message:'The request could not be submitted.');}finally{setBusy(false);}};
 return <section className="card account-deletion-card" aria-labelledby="delete-account-heading"><h3 className="section-title" id="delete-account-heading"><AlertTriangle size={18} aria-hidden="true"/> Account deletion</h3>
 <p className="help">Request permanent closure of your AI EARN account. Eligible Diamonds may be withdrawn first. Any remaining available Diamonds are burned only after Admin review, an unchanged balance check and resolution of outstanding obligations.</p>
 {error&&<p className="notice" role="alert">{error}</p>}{!data?<p className="help" role="status">Loading your account balance and closure status…</p>:<>
 <div className="three"><div className="mini-card"><small>Available Diamonds</small><b>{BigInt(data.availableDiamonds).toLocaleString()} ◆</b></div><div className="mini-card"><small>Current USDC equivalent</small><b>{data.usdcEquivalent===null?'Unavailable':`$${data.usdcEquivalent} USDC`}</b></div><div className="mini-card"><small>Withdrawal rate</small><b>{data.diamondsPerUsdc?`${data.diamondsPerUsdc.toLocaleString()} ◆ / USDC`:'Unavailable'}</b></div></div>
 <p className="help">This is an estimate using the current configured rate; it is not a guaranteed payout. <a className="subtle-link" href="/withdraw">Review or request an eligible withdrawal</a> before submitting.</p>
 {data.blockers.length>0&&<div className="notice"><b>Items requiring resolution</b><ul>{data.blockers.map(x=><li key={x}>{blockerNames[x]||'An outstanding financial item must be resolved.'}</li>)}</ul><p>Submitting a request does not cancel these items. The team can approve the burn only after the blockers clear.</p></div>}
 {data.request&&<div className="notice" role="status"><b>Request status: {data.request.status==='requested'?'Waiting for Admin review':'Burn recorded; account closure review remains'}</b><p>Balance acknowledged: {BigInt(data.request.acknowledgedBalance).toLocaleString()} ◆ · submitted {new Date(data.request.requestedAt).toLocaleString()}</p>{data.request.status==='burned'&&<p>Recorded burn: {BigInt(data.request.burnedAmount||'0').toLocaleString()} ◆</p>}</div>}
 {(!data.request||data.request.status==='requested')&&<>
 <label className="checkrow"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/> I understand that Admin approval burns the full acknowledged remaining available balance, without a withdrawal fee or transfer to another account.</label>
 <label className="field">Type DELETE to confirm<input className="input" value={typed} onChange={e=>setTyped(e.target.value)} autoComplete="off"/></label>
 <button className="btn" disabled={busy||!ack||typed!=='DELETE'||!accessToken} onClick={()=>void submit()}><Trash2 size={16} aria-hidden="true"/>{busy?'Submitting…':data.request?'Confirm updated balance':'Request account deletion'}</button>
 <p className="help">For security, sign in again and submit within five minutes of signing in. Submitting a request does not immediately disable your account; you can withdraw eligible Diamonds and resolve obligations while it awaits review.</p>
 </>}</>}</section>;
}
