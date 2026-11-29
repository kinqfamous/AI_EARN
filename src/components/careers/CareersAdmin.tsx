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
type Settings=Record<keyof typeof fields,number>&{state:string;revision:number;limits:number[];jooble_enabled:boolean;himalayas_enabled:boolean;available_jobs_enabled?:boolean;available_free_limit?:number;available_paid_limit?:number};
type InventoryHealth={provider:string;valid:number;remote:number;local:number;expired:number;lastAttempt:string|null;lastSuccess:string|null;status:string;error:string|null};
type Admin={inventory?:InventoryHealth[];inventoryRefresh?:{retrieved:number;normalized:number;new:number;duplicates:number;expired:number;rejected:number;rejectionReasons:Record<string,number>};settings:Settings;stats:Record<string,unknown>;operations:{kind:string;state:string;count:number;burned:number|null}[]|null;
 providers:{provider:string;day:string;requests:number;errors:number;elapsed_ms:number;cache_hits:number}[]|null;
 configuration:Record<'jooble'|'himalayas',{configured:boolean;keyRequired:boolean;apiKeyConfigured:boolean}>;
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
   CAREERS_REFRESH_BUSY:'An inventory refresh is in progress or just completed. Wait briefly before trying again.',
   CAREERS_PROVIDER_DISABLED:'Enable and save this provider first.',
   CAREERS_PROVIDER_KEY_MISSING:'The selected provider API key is missing.',
   CAREERS_PROVIDER_ERROR:'The provider request failed. No automatic retry was started.',
   CAREERS_PROVIDER_QUOTA:'The selected provider request quota was reached.',
   CAREERS_PROVIDER_AUTH:'The provider rejected its server credentials. Check the provider key in the Netlify environment.',
   CAREERS_PROVIDER_RATE_LIMIT:'The provider rate limit was reached. Wait for its documented reset window before retrying.',
   CAREERS_PROVIDER_UNAVAILABLE:'The provider is temporarily unavailable. No automatic retry was started.',
   CAREERS_PROVIDER_HTTP_ERROR:'The provider rejected the request. Review the provider request settings and server logs.',
   CAREERS_PROVIDER_RESPONSE_INVALID:'The provider response could not be parsed. The inventory was not updated.',
   CAREERS_PROVIDER_TIMEOUT:'The provider did not respond before the configured deadline.',
   CAREERS_PROVIDER_DATABASE:'The database could not authorize the provider request. Check the Careers provider RPC and database logs.',
   CAREERS_PROVIDER_NETWORK:'The provider could not be reached. Check the server network and logs.',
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
 const [refreshProvider,setRefreshProvider]=useState<'jooble'|'himalayas'>('himalayas');
 const [country,setCountry]=useState(''),[term,setTerm]=useState('');
 const load=async(payload?:object)=>{
  setBusy(true);setPhase(payload?'saving':'loading');setFresh(false);setError('');setNotice('');
  try{const next=await request(payload);setData(previous=>({...next,inventory:next.inventory??previous?.inventory}));setSettings(next.settings);setFresh(true);if(payload){setReason('');setNotice(next.inventoryRefresh?`Inventory refresh finished: ${next.inventoryRefresh.retrieved} retrieved, ${next.inventoryRefresh.normalized} normalized, ${next.inventoryRefresh.new} new stored, ${next.inventoryRefresh.duplicates} duplicates, ${next.inventoryRefresh.expired} expired, ${next.inventoryRefresh.rejected} rejected${Object.keys(next.inventoryRefresh.rejectionReasons||{}).length?` · ${Object.entries(next.inventoryRefresh.rejectionReasons).map(([reason,count])=>`${reason.replaceAll('_',' ')}: ${count}`).join(', ')}`:''}.`:`Changes saved. Careers is now ${statusLabel(next.settings.state)} in the database.`);}}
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
    {(['jooble','himalayas'] as const).map(p=><label key={p}><input type="checkbox" disabled={!fresh||busy} checked={settings[`${p}_enabled`]} onChange={e=>setSettings({...settings,[p+'_enabled']:e.target.checked})}/> Enable {p} · {data.configuration[p].keyRequired?(data.configuration[p].apiKeyConfigured?'Key configured':'Required key missing'):(data.configuration[p].apiKeyConfigured?'Optional key configured':'Public endpoint; key optional')}</label>)}
    <Field label="Audit reason" value={reason} disabled={!fresh||busy} change={setReason} max={250}/>
    <button className="btn btn-primary" type="button" disabled={!fresh||busy||reason.trim().length<8} onClick={()=>void load({settings,reason})}>Save settings</button>
    {!fresh&&<p className="help">Saving is disabled until current database settings have loaded successfully. Refresh to retry.</p>}
   </section>
   <section className="card careers-panel"><h2>Available Jobs</h2>
    {typeof settings.available_jobs_enabled==='boolean'&&typeof settings.available_free_limit==='number'&&typeof settings.available_paid_limit==='number'?<>
     <label><input type="checkbox" disabled={!fresh||busy} checked={settings.available_jobs_enabled}
      onChange={event=>setSettings({...settings,available_jobs_enabled:event.target.checked})}/> Enable Available Jobs</label>
     <div className="careers-grid">
      <Field label="Free daily browsing allowance" type="number" value={String(settings.available_free_limit)} disabled={!fresh||busy}
       change={value=>setSettings({...settings,available_free_limit:Number(value)})}/>
      <Field label="Paid daily browsing allowance" type="number" value={String(settings.available_paid_limit)} disabled={!fresh||busy}
       change={value=>setSettings({...settings,available_paid_limit:Number(value)})}/>
     </div>
     <p>Allowances reset at 00:00 UTC. Eligible inventory: {String(data.stats.availableInventory??'Unavailable')} vacancies.</p>
     <button type="button" className="btn btn-primary" disabled={!fresh||busy||reason.trim().length<8}
      onClick={()=>void load({settings,reason})}>Save Available Jobs settings</button>
     <h3>Provider inventory</h3>
     {data.inventory?.map(provider=><section key={provider.provider} className="careers-coverage-message">
      <strong>{provider.provider==='jooble'?'Jooble Nigeria':'Himalayas'}</strong>
      <p>{provider.valid} valid · {provider.local} local · {provider.remote} remote · {provider.expired} expired</p>
      <p>Status {provider.status} · Last attempt {provider.lastAttempt?new Date(provider.lastAttempt).toLocaleString():'None'} · Last success {provider.lastSuccess?new Date(provider.lastSuccess).toLocaleString():'None'}</p>
      {provider.error&&<p className="help">{provider.error.replace(/^CAREERS_/,'').replaceAll('_',' ').toLowerCase()}</p>}
     </section>)}
     <h3>Refresh inventory</h3>
     <label className="field">Provider<select className="input" disabled={busy} value={refreshProvider}
      onChange={event=>setRefreshProvider(event.target.value==='jooble'?'jooble':'himalayas')}>
      <option value="himalayas">Himalayas · International Remote Jobs</option><option value="jooble">Jooble Nigeria · Nigeria</option>
     </select></label>
     <div className="careers-grid">
      <Field label="Employment country code" max={2} value={refreshProvider==='jooble'?'NG':country} disabled={busy||refreshProvider==='jooble'} change={value=>setCountry(value.toUpperCase())}/>
      <Field label="Profession or search term" max={100} value={term} disabled={busy} change={setTerm}/>
     </div>
     {!data.settings[`${refreshProvider}_enabled`]&&<p className="help">Enable this provider and save settings before refreshing.</p>}
     {data.configuration[refreshProvider].keyRequired&&!data.configuration[refreshProvider].apiKeyConfigured&&<p className="help">This provider requires its API key in the server environment.</p>}
     <button type="button" className="btn" disabled={!fresh||busy||!data.settings[`${refreshProvider}_enabled`]||
      !data.configuration[refreshProvider].configured||(data.configuration[refreshProvider].keyRequired&&!data.configuration[refreshProvider].apiKeyConfigured)||reason.trim().length<8||!term.trim()||(refreshProvider!=='jooble'&&!/^[A-Z]{2}$/.test(country))}
      onClick={()=>void load({refresh:{provider:refreshProvider,country:refreshProvider==='jooble'?'NG':country,term},reason})}>Refresh Available Jobs</button>
    </>:<p>Available Jobs settings have not loaded from Supabase.</p>}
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
