'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AccessibleDialog } from '@/components/AccessibleDialog';
import { promptRequest } from '@/lib/prompts/client';
import type { GeminiDiagnostic } from '@/lib/prompts/gemini-error';

type Settings = { generate:boolean;auto_publish:boolean;trending_announcements:boolean;free_limit:number };
type Prompt = { id?:string;title:string;description:string;body:string;category:string;keywords:string;topic:string;
  state:'published'|'pending'|'archived'|'rejected';featured:boolean;indexable:boolean };
type Stats = { published:number;generated:number;publishedToday:number;launches:number;freeUsers:number;paidUsers:number;failedBatches:number;
  mostUsed:{title:string;uses:number}[];trending:{title:string;users:number;uses:number}[] };
type AdminData = {
  settings:Settings; categories:{slug:string;name:string}[]; items:Prompt[]; stats:Stats;
  runs:{day:string;state:string;attempts:number;started_at:string;
    validation?:{error?:string;providerDiagnostic?:GeminiDiagnostic;attempts?:number;candidates?:number;accepted?:number;invalid?:number;excluded?:number;duplicates?:number;inputTokens?:number;outputTokens?:number}}[];
  generationEnabled:boolean; schedule:{cron:string;timezone:string;automaticRunsSupported:boolean;deploymentContext:string};
};
const blank: Prompt = { title:'',description:'',body:'',category:'business',keywords:'',topic:'',state:'pending',featured:false,indexable:false };

