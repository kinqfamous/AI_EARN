'use client';

import Link from 'next/link';
import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,Bookmark,BriefcaseBusiness,FileText,UserRound} from 'lucide-react';
import {getAccessToken,getAuthSession} from '@/lib/supabase/auth';
import {deadlineSignal,REQUEST_DEADLINES} from '@/lib/security/request-deadline';
import {emptyProfile,languages,templates,type CV,type CareerProfile,type Preferences} from '@/lib/careers/schema';
import {safeJobUrl,type Job,type Provider} from '@/lib/careers/matching';
import type {CareerRead as DatabaseRead} from '@/lib/careers/server';
import {Field,PreferenceFields,ProfileForm} from './ProfileForm';

type CareerRead=DatabaseRead&{available:boolean};
const sections=['discover','cv','jobs','profile'] as const;
type Section=typeof sections[number];
const tabs=[['Discover',BriefcaseBusiness],['My CV',FileText],['My Jobs',Bookmark],['Profile',UserRound]] as const;
const states=['discovered','saved','applied','interviewing','hired','rejected'] as const;
type Item={fingerprint:string;job:Job;score:number;explanations:string[];status:typeof states[number];notes:string};
type CVItem={id:string;cv:CV};
type Operation={id:string;state:string;count?:number;partial?:boolean};
const messages:Record<string,string>={
 CAREERS_UNAVAILABLE:'Careers is currently unavailable.',CAREERS_FEE_CHANGED:'The fee changed. Review the updated price and confirm again.',
 CAREERS_INSUFFICIENT_DIAMONDS:'You do not have enough available Diamonds.',CAREERS_PROFILE_REQUIRED:'Register your Careers profile first.',
 CAREERS_BUSY:'Another Careers operation is processing. Check its status before starting another.',
 CAREERS_PROVIDERS_UNAVAILABLE:'Providers for these preferences are unavailable. No Diamonds were charged.',
 CAREERS_UNSUPPORTED_COVERAGE:'These employment preferences are outside current provider coverage. No Diamonds were charged.',
 CAREERS_RATE_LIMIT:'Please wait briefly before trying again.',CAREERS_INVALID_UPLOAD:'Select a valid PDF within the size and page limits.',
 CAREERS_REQUEST_UNAVAILABLE:'Careers could not confirm the request. Check its status before starting another paid operation.',
 CAREERS_FEEDBACK_INELIGIBLE:'Complete a successful scan or AI CV generation to leave feedback.',
 AUTH_REQUIRED:'Sign in again to continue.',
};
class CareerRejection extends Error {}
async function careerRequest<T>(query='',payload?:object|FormData):Promise<T>{
 const multipart=payload instanceof FormData;
 const result=await fetch('/api/careers'+query,{method:payload?'POST':'GET',cache:'no-store',
  headers:{Authorization:'Bearer '+(getAccessToken()||''),...(payload&&!multipart?{'Content-Type':'application/json'}:{})},
  body:payload?(multipart?payload:JSON.stringify(payload)):undefined,
  signal:deadlineSignal(payload?REQUEST_DEADLINES.browserMutation:REQUEST_DEADLINES.browserRead),
 });
 const body=await result.json().catch(()=>({}));
 if(!result.ok){
  const label=messages[body.code]||body.message||'Careers is currently unavailable.';
  if([400,401,403,409,422].includes(result.status)||body.code==='CAREERS_PROVIDERS_UNAVAILABLE')throw new CareerRejection(label);
  throw new Error(label);
 }
 return body;
}

