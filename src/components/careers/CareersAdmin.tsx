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
 configuration:Record<'jooble'|'himalayas',{configured:boolean}>;
 reviews:{user_id:string;rating:number;body:string;consent:boolean;moderation:string}[]|null;
 deployment:{operationsEnabled:boolean;stagingAccessConfigured:boolean;databaseProject:string;context:string};requestId:string};
const statusLabel=(state:string)=>state==='live'?'Live':state==='maintenance'?'Maintenance':'Coming Soon';
async function request(payload?:object):Promise<Admin>{
 const result=await fetch('/api/admin/careers',{cache:'no-store',method:payload?'POST':'GET',headers:{
  Authorization:'Bearer '+(getAccessToken()||''),...(payload?{'Content-Type':'application/json'}:{})},
  body:payload?JSON.stringify(payload):undefined,signal:deadlineSignal(payload?REQUEST_DEADLINES.browserMutation:REQUEST_DEADLINES.browserRead)});
 const body=await result.json().catch(()=>({})) as Record<string,unknown>;
 if(!result.ok){
  const code=typeof body.code==='string'?body.code:'UNKNOWN_ERROR';
  const requestId=typeof body.requestId==='string'?body.requestId:result.headers.get('X-Correlation-ID');
  const status=`HTTP ${result.status} · ${code}${requestId?' · request '+requestId:''}`;
  const action=body.operation==='save'?'save':'load';
  const messages:Record<string,string>={
   SUPER_ADMIN_REQUIRED:'A super-admin account is required.',MFA_REQUIRED:'Complete multi-factor authentication, then retry.',
   INVALID_ORIGIN:'This deployment rejected the request origin. Check the hosting URL allowlist.',
   INVALID_REQUEST:`The settings were rejected. Correct fields: ${Array.isArray(body.fields)&&body.fields.length?body.fields.join(', '):'review the values and audit reason'}.`,
   CAREERS_SETTINGS_CHANGED:'Another administrator changed these settings. Refresh before editing.',
   CAREERS_ADMIN_FORBIDDEN:'Supabase did not recognize this actor as a super-admin. Check the admin role record.',
   CAREERS_REASON_REQUIRED:'Enter an audit reason with at least eight characters.',
   CAREERS_ADMIN_RPC_UNAVAILABLE:'Supabase could not resolve the Careers admin RPC signature. Check the existing function signature and PostgREST schema cache.',
   CAREERS_ADMIN_RPC_PERMISSION_DENIED:'The Careers admin RPC denied execution for the server service role. Check its existing grant.',
   CAREERS_ADMIN_READ_FAILED:'Careers settings could not be loaded. Check server logs using the request ID.',
   CAREERS_ADMIN_SAVE_FAILED:'Careers settings could not be saved. Check server logs using the request ID.',
   CAREERS_REVIEW_NOT_FOUND:'That feedback record no longer exists. Refresh the page.',
  };
  throw new Error(`${messages[code]||`Careers settings ${action} failed.`} (${status})`);
 }
 if(!body.settings||!body.stats||!body.configuration||!body.deployment)throw new Error('Careers returned an incomplete configuration. Refresh and check server logs.');
 return body as unknown as Admin;
}
export function CareersAdmin(){
 const [data,setData]=useState<Admin|null>(null),[settings,setSettings]=useState<Settings|null>(null);
 const [reason,setReason]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[fresh,setFresh]=useState(false),[phase,setPhase]=useState<'loading'|'saving'|null>(null),[notice,setNotice]=useState('');
 const load=async(payload?:object)=>{
  setBusy(true);setPhase(payload?'saving':'loading');setFresh(false);setError('');setNotice('');
  try{const next=await request(payload);setData(next);setSettings(next.settings);setFresh(true);if(payload){setReason('');setNotice(`Changes saved. Careers is now ${statusLabel(next.settings.state)} in the database.`);}}
  catch(cause){setError(cause instanceof Error?cause.message:'Careers administration is unavailable.');}
  finally{setBusy(false);setPhase(null);}
 };
 useEffect(()=>{void load();},[]);
 return <div className="careers-stack">
  {error&&<p role="alert" className="error">{error}</p>}
  {notice&&<p role="status" className="notice">{notice}</p>}
  {phase==='loading'&&<p role="status">Loading authoritative Careers settings…</p>}
  {phase==='saving'&&<p role="status">Saving Careers settings…</p>}
  <button className="btn" disabled={busy} onClick={()=>void load()}>{busy?'Working…':'Refresh authoritative settings'}</button>
  {data&&settings&&<>
   <section className="card careers-panel"><h2>Careers overview</h2>
    <p>Availability: <strong>{statusLabel(data.settings.state)}</strong></p>
    <p className="help">Connected Supabase project: <code>{data.deployment.databaseProject}</code> · Deployment context: {data.deployment.context}</p>
    <div className="careers-grid">{Object.entries(data.stats).filter(([key,value])=>key!=='state'&&(typeof value==='number'||typeof value==='string')).map(([k,v])=><div key={k}><strong>{String(v)}</strong> {k.replace(/[A-Z]/g,x=>' '+x.toLowerCase())}</div>)}</div>
    {data.operations?.map(op=><p key={op.kind+op.state}>{op.kind} · {op.state} · {op.count} operations · {op.burned||0} Diamonds burned</p>)}
   </section>
   {data.settings.state==='live'&&!data.deployment.operationsEnabled&&<p className="notice" role="status">Database availability is Live, but user operations are disabled for this deployment. Set <code>CAREERS_OPERATIONS_ENABLED=true</code> in the Netlify environment for this deployment and rebuild. Staging access requires <code>CAREERS_STAGING_ACCESS=true</code>, a branch deploy or deploy preview, and the user ID in <code>CAREERS_STAGING_TESTERS</code>.</p>}
   <section className="card careers-panel"><h2>Availability and settings</h2>
    <label className="field"><span>Availability</span><select className="input" value={settings.state} disabled={!fresh||busy} onChange={event=>setSettings({...settings,state:event.target.value})}>
     <option value="coming_soon">Coming Soon</option><option value="live">Live</option><option value="maintenance">Maintenance</option></select></label>
    <div className="careers-grid">{(Object.keys(fields) as (keyof typeof fields)[]).map(key=><Field key={key} type="number" label={fields[key]} value={String(settings[key])} disabled={!fresh||busy} change={value=>setSettings({...settings,[key]:Number(value)})}/>)}
    {['Free','Starter','Basic','Pro','Business','Elite'].map((tier,i)=><Field key={tier} type="number" label={tier+' scan limit'} value={String(settings.limits[i])} disabled={!fresh||busy} change={value=>setSettings({...settings,limits:settings.limits.map((n,k)=>k===i?Number(value):n)})}/>)}</div>
    {(['jooble','himalayas'] as const).map(p=><label key={p}><input type="checkbox" disabled={!fresh||busy} checked={settings[`${p}_enabled`]} onChange={e=>setSettings({...settings,[p+'_enabled']:e.target.checked})}/> Enable {p} · {data.configuration[p].configured?'Key configured':'Key missing'}</label>)}
    <Field label="Audit reason" value={reason} disabled={!fresh||busy} change={setReason} max={250}/>
    <button className="btn btn-primary" type="button" disabled={!fresh||busy||reason.trim().length<8} onClick={()=>void load({settings,reason})}>Save settings</button>
    {!fresh&&<p className="help">Saving is disabled until current database settings have loaded successfully. Refresh to retry.</p>}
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