export function PromptLibraryPanel() {
  const [data,setData]=useState<AdminData>();
  const [filter,setFilter]=useState({q:'',state:'',offset:0});
  const [edit,setEdit]=useState<Prompt>();
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const inFlight=useRef(false);
  const load=useCallback(async()=>{
    const params=new URLSearchParams({q:filter.q,state:filter.state,offset:String(filter.offset)});
    setData(await promptRequest<AdminData>('/api/admin/prompts?'+params));
  },[filter]);
  useEffect(()=>{void load().catch(cause=>setError(cause.message));},[load]);

  async function mutate(action:string, payload:object) {
    if (inFlight.current) return;
    inFlight.current=true;
    setBusy(true);setError('');setNotice('');
    try {
      const result=await promptRequest<{state?:string;skipped?:string;day?:string;published?:number}>('/api/admin/prompts',{action,data:payload});
      setNotice(result.skipped ? `Generation skipped: ${result.skipped}.` : action==='generate'
        ? result.state==='completed' ? `Generation completed for ${result.day} UTC. ${result.published??0} prompts published; check Auto Publish and batch history.`
          : result.state==='failed' ? `Generation failed for ${result.day} UTC. Review the batch error below.` : 'Generation request finished.'
        : result.state==='failed'?'Generation failed. Review the batch details.':'Changes saved.');
      setEdit(undefined);
      await load();
    } catch (cause) { setError(cause instanceof Error?cause.message:'Unable to save changes.'); }
    finally { inFlight.current=false;setBusy(false); }
  }

  function editSubmit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void mutate('write',{
      ...Object.fromEntries(fields),id:edit?.id,featured:fields.has('featured'),indexable:fields.has('indexable'),
      keywords:fields.get('keywords')??'',
    });
  }
  const currentUtcDay=new Date().toISOString().slice(0,10);
  const todayBatch=data?.runs.find(run=>run.day===currentUtcDay);
  const batchIsStillRunning=todayBatch?.state==='running'&&Date.parse(todayBatch.started_at)+120000>Date.now();
  const batchIsLocked=todayBatch?.state==='completed'||(todayBatch?.attempts!==undefined&&todayBatch.attempts>=3)||batchIsStillRunning;
  if (!data) return <section className="card"><p role={error?'alert':'status'}>{error||'Loading Prompt Library management…'}</p>
    {error&&<button className="btn" onClick={()=>void load().catch(cause=>setError(cause.message))}>Retry</button>}</section>;
  return <div className="form">
    {error&&<p className="notice" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}
    <section className="card form">
      <h3 className="section-title">Library settings</h3>
      <div className="management-user-head"><div><strong>Generation status</strong>
        <span>{data.generationEnabled?'Enabled for this deployment':'Disabled by deployment configuration'} · {data.schedule.deploymentContext}</span>
        <span>{data.schedule.automaticRunsSupported?'Daily schedule runs automatically on published production deploys.':'This deployment does not run scheduled functions automatically.'}</span>
        <span>Schedule: 00:00 UTC (01:00 WAT)</span>
        <span>Last successful generation: {data.runs.find(run=>run.state==='completed')?.day??'None recorded'}</span>
        <span>Next scheduled generation: {new Date(Date.now()+((86400000-Date.now()%86400000))).toISOString().slice(0,10)} 00:00 UTC</span>
        <span>Today’s batch: {todayBatch?.state??'not started'}</span>
        {todayBatch?.state==='failed'&&<span role="alert">Generation detail: {todayBatch.validation?.error??'No diagnostic was recorded.'}
          {todayBatch.validation?.providerDiagnostic?.message&&` · ${todayBatch.validation.providerDiagnostic.message}`}
          {todayBatch.validation?.candidates!==undefined&&` · ${todayBatch.validation.candidates} candidates, ${todayBatch.validation.invalid??0} invalid, ${todayBatch.validation.excluded??0} excluded, ${todayBatch.validation.duplicates??0} duplicates`}
        </span>}
        {todayBatch?.attempts!==undefined&&todayBatch.attempts>=3&&todayBatch.state!=='completed'&&
          <span>Today’s batch used all 3 attempts. A new batch can start after 00:00 UTC.</span>}
        {batchIsStillRunning&&<span>A generation attempt is still running. Wait for it to finish before retrying.</span>}
      </div><button className="btn btn-primary" disabled={busy||!data.generationEnabled||Boolean(batchIsLocked)}
        onClick={()=>void mutate('generate',{})}>{todayBatch?.state==='completed'?'Today’s batch complete':todayBatch?.attempts!==undefined&&todayBatch.attempts>=3?'Retry limit reached':batchIsStillRunning?'Generation running':'Generate Now'}</button></div>
      <form key={JSON.stringify(data.settings)} className="form" onSubmit={event=>{
        event.preventDefault(); const fields=new FormData(event.currentTarget);
        void mutate('settings',{
          generate:fields.has('generate'),auto_publish:fields.has('auto_publish'),
          trending_announcements:fields.has('trending_announcements'),free_limit:Number(fields.get('free_limit')),
        });
      }}>
        <label><input type="checkbox" name="generate" defaultChecked={data.settings.generate}/> Automatic daily generation</label>
        <label><input type="checkbox" name="auto_publish" defaultChecked={data.settings.auto_publish}/> Auto Publish</label>
        <label><input type="checkbox" name="trending_announcements" defaultChecked={data.settings.trending_announcements}/> Trending announcements</label>
        <label>Free unlocks per UTC day<input className="input" name="free_limit" type="number" min="1" max="20" defaultValue={data.settings.free_limit} required/></label>
        <button className="btn btn-primary" disabled={busy}>Save Settings</button>
      </form>
    </section>
    <section className="card form">
      <h3 className="section-title">Prompts</h3>
      <form className="admin-search" onSubmit={event=>{
        event.preventDefault(); const fields=new FormData(event.currentTarget);
        setFilter({q:String(fields.get('q')??''),state:String(fields.get('state')??''),offset:0});
      }}>
        <input aria-label="Search prompts" name="q" defaultValue={filter.q} className="input" maxLength={120}/>
        <select name="state" aria-label="Publication status" className="input" defaultValue={filter.state}>
          <option value="">All statuses</option><option value="published">Published</option><option value="pending">Pending</option>
          <option value="rejected">Rejected</option><option value="archived">Archived</option>
        </select>
        <button className="btn">Filter</button>
      </form>
      <button className="btn btn-primary" onClick={()=>setEdit({...blank,category:data.categories[0]?.slug??'business'})}>Create Prompt</button>
      {!data.items.length&&<p>No matching prompts.</p>}
      {data.items.map(item=><div className="management-user-head" key={item.id}>
        <div><strong>{item.title}</strong><span>{item.category} · {item.state}{item.featured?' · featured':''}</span></div>
        <button className="btn" disabled={busy} onClick={()=>setEdit(item)}>Review or Edit</button>
      </div>)}
      <div className="admin-actions">
        {filter.offset>0&&<button className="btn" onClick={()=>setFilter({...filter,offset:Math.max(0,filter.offset-25)})}>Previous</button>}
        {data.items.length===25&&filter.offset<10000&&<button className="btn" onClick={()=>setFilter({...filter,offset:filter.offset+25})}>Next</button>}
      </div>
    </section>
    <section className="card form">
      <h3 className="section-title">Generation history</h3>
      {!data.runs.length&&<p>No daily batches have run.</p>}
      {data.runs.map(run=><div key={run.day}>
        <strong>{run.day} UTC · {run.state}</strong>
        <p className="help">{run.attempts} attempt(s) · {run.validation?.candidates??0} candidates · {run.validation?.accepted??0} valid · {run.validation?.invalid??0} invalid · {run.validation?.excluded??0} rejected · {run.validation?.duplicates??0} duplicates</p>
        {run.validation?.error&&<p>{run.validation.error}</p>}
        {run.validation?.providerDiagnostic&&<div className="help">
          <p>{[run.validation.providerDiagnostic.kind+' provider failure',
            run.validation.providerDiagnostic.status,run.validation.providerDiagnostic.message].filter(Boolean).join(' · ')}</p>
          {run.validation.providerDiagnostic.reasons?.map((reason,i)=><p key={i}>{reason}</p>)}
          {run.validation.providerDiagnostic.fieldViolations?.map((violation,i)=><p key={i}>
            {[violation.field,violation.reason,violation.description].filter(Boolean).join(' · ')}
          </p>)}
        </div>}
        {run.validation?.attempts!==undefined&&<p className="help">{run.validation.attempts} Gemini request(s) in the latest run.</p>}
        {run.validation?.inputTokens!==undefined&&<p className="help">Gemini reported {run.validation.inputTokens} input tokens and {run.validation.outputTokens??0} output tokens.</p>}
        {(run.state==='failed'||(run.state==='running'&&Date.parse(run.started_at)+120000<Date.now()))&&run.attempts<3&&
          <button className="btn" disabled={busy} onClick={()=>void mutate('retry',{day:run.day})}>Retry Batch</button>}
      </div>)}
    </section>
    <section className="card form">
      <h3 className="section-title">Library activity</h3>
      <dl>
        <dt>Published</dt><dd>{data.stats.published} total · {data.stats.publishedToday} today</dd>
        <dt>Generated</dt><dd>{data.stats.generated}</dd>
        <dt>Completed chat launches</dt><dd>{data.stats.launches}</dd>
        <dt>Free users with unlocks</dt><dd>{data.stats.freeUsers}</dd>
        <dt>Paid users with prompt access</dt><dd>{data.stats.paidUsers}</dd>
        <dt>Failed batches</dt><dd>{data.stats.failedBatches}</dd>
      </dl>
      <p><strong>Most used</strong></p>{data.stats.mostUsed.map(item=><p key={item.title}>{item.title} · {item.uses}</p>)}
      <p><strong>Trending</strong></p>{data.stats.trending.map(item=><p key={item.title}>{item.title} · {item.users} unique users</p>)}
    </section>
    {edit&&<AccessibleDialog titleId="prompt-admin-title" onClose={()=>setEdit(undefined)} busy={busy}>
      <h3 id="prompt-admin-title">{edit.id?'Edit Prompt':'Create Prompt'}</h3>
      <form onSubmit={editSubmit} className="form" style={{maxHeight:'68dvh',overflowY:'auto'}}>
        <label>Title<input className="input" name="title" minLength={5} maxLength={100} defaultValue={edit.title} required/></label>
        <label>Description<textarea className="input" name="description" minLength={20} maxLength={300} defaultValue={edit.description} required/></label>
        <label>Full prompt<textarea className="input" name="body" rows={5} minLength={40} maxLength={2800} defaultValue={edit.body} required/></label>
        <label>Category<select className="input" name="category" defaultValue={edit.category}>{data.categories.map(category=>
          <option key={category.slug} value={category.slug}>{category.name}</option>)}</select></label>
        <label>Topic<input className="input" name="topic" minLength={5} maxLength={120} defaultValue={edit.topic} required/></label>
        <label>Keywords<input className="input" name="keywords" maxLength={250} defaultValue={edit.keywords}/></label>
        <label>Publication<select className="input" name="state" defaultValue={edit.state}>
          <option value="pending">Pending / unpublished</option><option value="published">Published</option>
          <option value="archived">Archived</option><option value="rejected">Rejected</option></select></label>
        <label><input name="featured" type="checkbox" defaultChecked={edit.featured}/> Featured</label>
        <label><input name="indexable" type="checkbox" defaultChecked={edit.indexable}/> Index this distinct public preview</label>
        {error&&<p className="notice" role="alert">{error}</p>}
        <div className="admin-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>Save Prompt</button>
          <button type="button" className="btn" disabled={busy} onClick={()=>setEdit(undefined)}>Cancel</button>
          {edit.id&&['pending','rejected'].includes(edit.state)&&<button type="button" className="btn" disabled={busy}
            onClick={()=>{if(window.confirm('Delete this unpublished draft?')) void mutate('delete',{id:edit.id});}}>Delete Draft</button>}
        </div>
      </form>
    </AccessibleDialog>}
  </div>;
}