function JobCard({item,save}:{item:Item;save:(value:Item)=>Promise<void>}){
 const {job}=item;
 const [notes,setNotes]=useState(item.notes);
 const [status,setStatus]=useState(item.status);
 const [details,setDetails]=useState(false);
 const expired=job.expiresAt&&Date.parse(job.expiresAt)<=Date.now();
 const url=safeJobUrl(job.url);
 const providerHref=job.provider==='jooble'?'https://ng.jooble.org/':'https://himalayas.app/';
 const source:Record<Provider,string>={jooble:'Jooble Nigeria',himalayas:'Himalayas'};
 const apply=(value:Item['status'])=>{setStatus(value);void save({...item,status:value,notes});};
 return <article className="card careers-panel">
  <div className="careers-heading"><h3>{job.title}</h3>{expired&&<strong>Expired</strong>}</div>
  <p>{job.company} · {job.location||'Location unconfirmed'}</p>
  <p className="help">{[job.arrangement,job.type,job.salary,job.publishedAt&&new Date(job.publishedAt).toLocaleDateString()].filter(Boolean).join(' · ')}</p>
  <p>{item.score}% estimated compatibility</p><ul>{item.explanations.map(text=><li key={text}>{text}</li>)}</ul>
  <div className="careers-actions">
   <button type="button" className="btn" aria-expanded={details} onClick={()=>setDetails(v=>!v)}>{details?'Hide details':'View details'}</button>
   <button type="button" className="btn" onClick={()=>apply('saved')} disabled={status==='saved'}>Save</button>
   {url&&!expired&&<a className="btn btn-primary" href={url} target="_blank" rel="noopener noreferrer">Apply now <ArrowUpRight size={16}/></a>}
   <button className="btn" type="button" onClick={()=>apply('applied')}>Mark as applied</button>
  </div>
  {details&&<><p>{job.description||'No job description was provided.'}</p><Field label="Private application notes" value={notes} change={setNotes} max={2000} multiline/>
   <Field label="Application status" value={status} change={v=>{if(states.includes(v as Item['status']))setStatus(v as Item['status']);}} options={states}/>
   <button className="btn" type="button" onClick={()=>apply(status)}>Save status and notes</button></>}
  <a href={providerHref} target="_blank" rel="noopener noreferrer" className="subtle-link">Source {source[job.provider]}</a>
 </article>;
}

function CVEditor({item,save,remove,report}:{item:CVItem;save:(cv:CV)=>Promise<void>;remove:()=>Promise<void>;report:(error:unknown)=>void}){
 const [cv,setCV]=useState(item.cv);
 const [preview,setPreview]=useState(false);
 const update=(key:keyof CV,value:CV[keyof CV])=>setCV({...cv,[key]:value});
 return <section className="card careers-panel">
  <div className="careers-heading"><h3>{cv.profession}</h3><button type="button" className="btn" onClick={()=>setPreview(!preview)}>{preview?'Edit CV':'Preview CV'}</button></div>
  {preview?<article className="careers-preview" data-template={cv.template}><h3>{cv.name}</h3><strong>{cv.profession}</strong><p>{Object.values(cv.contact).filter(Boolean).join(' · ')}</p>
   {cv.summary&&<><h4>Summary</h4><p>{cv.summary}</p></>}{cv.sections.map((s,i)=><div key={i}><h4>{s.heading}</h4>{s.lines.map((line,j)=><p key={j}>{line}</p>)}</div>)}</article>:
   <><div className="careers-grid">
    <Field label="Name" value={cv.name} change={v=>update('name',v)}/><Field label="Target profession" value={cv.profession} change={v=>update('profession',v)}/>
    <Field label="Template" value={cv.template} options={templates} change={v=>v&&update('template',v)}/>
    {(Object.keys(cv.contact) as (keyof CV['contact'])[]).map(key=><Field key={key} label={key} value={cv.contact[key]} max={key==='linkedin'||key==='portfolio'?500:180} change={v=>update('contact',{...cv.contact,[key]:v})}/>)}
   </div><Field label="Professional summary" value={cv.summary} change={v=>update('summary',v)} max={1600} multiline/>
   {cv.sections.map((s,i)=><fieldset key={i}><legend>CV section {i+1}</legend>
    <Field label="Heading" value={s.heading} change={v=>update('sections',cv.sections.map((row,n)=>n===i?{...row,heading:v}:row))}/>
    <Field label="Content (one entry per line)" value={s.lines.join('\n')} change={v=>update('sections',cv.sections.map((row,n)=>n===i?{...row,lines:v.split('\n').slice(0,40)}:row))} max={64000} multiline/>
    <button type="button" className="btn" onClick={()=>update('sections',cv.sections.filter((_,n)=>n!==i))}>Remove section</button>
   </fieldset>)}<button type="button" className="btn" disabled={cv.sections.length>=12} onClick={()=>update('sections',[...cv.sections,{heading:'',lines:[]}])}>Add section</button></>}
  <div className="careers-actions"><button className="btn" type="button" onClick={()=>void save(cv)}>Save edits</button>
   <button className="btn btn-primary" type="button" onClick={()=>void import('@/lib/careers/pdf').then(m=>m.downloadPDF(cv)).catch(report)}>Download PDF</button>
   <button className="btn" type="button" onClick={()=>{if(window.confirm('Delete this CV?'))void remove();}}>Delete</button></div>
 </section>;
}

