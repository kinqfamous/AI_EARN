'use client';

import {useEffect,useState} from 'react';
import {getAccessToken} from '@/lib/supabase/auth';
import {deadlineSignal,REQUEST_DEADLINES} from '@/lib/security/request-deadline';
import {Field} from './ProfileForm';

const fields={
 registration_fee:'Registration fee',cv_fee:'CV generation fee',scan_fee:'Job scan fee',
 daily_provider_budget:'Provider request budget per UTC day',request_timeout_ms:'Provider deadline (ms)',
 pdf_bytes:'PDF file size limit (bytes)',pdf_pages:'PDF page limit',
};
type Settings=Record<keyof typeof fields,number>&{state:string;revision:number;limits:number[];jooble_enabled:boolean;himalayas_enabled:boolean};
type Admin={settings:Settings;stats:Record<string,unknown>;operations:{kind:string;state:string;count:number;burned:number|null}[]|null;
 providers:{provider:string;day:string;requests:number;errors:number;elapsed_ms:number;cache_hits:number}[]|null;
 configuration:Record<'jooble'|'himalayas',{configured:boolean;approved:boolean}>;
 reviews:{user_id:string;rating:number;body:string;consent:boolean;moderation:string}[]|null};
async function request(payload?:object):Promise<Admin>{
 const result=await fetch('/api/admin/careers',{cache:'no-store',method:payload?'POST':'GET',headers:{
  Authorization:'Bearer '+(getAccessToken()||''),...(payload?{'Content-Type':'application/json'}:{})},
  body:payload?JSON.stringify(payload):undefined,signal:deadlineSignal(REQUEST_DEADLINES.browserRead)});
 const body=await result.json().catch(()=>({}));
 if(!result.ok)throw new Error(body.code==='MFA_SUPER_ADMIN_REQUIRED'?'A super administrator with MFA is required.':
  body.code==='PAID_PROVIDER_APPROVAL_REQUIRED'?'Approve the paid provider integration in deployment configuration first.':
  body.code==='CAREERS_SETTINGS_CHANGED'?'Settings changed. Refresh before editing.':'The Careers admin request failed.');
 return body;
}
export function CareersAdmin(){
 const [data,setData]=useState<Admin|null>(null),[settings,setSettings]=useState<Settings|null>(null);
 const [reason,setReason]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const load=async(payload?:object)=>{
  setBusy(true);setError('');setNotice('');
  try{const next=await request(payload);setData(next);setSettings(next.settings);if(payload){setReason('');setNotice('Changes saved.');}}
  catch(cause){setError(cause instanceof Error?cause.message:'Careers administration is unavailable.');}
  finally{setBusy(false);}
 };
 useEffect(()=>{void load();},[]);
 return <div className="careers-stack">
  {error&&<p role="alert" className="error">{error}</p>}
  {notice&&<p role="status" className="notice">{notice}</p>}
  {!data&&busy&&<p role="status">Loading Careers administration…</p>}
  <button className="btn" disabled={busy} onClick={()=>void load()}>Refresh</button>
  {data&&settings&&<>
   <section className="card careers-panel"><h2>Careers overview</h2>
    <div className="careers-grid">{Object.entries(data.stats).filter(([,value])=>typeof value==='number'||typeof value==='string').map(([k,v])=><div key={k}><strong>{String(v)}</strong> {k.replace(/[A-Z]/g,x=>' '+x.toLowerCase())}</div>)}</div>
    {data.operations?.map(op=><p key={op.kind+op.state}>{op.kind} · {op.state} · {op.count} operations · {op.burned||0} Diamonds burned</p>)}
   </section>
   <section className="card careers-panel"><h2>Availability and settings</h2>
    <Field label="Availability" value={settings.state} options={['coming_soon','live','maintenance']} change={state=>state&&setSettings({...settings,state})}/>
    <div className="careers-grid">{(Object.keys(fields) as (keyof typeof fields)[]).map(key=><Field key={key} type="number" label={fields[key]} value={String(settings[key])} change={value=>setSettings({...settings,[key]:Number(value)})}/>)}
    {['Free','Starter','Basic','Pro','Business','Elite'].map((tier,i)=><Field key={tier} type="number" label={tier+' scan limit'} value={String(settings.limits[i])} change={value=>setSettings({...settings,limits:settings.limits.map((n,k)=>k===i?Number(value):n)})}/>)}</div>
    {(['jooble','himalayas'] as const).map(p=><label key={p}><input type="checkbox" checked={settings[`${p}_enabled`]} disabled={!data.configuration[p].approved} onChange={e=>setSettings({...settings,[p+'_enabled']:e.target.checked})}/> Enable {p} · {data.configuration[p].configured?'Key configured':'Key missing'} · {data.configuration[p].approved?'Paid use approved':'Paid use approval pending'}</label>)}
    <Field label="Audit reason" value={reason} change={setReason} max={250}/>
    <button className="btn btn-primary" type="button" disabled={busy||reason.trim().length<8} onClick={()=>void load({settings,reason})}>Save settings</button>
   </section>
   <section className="card careers-panel"><h2>Provider activity</h2>
    {data.providers?.length?data.providers.map(row=><p key={row.provider+row.day}>{row.day} · {row.provider} · {row.requests} requests · {row.errors} errors · {row.cache_hits} cache hits · {row.requests?Math.round(row.elapsed_ms/row.requests):0} ms average</p>):<p>No provider requests recorded.</p>}
   </section>
   <section className="card careers-panel"><h2>Feedback moderation</h2>
    {data.reviews?.map(row=><article key={row.user_id} className="careers-stack"><strong>{row.rating} stars · {row.moderation} · {row.consent?'Consented':'Private'}</strong><p>{row.body||'Rating only'}</p>
     <div className="careers-actions">{(['approved','pending','invalid'] as const).map(m=><button key={m} className="btn" type="button" disabled={busy||reason.trim().length<8||(m==='approved'&&!row.consent)} onClick={()=>void load({review:row.user_id,moderation:m,reason})}>{m}</button>)}</div></article>)||<p>No feedback submitted.</p>}
   </section>
  </>}
 </div>;
}
