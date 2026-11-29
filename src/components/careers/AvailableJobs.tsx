'use client';

import Link from 'next/link';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {DiamondLoader} from '@/components/DiamondLoader';
import {getAccessToken,getAuthSession} from '@/lib/supabase/auth';
import {deadlineSignal,REQUEST_DEADLINES} from '@/lib/security/request-deadline';
import type {Job} from '@/lib/careers/matching';

export type AvailableJob={fingerprint:string;job:Job;status:'discovered'|'saved'|'applied'|'interviewing'|'hired'|'rejected';notes:string;source:'available'};
type BrowseResult={enabled:false}|{enabled:true;tier:string;allowance:number;paidAllowance:number;used:number;remaining:number;jobs:AvailableJob[]};
const dailyResults=new Map<string,{result:BrowseResult;expiresAt:number}>();
const utcDay=()=>new Date().toISOString().slice(0,10);
const isCurrent=(item:AvailableJob)=>!item.job.unavailable&&[item.job.availableUntil,item.job.expiresAt].every(expiry=>!expiry||Date.parse(expiry)>Date.now());
const utcDayEnd=()=>{const next=new Date();next.setUTCHours(24,0,0,0);return next.getTime();};

export function updateAvailableJobCache(fingerprint:string,status:AvailableJob['status'],notes:string){
 const userId=getAuthSession()?.user?.id;
 if(!userId)return;
 const key=userId+':'+utcDay(),entry=dailyResults.get(key);
 if(!entry||!entry.result.enabled)return;
 dailyResults.set(key,{...entry,result:{...entry.result,jobs:entry.result.jobs.map(item=>item.fingerprint===fingerprint?{...item,status,notes}:item)}});
}

export function AvailableJobs({renderJob,active=true}:{renderJob:(item:AvailableJob)=>ReactNode;active?:boolean}){
 const [result,setResult]=useState<BrowseResult|null>(null);
 const [busy,setBusy]=useState(true);
 const [error,setError]=useState('');
 const pending=useRef(false);
 const [loadedDay,setLoadedDay]=useState('');
 const userId=getAuthSession()?.user?.id||'';
 const load=useCallback(async(force=false)=>{
  if(pending.current)return;
  const today=utcDay(),key=userId+':'+today,cached=dailyResults.get(key);
  if(!force&&cached&&cached.expiresAt>Date.now()&&cached.result.enabled){
   setResult({...cached.result,jobs:cached.result.jobs.filter(isCurrent)});setLoadedDay(today);setError('');setBusy(false);return;
  }
  pending.current=true;
  setBusy(true);
  setError('');
  try{
   const response=await fetch('/api/careers/available',{
    method:'POST',cache:'no-store',
    headers:{Authorization:'Bearer '+(getAccessToken()||''),'Content-Type':'application/json'},
    body:'{}',signal:deadlineSignal(REQUEST_DEADLINES.browserMutation),
   });
   if(response.status===401)throw new Error('Sign in again to browse jobs.');
   if(!response.ok){
    const failure=await response.json().catch(()=>null);
    if(failure?.code==='CAREERS_DEPLOYMENT_DISABLED')throw new Error('Available Jobs is disabled in this deployment.');
    throw new Error('Available Jobs could not be loaded. Please retry.');
   }
   const next=await response.json() as BrowseResult;
   if(typeof next.enabled!=='boolean'||(next.enabled&&!Array.isArray(next.jobs)))throw new Error('Available Jobs could not be loaded. Please retry.');
   setResult(next);
   if(next.enabled&&next.jobs.length)dailyResults.set(key,{result:next,expiresAt:utcDayEnd()});
   else dailyResults.delete(key);
   setLoadedDay(today);
  }catch(cause){setError(cause instanceof Error&&cause.name==='Error'?cause.message:'Available Jobs could not be loaded. Please retry.');}
  finally{pending.current=false;setBusy(false);}
 },[userId]);
 const today=utcDay();
 useEffect(()=>{if(active)void load();},[active,load,today]);
 const visibleJobs=loadedDay===today&&result?.enabled?result.jobs.filter(isCurrent):[];

 if(result?.enabled===false)return null;
 return <section className="card careers-panel" aria-labelledby="available-jobs-heading">
  <div className="careers-heading"><h2 id="available-jobs-heading">Available Jobs</h2><span className="careers-status-badge">Free to Apply</span></div>
  <p>Browse a daily selection of local and international remote vacancies. Check each listing for its location and eligibility before applying.</p>
  {!result&&busy&&<DiamondLoader mode="content" size="medium" message="Loading Available Jobs" accessibleLabel="Loading Available Jobs"/>}
  {error&&<div role="alert" className="error">{error} <button type="button" className="btn" disabled={busy} onClick={()=>void load()}>Retry</button></div>}
  {result?.enabled&&<>
   <p>{result.tier} membership · {visibleJobs.length} of {result.allowance} daily vacancies · {result.remaining} remaining</p>
   {!busy&&!error&&!visibleJobs.length&&<p>No new vacancies are available right now. Please check back later. <button type="button" className="btn" onClick={()=>void load(true)}>Check again</button></p>}
   {visibleJobs.length>0&&<div className="careers-job-list">{visibleJobs.map(renderJob)}</div>}
   {result.remaining===0&&result.tier==='Free'&&result.paidAllowance>result.allowance&&<aside className="careers-coverage-message"><h3>Unlock More Job Opportunities</h3>
    <p>An active paid membership includes up to {result.paidAllowance} available jobs each day, free to browse.</p>
    <Link href="/premium" className="btn">Explore Membership</Link></aside>}
   {visibleJobs.length>0&&visibleJobs.length<result.allowance&&!busy&&<p className="help">Showing all currently available vacancies within today’s selection. Check back later for new opportunities.</p>}
  </>}
 </section>;
}