export function CareersDashboard(){
 const account=getAuthSession()?.user;
 const initial=typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('section');
 const [section,setSection]=useState<Section>(sections.includes(initial as Section)?initial as Section:'discover');
 const [data,setData]=useState<CareerRead|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [profile,setProfile]=useState<CareerProfile>(()=>emptyProfile(account?.email)),[step,setStep]=useState(0);
 const [pdf,setPDF]=useState<File|null>(null),[importConsent,setImportConsent]=useState(false);
 const [offset,setOffset]=useState(0),[filter,setFilter]=useState(''),[query,setQuery]=useState(''),[search,setSearch]=useState(''),[scanResults,setScanResults]=useState<Item[]>([]);
 const [overrides,setOverrides]=useState<Preferences|null>(null),[agree,setAgree]=useState(false),[operation,setOperation]=useState<string|null>(null);
 const [profession,setProfession]=useState(''),[template,setTemplate]=useState<CV['template']>('Professional');
 const [language,setLanguage]=useState<CV['language']>('English'),[include,setInclude]=useState(['experience','education','skills','credentials','projects']);
 const [rating,setRating]=useState(5),[feedback,setFeedback]=useState(''),[publish,setPublish]=useState(false),[showFeedback,setShowFeedback]=useState(false);
 const operationKey='careers-operation:'+account?.id;
 const busyRef=useRef(false), seq=useRef(0);
 const report=(cause:unknown)=>setError(cause instanceof Error?cause.message:'Careers is temporarily unavailable.');
 const refresh=useCallback(async()=>{
  const id=++seq.current;
  const result=await careerRequest<CareerRead>('?'+new URLSearchParams({section,offset:String(offset),filter,q:search}));
  if(id!==seq.current)return;
  setData(result);
  if(section==='profile'){
   const info=result.data as {profile:CareerProfile|null;draft:{profile:CareerProfile;step:number}|null};
   setProfile(info.draft?.profile||info.profile||emptyProfile(account?.email));
   setStep(info.draft?.step??0);
  }
 },[section,offset,filter,search,account?.email]);
 useEffect(()=>{
  let active=true;
  setData(null);setError('');
  void refresh().catch(cause=>{if(active)setError(cause instanceof Error?cause.message:'Careers is unavailable.');});
  return()=>{active=false;};
 },[refresh]);
 useEffect(()=>{try{setOperation(sessionStorage.getItem(operationKey));}catch{}},[operationKey]);
 const run=async(action:()=>Promise<void>)=>{
  if(busyRef.current)return;
  busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{await action();}catch(cause){report(cause);}
  finally{busyRef.current=false;setBusy(false);}
 };
 const post=(body:object|FormData)=>careerRequest<Operation>('',body);
 const storeOperation=(id:string|null)=>{
  setOperation(id);
  try{if(id)sessionStorage.setItem(operationKey,id);else sessionStorage.removeItem(operationKey);}catch{}
 };
 const showOperation=async(result:Operation)=>{
  if(result.state==='reserved'){setNotice('This operation is still processing. Check its status again shortly.');return;}
  storeOperation(null);
  setNotice(result.state==='completed'?(result.partial?'New results delivered with limited provider coverage.':'Operation completed.'):
   result.state==='empty'?'No new relevant jobs were found. No Diamonds were charged.':'The operation failed. The reservation was released.');
  if(result.state==='completed')window.dispatchEvent(new Event('diamond-wallet-changed'));
  if(section==='discover'&&result.state==='completed'){
   const results=await careerRequest<CareerRead>('?section=jobs&id='+encodeURIComponent(result.id));
   const first=((results.data||[]) as Item[]).slice(0,20);
   const additional=result.count&&result.count>20?await Promise.all([20,40].filter(o=>o<(result.count||0)).map(offset=>
    careerRequest<CareerRead>('?section=jobs&id='+encodeURIComponent(result.id)+'&offset='+offset))):[];
   setScanResults([...first,...additional.flatMap(x=>((x.data||[]) as Item[]).slice(0,20))]);
  }
  await refresh();
 };
 const start=(kind:'scan'|'generate',payload:object)=>run(async()=>{
  const id=crypto.randomUUID();storeOperation(id);
  try{await showOperation(await post({action:kind,id,...payload}));}
  catch(cause){
   const status=await careerRequest<CareerRead>('?section=operation&id='+id).catch(()=>null);
   if(status?.data){await showOperation(status.data as Operation);return;}
   if(status && cause instanceof CareerRejection)storeOperation(null);
   await refresh().catch(()=>{});
   throw cause;
  }
 });
 const check=()=>run(async()=>{
  const status=await careerRequest<CareerRead>('?section=operation'+(operation?'&id='+encodeURIComponent(operation):''));
  if(status.data)await showOperation(status.data as Operation);
  else{storeOperation(null);setNotice('No active operation was found.');await refresh();}
 });
 const navigate=(next:Section)=>{seq.current++;setSection(next);setOffset(0);setFilter('');setSearch('');setQuery('');setError('');setNotice('');setAgree(false);};
 const profileInfo=section==='profile'?data?.data as {upload:{path:string}|null}|undefined:undefined;
 const discovered=section==='discover'?data?.data as CareerProfile|null:null;
 const choice=overrides||discovered?.preferences;
 const totalRows=Array.isArray(data?.data)?data.data.length:0;
 const jobItems=(section==='jobs'&&Array.isArray(data?.data)?data.data.slice(0,20):scanResults) as Item[];
 const saveJob=(item:Item)=>run(async()=>{await post({action:'job',fingerprint:item.fingerprint,status:item.status,notes:item.notes});setScanResults(rows=>rows.map(x=>x.fingerprint===item.fingerprint?item:x));await refresh();});
 const verifyProfile=()=>run(async()=>{
  if(!data)return;
  const id=crypto.randomUUID(),quote=data.entitled?0:data.fees.registration;
  if(pdf){
   const form=new FormData();form.set('file',pdf);form.set('registration',JSON.stringify({id,fee:quote,profile}));
   await post(form);setPDF(null);
  }else await post({action:'register',id,fee:quote,profile});
  window.dispatchEvent(new Event('diamond-wallet-changed'));
  await refresh();setNotice('Profile saved.');
 });
 const importCV=()=>run(async()=>{
  if(!pdf||!data||!importConsent)return;
  const text=await import('@/lib/careers/pdf').then(m=>m.extractPDF(pdf,data.pdfBytes,data.pdfPages));
  const parsed=await careerRequest<{profile:CareerProfile}>('',{action:'extract',text,consent:true});
  const next={...profile};
  for(const key of ['title','industry','background','experience','education','certifications','skills','professionalSkills','softSkills','tools','languages','projects','awards','accomplishments'] as const){
   const value=parsed.profile[key];
   if(value?.length)Object.assign(next,{[key]:value});
  }
  const contactEmail=text.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0];
  const linkedin=text.match(/https:\/\/(?:[a-z]{2}\.|www\.)?linkedin\.com\/in\/[\w-]+/i)?.[0];
  if(contactEmail)next.email=contactEmail;
  if(!next.linkedin&&linkedin)next.linkedin=linkedin;
  setProfile(next);setNotice('Review imported information. Add missing contact details and employment preferences.');
 });
 if(!data)return <main className="careers-status-page" aria-labelledby="careers-status-heading">
  <section className="card careers-status-card">
   <BriefcaseBusiness className="careers-status-icon" size={38} aria-hidden="true"/>
   <p className="careers-status-label">AI EARN CAREERS</p>
   <h2 id="careers-status-heading">{error?'Careers could not be loaded':'Checking Careers availability'}</h2>
   <p>{error||'Please wait while we check the current feature settings.'}</p>
   {error&&<button className="btn btn-primary" type="button" onClick={()=>void run(refresh)}>Retry</button>}
   <Link href="/dashboard" className="careers-status-back"><ArrowLeft size={16} aria-hidden="true"/> Return to dashboard</Link>
  </section>
 </main>;
 if(!data.available){
  const maintenance=data.state==='maintenance',comingSoon=data.state==='coming_soon';
  const status=maintenance?'Maintenance':comingSoon?'Coming Soon':'Temporarily unavailable';
  const heading=maintenance?'Careers is under maintenance':comingSoon?'AI EARN Careers is coming soon':'Careers is not available in this deployment';
  const description=maintenance?'We’re making improvements. Please check back later.':comingSoon?'Build your profile, create a professional CV and discover jobs when AI EARN Careers launches.':'Career discovery is temporarily unavailable here. Please check back later.';
  return <main className="careers-status-page" aria-labelledby="careers-status-heading">
   <section className="card careers-status-card">
    <BriefcaseBusiness className="careers-status-icon" size={38} aria-hidden="true"/>
    <p className="careers-status-label">AI EARN CAREERS</p>
    <span className="careers-status-badge">{status}</span>
    <h2 id="careers-status-heading">{heading}</h2>
    <p>{description}</p>
    <div className="careers-actions careers-status-actions"><Link href="/careers" className="btn btn-primary">Explore AI EARN Careers</Link>
     <Link href="/dashboard" className="btn"><ArrowLeft size={16} aria-hidden="true"/> Return to dashboard</Link></div>
   </section>
  </main>;
 }
 return <div className="careers-stack">
  <nav className="careers-actions careers-nav" aria-label="Careers sections">
   {tabs.map(([label,Icon],i)=><button className="btn" key={label} type="button" disabled={busy} aria-current={section===sections[i]?'page':undefined} onClick={()=>navigate(sections[i])}><Icon size={16} aria-hidden="true"/> {label}</button>)}
  </nav>
  {error&&<div className="error" role="alert">{error} <button type="button" className="btn" onClick={()=>void run(refresh)}>Retry</button></div>}
  {notice&&<div className="notice" role="status">{notice}</div>}
  {busy&&<p role="status">Processing your request…</p>}
  {!data&&!error&&<p role="status">Loading {tabs[sections.indexOf(section)][0]}…</p>}
  {(operation||(data?.registered&&(section==='discover'||section==='cv')))&&<section className="card careers-panel">{operation&&<p>Check the existing operation before starting another paid request.</p>}<button className="btn" type="button" disabled={busy} onClick={check}>Check operation</button></section>}
  {data&&section==='profile'&&data.available&&<ProfileForm profile={profile} step={step} setStep={setStep} change={setProfile}
   saveDraft={next=>void run(async()=>{await post({action:'draft',profile,step:next});setStep(next);setNotice('Draft saved.');})}
   finish={verifyProfile} fee={data.entitled?0:data.fees.registration} balance={data.balance} busy={busy}
   importControls={<fieldset><legend>Import an existing PDF CV</legend><p className="help">PDF text is extracted on your device. Gemini receives CV text to find professional fields. Review all imported facts before saving. You can also continue with manual entry.</p>
    <input aria-label="PDF CV" type="file" accept=".pdf,application/pdf" onChange={e=>setPDF(e.target.files?.[0]||null)}/>
    <label><input type="checkbox" checked={importConsent} onChange={e=>setImportConsent(e.target.checked)}/> I agree to AI processing when I import CV text.</label>
    <div className="careers-actions"><button type="button" className="btn" disabled={!pdf||!importConsent||busy} onClick={importCV}>Extract CV information</button>
     {profileInfo?.upload&&<button type="button" className="btn" onClick={()=>void run(async()=>{const file=await careerRequest<{url:string}>('?section=upload');const link=document.createElement('a');link.href=file.url;link.target='_blank';link.rel='noopener noreferrer';link.click();})}>Download uploaded CV</button>}</div>
   </fieldset>}/>}
  {data&&section==='profile'&&(data.registered||data.entitled||profileInfo)&&<section className="card careers-panel"><h2>Career privacy</h2><Link href="/careers#privacy">Read Careers terms and privacy</Link><p>Delete your profile, drafts, CVs, job history and feedback. Your registration entitlement survives deletion.</p>
   <button className="btn" type="button" disabled={busy} onClick={()=>{if(window.confirm('Permanently remove your private Careers information?'))void run(async()=>{await post({action:'delete_profile',confirm:true});setPDF(null);setScanResults([]);setOverrides(null);await refresh();});}}>Delete Careers data</button></section>}
  {data&&section!=='profile'&&!data.registered&&data.available&&<section className="card careers-panel"><h2>Create your career profile</h2><p>Register for {data.entitled?0:data.fees.registration} Diamonds. Profile edits are free.</p><button className="btn btn-primary" onClick={()=>navigate('profile')}>Open Profile</button></section>}
  {data&&section==='discover'&&discovered&&choice&&<section className="card careers-panel">
   <h2>Find jobs for {discovered.title}</h2><p>{data.tier} membership · Up to {data.limit} new jobs · {data.balance} Diamonds available</p>
   <p>Coverage: Nigerian jobs through Jooble and international remote jobs through Himalayas when enabled. Check employer eligibility before applying.</p>
   <p>Current preferences: {[...choice.titles,...choice.countries,...choice.arrangements].join(' · ')||'Set your search preferences'}</p>
   <details><summary>Change preferences for this scan</summary><PreferenceFields data={choice} change={setOverrides}/></details>
   <p>One scan costs {data.fees.scan} Diamonds when new relevant jobs are delivered. Empty scans, duplicates and failed scans are free.</p>
   <label><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)}/> I confirm the scan fee.</label>
   <button className="btn btn-primary" type="button" disabled={!agree||!data.available||busy||!!operation||Number(data.balance)<data.fees.scan} onClick={()=>{setAgree(false);void start('scan',{fee:data.fees.scan,preferences:choice});}}>Scan for jobs</button>
  </section>}
  {data&&section==='cv'&&data.registered&&<section className="card careers-panel"><h2>Generate a tailored CV</h2>
   <div className="careers-grid"><Field label="Target profession" value={profession} change={setProfession}/><Field label="Template" value={template} options={templates} change={v=>{if(v)setTemplate(v as CV['template']);}}/>
    <Field label="Language" value={language} options={languages} change={v=>{if(v)setLanguage(v as CV['language']);}}/></div>
   <fieldset><legend>Information to include</legend><div className="careers-tags">{['experience','education','skills','credentials','projects'].map(x=><label key={x}><input type="checkbox" checked={include.includes(x)} onChange={e=>setInclude(e.target.checked?[...include,x]:include.filter(v=>v!==x))}/> {x}</label>)}</div></fieldset>
   <p>Gemini rewrites selected professional information. Review the result. Contact details are inserted separately. Each successful generation costs {data.fees.cv} Diamonds.</p>
   <p>{data.balance} Diamonds available. Edits, template changes and PDF downloads are free.</p>
   <label><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)}/> I agree to AI processing and confirm the generation fee.</label>
   <button type="button" className="btn btn-primary" disabled={!agree||!profession.trim()||!include.length||!data.available||busy||!!operation||Number(data.balance)<data.fees.cv}
    onClick={()=>{setAgree(false);void start('generate',{fee:data.fees.cv,consent:true,options:{profession,template,language,include}});}}>Generate CV</button>
  </section>}
  {data&&section==='cv'&&((data.data||[]) as CVItem[]).slice(0,20).map(item=><CVEditor item={item} key={item.id} report={report}
   save={cv=>run(async()=>{await post({action:'edit_cv',id:item.id,cv});await refresh();setNotice('CV saved.');})}
   remove={()=>run(async()=>{await post({action:'delete_cv',id:item.id});await refresh();})}/>)}
  {data&&section==='jobs'&&data.registered&&<section className="card careers-panel"><h2>My Jobs</h2>
   <div className="careers-grid"><Field label="Search saved jobs by title or company" value={query} change={setQuery} max={80}/><button className="btn" type="button" onClick={()=>{setOffset(0);setSearch(query.trim());}}>Search</button><Field label="Filter application status" value={filter} options={[...states,'expired']} change={v=>{setOffset(0);setFilter(v);}}/></div>
   {!jobItems.length&&<p>No jobs in this view. New matches appear here after a successful scan.</p>}
  </section>}
  {(section==='jobs'||section==='discover')&&jobItems.map(x=><JobCard key={x.fingerprint} item={x} save={saveJob}/>)}
  {data&&(section==='cv'||section==='jobs')&&(offset>0||totalRows>20)&&<div className="careers-actions"><button className="btn" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-20))}>Previous</button><button className="btn" disabled={totalRows<=20} onClick={()=>setOffset(offset+20)}>Next</button></div>}
  {data?.registered&&section==='profile'&&data.available&&<section className="card careers-panel">
   <h2>Careers feedback</h2><button className="btn" type="button" aria-expanded={showFeedback} onClick={()=>void run(async()=>{if(showFeedback){setShowFeedback(false);return;}
    const result=await careerRequest<CareerRead>('?section=feedback');const saved=result.data as {rating:number;body:string;consent:boolean}|null;
    if(saved){setRating(saved.rating);setFeedback(saved.body);setPublish(saved.consent);}setShowFeedback(true);})}> {showFeedback?'Close feedback':'Leave or edit feedback'}</button>
   {showFeedback&&<><Field label="Rating" value={String(rating)} change={v=>setRating(Number(v))} options={['1','2','3','4','5']}/>
    <Field label="Written feedback (optional)" value={feedback} change={setFeedback} max={1000} multiline/>
    <label><input type="checkbox" checked={publish} onChange={e=>setPublish(e.target.checked)}/> Allow anonymous publication after moderation.</label>
    <button type="button" className="btn" disabled={busy} onClick={()=>void run(async()=>{await post({action:'feedback',rating,body:feedback,consent:publish});setNotice('Feedback saved.');})}>Save feedback</button></>}
  </section>}
 </div>;
}
