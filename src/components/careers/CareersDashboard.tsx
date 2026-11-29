'use client';

import Link from 'next/link';
import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,Bookmark,BriefcaseBusiness,FileText,UserRound} from 'lucide-react';
import {DiamondLoader} from '@/components/DiamondLoader';
import {getAccessToken,getAuthSession} from '@/lib/supabase/auth';
import {deadlineSignal,REQUEST_DEADLINES} from '@/lib/security/request-deadline';
import {careerProfile,cvRecord,emptyProfile,languages,templates,type CV,type CareerProfile,type Preferences} from '@/lib/careers/schema';
import {providerSelection,safeJobUrl,type Job,type Provider} from '@/lib/careers/matching';
import type {CareerRead as DatabaseRead} from '@/lib/careers/server';
import {AvailableJobs,updateAvailableJobCache,type AvailableJob} from './AvailableJobs';
import {Field,PreferenceFields,ProfileForm} from './ProfileForm';

type CareerRead=DatabaseRead&{available:boolean};
const sections=['available','discover','profile','cv','jobs'] as const;
type Section=typeof sections[number];
const tabs=[['Available Jobs',BriefcaseBusiness],['Personalized Discovery',BriefcaseBusiness],['Career Profile',UserRound],['CV Management',FileText],['Saved Jobs',Bookmark]] as const;
const sectionFromUrl=():Section=>{
 const value=typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('section');
 return sections.includes(value as Section)?value as Section:'available';
};
const states=['discovered','saved','applied','interviewing','hired','rejected'] as const;
type Item={fingerprint:string;job:Job;score:number;explanations:string[];status:typeof states[number];notes:string};
type TrackedJob=Item|AvailableJob;
type CVItem={id:string;cv:CV};
type CareerCache=Map<string,{value:CareerRead;expiresAt:number}>;
type Operation={id:string;state:string;count?:number;partial?:boolean;scanError?:string};
const scanFailures:Record<string,string>={
 CAREERS_PROVIDER_AUTH:'The job provider rejected its credentials.',
 CAREERS_PROVIDER_QUOTA:'The daily job search limit has been reached.',
 CAREERS_PROVIDER_RATE_LIMIT:'The job provider’s request limit has been reached.',
 CAREERS_PROVIDER_TIMEOUT:'The job provider took too long to respond.',
 CAREERS_PROVIDER_RESPONSE_INVALID:'The job provider returned an unreadable response.',
 CAREERS_PROVIDER_DATABASE:'Careers could not access its provider settings.',
};
const messages:Record<string,string>={
 CAREERS_UNAVAILABLE:'Careers is currently unavailable.',CAREERS_FEE_CHANGED:'The fee changed. Review the updated price and confirm again.',
 CAREERS_INSUFFICIENT_DIAMONDS:'You do not have enough available Diamonds.',CAREERS_PROFILE_REQUIRED:'Register your Careers profile first.',
 CAREERS_BUSY:'Another Careers operation is processing. Check its status before starting another.',
 CAREERS_PROVIDERS_DISABLED:'Job providers for these preferences are disabled. No Diamonds were charged.',
 CAREERS_PROVIDER_KEY_MISSING:'A job provider is missing its server configuration. No Diamonds were charged.',
 CAREERS_DEPLOYMENT_DISABLED:'Job scans are disabled in this deployment. No Diamonds were charged.',
 CAREERS_UNSUPPORTED_COVERAGE:'These location and employment preferences are not currently supported. No Diamonds were charged.',
 CAREERS_RATE_LIMIT:'Please wait briefly before trying again.',CAREERS_INVALID_UPLOAD:'Select a valid PDF within the size and page limits.',
 CAREERS_REQUEST_UNAVAILABLE:'Careers could not confirm the request. Check its status before starting another paid operation.',
 CAREERS_FEEDBACK_INELIGIBLE:'Complete a successful scan or AI CV generation to leave feedback.',
 AUTH_REQUIRED:'Sign in again to continue.',
};
class CareerRejection extends Error {
 constructor(message:string,readonly code?:string){super(message);}
}
function readCareerCache(cache:CareerCache,key:string){const entry=cache.get(key);if(!entry)return null;if(entry.expiresAt<=Date.now()){cache.delete(key);return null;}return entry.value;}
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
  if([400,401,403,409,422].includes(result.status)||['CAREERS_UNAVAILABLE','CAREERS_PROVIDERS_DISABLED','CAREERS_PROVIDER_KEY_MISSING','CAREERS_DEPLOYMENT_DISABLED'].includes(body.code))throw new CareerRejection(label,body.code);
  throw new Error(label);
 }
 return body;
}

function JobCard({item,save,busy}:{item:TrackedJob;save:(value:TrackedJob)=>Promise<boolean>;busy:boolean}){
 const {job}=item;
 const [notes,setNotes]=useState(item.notes);
 const [status,setStatus]=useState(item.status);
 const [details,setDetails]=useState(false);
 const expiry=job.availableUntil||job.expiresAt;
 const expired=job.unavailable||(expiry&&Date.parse(expiry)<=Date.now());
 const free='source' in item&&item.source==='available';
 const geography=job.worldwide?'Worldwide':job.countries?.join(', ');
 const url=safeJobUrl(job.url)?job.url:null;
 const providerHref=job.provider==='jooble'?'https://ng.jooble.org/':'https://himalayas.app/';
 const source:Record<Provider,string>={jooble:'Jooble Nigeria',himalayas:'Himalayas'};
 const apply=async(value:Item['status'])=>{if(await save({...item,status:value,notes}))setStatus(value);};
 return <article className="card careers-panel careers-job-card">
  <div className="careers-heading"><h3>{job.title}</h3>{expired&&<strong>Expired</strong>}</div>
  <p className="careers-job-employer">{[job.company,job.location||geography].filter(Boolean).join(' · ')}</p>
  <p className="help">{[job.arrangement,job.type,job.seniority?.join(', '),job.salary,job.publishedAt&&new Date(job.publishedAt).toLocaleDateString()].filter(Boolean).join(' · ')}</p>
    {free?<><p>{job.arrangement==='remote'?'Remote job':'Local job'} · Free to Apply</p>
   {!expired&&<><p>{job.description?.slice(0,220)}</p><p className="help">Check eligibility on the original listing.{job.timezoneRestricted?' Time zone restrictions apply.':''}</p></>}</>:
    'score' in item&&<><p>{item.score}% estimated compatibility</p><ul>{item.explanations.map(text=><li key={text}>{text}</li>)}</ul></>}
  <div className="careers-actions">
   <button type="button" className="btn" aria-expanded={details} onClick={()=>setDetails(v=>!v)}>{details?'Hide Details':'View Details'}</button>
   <button type="button" className="btn" onClick={()=>void apply('saved')} disabled={busy||status==='saved'}>{free?'Save Job':'Save'}</button>
   {url&&!expired&&<a className="btn btn-primary" href={url} target="_blank" rel="noopener noreferrer">Apply Now <ArrowUpRight size={16}/></a>}
   <button className="btn" type="button" disabled={busy} onClick={()=>void apply('applied')}>Mark as Applied</button>
  </div>
  {details&&<><p>{job.description||'No job description was provided.'}</p><Field label="Private application notes" value={notes} change={setNotes} max={2000} multiline/>
   <Field label="Application status" value={status} change={v=>{if(states.includes(v as Item['status']))setStatus(v as Item['status']);}} options={states}/>
   <button className="btn" type="button" disabled={busy} onClick={()=>void apply(status)}>Save status and notes</button></>}
  <a href={providerHref} target="_blank" rel="noopener noreferrer" className="subtle-link">Source {source[job.provider]}</a>
 </article>;
}

function CVEditor({item,cv,change,save,remove,report}:{item:CVItem;cv:CV;change:(cv:CV)=>void;save:(cv:CV)=>Promise<unknown>;remove:()=>Promise<unknown>;report:(error:unknown)=>void}){
 const [preview,setPreview]=useState(false);
 const update=(key:keyof CV,value:CV[keyof CV])=>change({...cv,[key]:value});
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
 const [section,setSection]=useState<Section>(sectionFromUrl);
 const [feedVisited,setFeedVisited]=useState(section==='available');
 const [feedAvailable,setFeedAvailable]=useState(false);
 const [storedData,setData]=useState<CareerRead|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [initialLoaded,setInitialLoaded]=useState(false),[availabilityKnown,setAvailabilityKnown]=useState(false),[loadingSection,setLoadingSection]=useState(false),[dataKey,setDataKey]=useState('');
 const [cvDrafts,setCVDrafts]=useState<Record<string,CV>>({});
 const [profile,setProfile]=useState<CareerProfile>(()=>emptyProfile(account?.email)),[step,setStep]=useState(0);
 const [pdf,setPDF]=useState<File|null>(null),[reviewedPDF,setReviewedPDF]=useState<File|null>(null),[importConsent,setImportConsent]=useState(false);
 const [offset,setOffset]=useState(0),[filter,setFilter]=useState(''),[query,setQuery]=useState(''),[search,setSearch]=useState(''),[scanResults,setScanResults]=useState<Item[]>([]);
 const [overrides,setOverrides]=useState<Preferences|null>(null),[agree,setAgree]=useState(false),[operation,setOperation]=useState<string|null>(null);
 const [profession,setProfession]=useState(''),[template,setTemplate]=useState<CV['template']>('Professional');
 const [language,setLanguage]=useState<CV['language']>('English'),[include,setInclude]=useState(['experience','education','skills','credentials','projects']);
 const [rating,setRating]=useState(5),[feedback,setFeedback]=useState(''),[publish,setPublish]=useState(false),[showFeedback,setShowFeedback]=useState(false);
 const operationKey='careers-operation:'+account?.id;
 const cvSource=useRef(false), busyRef=useRef(false), seq=useRef(0), cache=useRef(new Map<string,{value:CareerRead;expiresAt:number}>()), pending=useRef(new Map<string,Promise<CareerRead>>());
 const report=(cause:unknown)=>setError(cause instanceof Error?cause.message:'Careers is temporarily unavailable.');
 const readSection=section==='available'?'discover':section;
 const requestKey=`${readSection}|${offset}|${filter}|${search}`;
 const data=dataKey===requestKey?storedData:null;
 useEffect(()=>{if(data)setFeedAvailable(Boolean(data.availableJobsEnabled));},[data]);
 const showAvailableJobs=data?.availableJobsEnabled??feedAvailable;
 const refresh=useCallback(async(force=true)=>{
  const key=`${readSection}|${offset}|${filter}|${search}`;
  if(!force){const cached=readCareerCache(cache.current,key);if(cached){setData(cached);setDataKey(key);setLoadingSection(false);return cached;}}
  let task=pending.current.get(key);
  if(!task){
   task=careerRequest<CareerRead>('?'+new URLSearchParams({section:readSection,offset:String(offset),filter,q:search}));
   pending.current.set(key,task);
  }
  const id=++seq.current;
  try{
   const result=await task;
   if(!cache.current.has(key)&&cache.current.size>=12){const oldest=cache.current.keys().next().value;if(oldest)cache.current.delete(oldest);}
   cache.current.set(key,{value:result,expiresAt:Date.now()+20_000});
   if(id!==seq.current)return result;
   setData(result);setDataKey(key);setLoadingSection(false);setInitialLoaded(true);setAvailabilityKnown(true);
  if(readSection==='profile'){
   const info=result.data as {profile:CareerProfile|null;draft:{profile:CareerProfile;step:number}|null};
   const parsed=careerProfile.safeParse(info.draft?.profile??info.profile);
   setProfile(parsed.success?parsed.data:emptyProfile(account?.email));
   setStep(cvSource.current?3:typeof info.draft?.step==='number'&&Number.isInteger(info.draft.step)?Math.min(3,Math.max(0,info.draft.step)):0);
  }
   return result;
  }finally{if(pending.current.get(key)===task)pending.current.delete(key);}
 },[readSection,offset,filter,search,account?.email]);
 useEffect(()=>{
  setError('');setLoadingSection(true);
  const cached=readCareerCache(cache.current,requestKey);
  if(cached){setData(cached);setDataKey(requestKey);setLoadingSection(false);setInitialLoaded(true);void refresh(false).catch(()=>{});return;}
  void refresh(true).catch(cause=>{setLoadingSection(false);setInitialLoaded(true);setError(cause instanceof Error?cause.message:'Careers is unavailable.');});
 },[refresh,requestKey]);
 useEffect(()=>{try{setOperation(sessionStorage.getItem(operationKey));}catch{}},[operationKey]);
 const run=async(action:()=>Promise<void>)=>{
  if(busyRef.current)return false;
  busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{await action();return true;}catch(cause){report(cause);return false;}
  finally{busyRef.current=false;setBusy(false);}
 };
 const post=async(body:object|FormData)=>{const result=await careerRequest<Operation>('',body);cache.current.clear();return result;};
 const storeOperation=(id:string|null)=>{
  setOperation(id);
  try{if(id)sessionStorage.setItem(operationKey,id);else sessionStorage.removeItem(operationKey);}catch{}
 };
 const showOperation=async(result:Operation)=>{
  if(result.state==='reserved'){storeOperation(result.id);setNotice('This operation is still processing. Check its status again shortly.');return;}
  storeOperation(null);
  setNotice(result.state==='completed'?(result.partial?'New results delivered with limited job coverage.':'Operation completed.'):
   result.state==='empty'?(result.partial?'Some job sources could not be searched. No new matches were delivered and no Diamonds were charged.':'No new relevant jobs were found. No Diamonds were charged.'):
   result.scanError?`${scanFailures[result.scanError]||'A job search source is temporarily unavailable.'} No Diamonds were charged.`:'The operation failed. The reservation was released.');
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
   if(status&&cause instanceof CareerRejection){
    if(cause.code==='CAREERS_BUSY'){
     const active=await careerRequest<CareerRead>('?section=operation').catch(()=>null);
     if(active?.data)return showOperation(active.data as Operation);
     if(active)storeOperation(null);
    }else storeOperation(null);
   }
   await refresh().catch(()=>{});
   throw cause;
  }
 });
 const check=()=>run(async()=>{
  const status=await careerRequest<CareerRead>('?section=operation'+(operation?'&id='+encodeURIComponent(operation):''));
  const active=!status.data&&operation?await careerRequest<CareerRead>('?section=operation'):status;
  if(active.data)await showOperation(active.data as Operation);
  else{storeOperation(null);setNotice('No active operation was found.');await refresh();}
 });
 const navigate=useCallback((next:Section,writeHistory=true)=>{
  if(next!=='profile')cvSource.current=false;
  if(writeHistory&&next!==sectionFromUrl()){
   const url=new URL(window.location.href);
   url.searchParams.set('section',next);
   window.history.pushState(null,'',url);
  }
  const nextKey=`${next==='available'?'discover':next}|0||`;
  if(nextKey!==requestKey){
   seq.current++;
   setData(readCareerCache(cache.current,nextKey));
   setDataKey(nextKey);
  }
  if(next==='available')setFeedVisited(true);
  setSection(next);setOffset(0);setFilter('');setSearch('');setQuery('');setError('');setNotice('');setAgree(false);
 },[requestKey]);
 useEffect(()=>{
  const back=()=>navigate(sectionFromUrl(),false);
  window.addEventListener('popstate',back);
  return()=>window.removeEventListener('popstate',back);
 },[navigate]);
 const profileInfo=section==='profile'?data?.data as {upload:{path:string}|null}|undefined:undefined;
 const parsedDiscovered=readSection==='discover'?careerProfile.safeParse(data?.data):null;
 const discovered=parsedDiscovered?.success?parsedDiscovered.data:null;
 const baseChoice=overrides||discovered?.preferences;
 const choice=baseChoice&&!baseChoice.arrangements.length?{...baseChoice,arrangements:['on-site','hybrid','remote'] as Preferences['arrangements']}:baseChoice;
 const selectedProviders=discovered&&choice?providerSelection(discovered,choice):[];
 const selectedCountries=choice?(choice.countries.length?choice.countries:[discovered?.country||'']):[];
 const localRequested=Boolean(choice?.arrangements.some(value=>value==='hybrid'||value==='on-site'));
 const localCovered=selectedProviders.includes('jooble')&&Boolean(data?.providers.jooble);
 const remoteRequested=Boolean(choice?.arrangements.includes('remote'));
 const remoteCovered=selectedProviders.includes('himalayas')&&Boolean(data?.providers.himalayas);
 const scanHasCoverage=selectedProviders.some(provider=>Boolean(data?.providers[provider]));
 const countryName=(code:string)=>{try{return new Intl.DisplayNames(['en'],{type:'region'}).of(code)||code;}catch{return code;}};
 const totalRows=Array.isArray(data?.data)?data.data.length:0;
 const jobItems=(section==='jobs'&&Array.isArray(data?.data)?data.data.slice(0,20):scanResults) as Item[];
 const saveJob=(item:TrackedJob)=>run(async()=>{await post({action:'job',fingerprint:item.fingerprint,status:item.status,notes:item.notes});updateAvailableJobCache(item.fingerprint,item.status,item.notes);setScanResults(rows=>rows.map(x=>x.fingerprint===item.fingerprint?{...x,status:item.status,notes:item.notes}:x));if(section==='jobs')await refresh();});
 const verifyProfile=()=>run(async()=>{
  if(!data)return;
  const id=crypto.randomUUID(),quote=data.entitled?0:data.fees.registration;
  if(pdf&&pdf===reviewedPDF){
   const form=new FormData();form.set('file',pdf);form.set('registration',JSON.stringify({id,fee:quote,profile}));
   await post(form);setPDF(null);setReviewedPDF(null);
  }else await post({action:'register',id,fee:quote,profile});
  if(quote)window.dispatchEvent(new Event('diamond-wallet-changed'));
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
  setReviewedPDF(pdf);setProfile(next);setStep(0);setNotice('Review the imported information and complete any missing profile fields.');
 });
 if(!data&&(!initialLoaded||!availabilityKnown)){
  if(error)return <main className="careers-status-page" aria-labelledby="careers-status-heading">
   <section className="card careers-status-card">
    <BriefcaseBusiness className="careers-status-icon" size={38} aria-hidden="true"/>
    <p className="careers-status-label">AI EARN CAREERS</p>
    <h2 id="careers-status-heading">Careers could not be loaded</h2>
    <p role="alert">{error}</p>
    <button className="btn btn-primary" type="button" disabled={busy} onClick={()=>void run(()=>refresh(true).then(()=>{}))}>Retry</button>
    <Link href="/dashboard" className="careers-status-back"><ArrowLeft size={16} aria-hidden="true"/> Return to dashboard</Link>
   </section>
  </main>;
  return <main className="careers-loading-region"><DiamondLoader mode="content" size="medium" message="Loading Careers" accessibleLabel="Loading Careers"/></main>;
 }
 const sectionNav=<nav className="careers-nav" aria-label="Careers sections">
  {tabs.map(([label,Icon],i)=><button key={label} type="button" disabled={busy} aria-current={section===sections[i]?'page':undefined} onClick={()=>navigate(sections[i])}><Icon size={17} aria-hidden="true"/><span>{label}</span></button>)}
 </nav>;
 if(!data)return <div className="careers-workspace careers-stack">
  {sectionNav}
  {error?<div className="error" role="alert">{error} <button type="button" className="btn" disabled={busy} onClick={()=>void run(()=>refresh(true).then(()=>{}))}>Retry</button></div>:
   <p className="careers-inline-loading" role="status">{loadingSection?'Loading '+tabs[sections.indexOf(section)][0]+'…':'No Careers data is available yet.'}</p>}
 </div>;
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
    <div className="careers-actions careers-status-actions">{!comingSoon&&<Link href="/careers" className="btn btn-primary">Explore AI EARN Careers</Link>}
     <Link href="/dashboard" className="btn"><ArrowLeft size={16} aria-hidden="true"/> Return to dashboard</Link></div>
   </section>
  </main>;
 }
 const skillProfile=discovered;
 return <div className="careers-workspace careers-stack">
  <header className="careers-workspace-header">
   <div><h2>Careers workspace</h2><p>Browse vacancies, manage applications and build your CV.</p></div>
   {section!=='profile'&&<button className="btn" type="button" disabled={busy} onClick={()=>navigate('profile')}>{data.registered?'Edit Career Profile':'Create Career Profile'}</button>}
  </header>
  {sectionNav}
  {error&&<div className="error" role="alert">{error} <button type="button" className="btn" disabled={busy} onClick={()=>void run(()=>refresh(true).then(()=>{}))}>Retry</button></div>}
  {notice&&<div className="notice" role="status">{notice}</div>}
  {operation&&<section className="card careers-panel"><p>Check the existing operation before starting another paid request.</p><button className="btn" type="button" disabled={busy} onClick={check}>Check operation</button></section>}
  {data&&section==='profile'&&data.available&&<ProfileForm profile={profile} step={step} setStep={setStep} change={setProfile}
   saveDraft={()=>void run(async()=>{await post({action:'draft',profile,step});setNotice('Draft saved.');})}
   editing={data.registered} detailsOpen={cvSource.current} finish={verifyProfile} fee={data.entitled?0:data.fees.registration} balance={data.balance} busy={busy}
   importControls={<details className="careers-disclosure"><summary>Import an existing PDF CV</summary><p className="help">Gemini extracts professional fields from the PDF text. Review those fields before saving the PDF privately with your profile.</p>
    <input aria-label="PDF CV" type="file" accept=".pdf,application/pdf" onChange={e=>{setPDF(e.target.files?.[0]||null);setReviewedPDF(null);}}/>
    <label><input type="checkbox" checked={importConsent} onChange={e=>setImportConsent(e.target.checked)}/> I agree to AI processing when I import CV text.</label>
    <div className="careers-actions"><button type="button" className="btn" disabled={!pdf||!importConsent||busy} onClick={importCV}>Extract CV information</button>
     {profileInfo?.upload&&<button type="button" className="btn" onClick={()=>void run(async()=>{const file=await careerRequest<{url:string}>('?section=upload');const link=document.createElement('a');link.href=file.url;link.target='_blank';link.rel='noopener noreferrer';link.click();})}>Download uploaded CV</button>}</div>
   </details>}/>}
  {data&&section==='profile'&&(data.registered||data.entitled||profileInfo)&&<section className="card careers-panel"><h2>Career privacy</h2><Link href="/careers#privacy">Read Careers terms and privacy</Link><p>Delete your profile, drafts, CVs, job history and feedback. Your registration entitlement survives deletion.</p>
   <button className="btn" type="button" disabled={busy} onClick={()=>{if(window.confirm('Permanently remove your private Careers information?'))void run(async()=>{await post({action:'delete_profile',confirm:true});setPDF(null);setReviewedPDF(null);setScanResults([]);setOverrides(null);await refresh();});}}>Delete Careers data</button></section>}
  {section==='available'&&<section className="card careers-overview">
   <div><h3>{skillProfile?.title||'Find your next opportunity'}</h3><p>{skillProfile?.level||'Browse daily vacancies without a Career Profile.'}</p></div>
   <button className="btn" type="button" onClick={()=>navigate('discover')}>Explore personalized discovery</button>
  </section>}
  {section==='available'&&!showAvailableJobs&&<section className="card careers-panel"><h3>Daily vacancies</h3><p>Available Jobs is currently turned off.</p></section>}
  {showAvailableJobs&&feedVisited&&<div hidden={section!=='available'}><AvailableJobs active={section==='available'}
   renderJob={item=><JobCard key={item.fingerprint} item={item} save={saveJob} busy={busy}/>}/></div>}
  {data&&(section==='discover'||section==='cv')&&!data.registered&&data.available&&<section className="card careers-panel"><h2>{section==='discover'?'Personalized Job Discovery':'Create your career profile'}</h2><p>Register for {data.entitled?0:data.fees.registration} Diamonds. Profile edits are free.</p><button className="btn btn-primary" onClick={()=>navigate('profile')}>Open Profile</button></section>}
  {data&&section==='discover'&&data.registered&&!discovered&&<section className="card careers-panel"><h2>Review your career profile</h2><p>Your saved profile needs attention before job matching can continue. Review it without changing your Diamond balance.</p><button className="btn btn-primary" type="button" onClick={()=>navigate('profile')}>Open Profile</button></section>}
  {data&&section==='discover'&&discovered&&choice&&<section className="card careers-panel">
   <h2>Personalized Job Discovery</h2><h3>Find jobs for {discovered.title}</h3><p>{data.tier} membership · Up to {data.limit} new jobs · {data.balance} Diamonds available</p>
   <div className="careers-coverage" aria-label="Job coverage">
    <div><strong>Local Jobs</strong><span>{localRequested?(localCovered?`Available for ${selectedCountries.filter(code=>code==='NG').map(countryName).join(', ')||'your selected country'}`:`Currently unavailable for ${selectedCountries.filter(Boolean).map(countryName).join(', ')||'your selected country'}`):'Choose hybrid or on-site preferences to include local roles.'}</span></div>
    <div><strong>International Remote Jobs</strong><span>{remoteRequested?(remoteCovered?'Available for matching remote preferences.':'Currently unavailable for your selected remote preferences.'):'Choose remote preferences to include international roles.'}</span></div>
   </div>
   {localRequested&&selectedCountries.some(code=>code&&code!=='NG')&&<p className="help">Local Jobs are not currently available for {selectedCountries.filter(code=>code&&code!=='NG').map(countryName).join(', ')}. No local results for those countries will be included.</p>}
   <p>Current preferences: {[...choice.titles,...choice.countries,...choice.arrangements].join(' · ')||'Set your search preferences'}</p>
   <details><summary>Change preferences for this scan</summary><PreferenceFields data={choice} change={setOverrides}/></details>
   <p>One scan costs {data.fees.scan} Diamonds when new relevant jobs are delivered. Empty scans, duplicates and failed scans are free.</p>
   <label><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)}/> I confirm the scan fee.</label>
   <button className="btn btn-primary" type="button" disabled={!agree||!scanHasCoverage||!data.available||busy||!!operation||Number(data.balance)<data.fees.scan} onClick={()=>{setAgree(false);void start('scan',{fee:data.fees.scan,preferences:choice});}}>{busy?'Discovering jobs…':'Scan for jobs'}</button>
  </section>}
  {data&&section==='cv'&&data.registered&&<section className="card careers-panel"><div className="careers-heading"><h2>Generate a tailored CV</h2><button type="button" className="btn" onClick={()=>{cvSource.current=true;setStep(3);navigate('profile');}}>Edit CV source details</button></div>
   <div className="careers-grid"><Field label="Target profession" value={profession} change={setProfession}/><Field label="Template" value={template} options={templates} change={v=>{if(v)setTemplate(v as CV['template']);}}/>
    <Field label="Language" value={language} options={languages} change={v=>{if(v)setLanguage(v as CV['language']);}}/></div>
   <fieldset><legend>Information to include</legend><div className="careers-tags">{['experience','education','skills','credentials','projects'].map(x=><label key={x}><input type="checkbox" checked={include.includes(x)} onChange={e=>setInclude(e.target.checked?[...include,x]:include.filter(v=>v!==x))}/> {x}</label>)}</div></fieldset>
   <p>AI EARN intelligently refines your professional information to create a tailored CV. Review and personalize your CV before downloading. Each successful generation costs {data.fees.cv} Diamonds.</p>
   <p>{data.balance} Diamonds available. Edits, template changes and PDF downloads are free.</p>
   <label><input type="checkbox" checked={agree} onChange={e=>setAgree(e.target.checked)}/> I agree to AI processing and confirm the generation fee.</label>
   <button type="button" className="btn btn-primary" disabled={!agree||!profession.trim()||!include.length||!data.available||busy||!!operation||Number(data.balance)<data.fees.cv}
    onClick={()=>{setAgree(false);void start('generate',{fee:data.fees.cv,consent:true,options:{profession,template,language,include}});}}>{busy?'Generating CV…':'Generate CV'}</button>
  </section>}
  {data&&section==='cv'&&(()=>{
   const raw=Array.isArray(data.data)?data.data:[];
   const valid:CVItem[]=[],invalid:number[]=[];
   for(const [index,value] of raw.slice(0,20).entries()){
    if(!value||typeof value!=='object'||typeof (value as {id?:unknown}).id!=='string'){invalid.push(index);continue;}
    const row=value as {id:string;cv?:unknown},parsed=cvRecord.safeParse(row.cv);
    if(parsed.success)valid.push({id:row.id,cv:parsed.data});else invalid.push(index);
   }
   return <>
    {invalid.length>0&&<div className="error" role="alert">{invalid.length} saved CV {invalid.length===1?'record is':'records are'} incomplete and could not be opened. Your saved data has not been changed.</div>}
    {valid.map(item=><CVEditor item={item} cv={cvDrafts[item.id]||item.cv} change={cv=>setCVDrafts(current=>({...current,[item.id]:cv}))} key={item.id} report={report}
     save={cv=>run(async()=>{await post({action:'edit_cv',id:item.id,cv});setCVDrafts(current=>{const next={...current};delete next[item.id];return next;});await refresh();setNotice('CV saved.');})}
     remove={()=>run(async()=>{await post({action:'delete_cv',id:item.id});setCVDrafts(current=>{const next={...current};delete next[item.id];return next;});await refresh();})}/>)}
    {valid.length===0&&invalid.length===0&&<section className="card careers-panel"><h2>No saved CVs yet</h2><p>Create a CV with the form above. Saved CVs will appear here for editing, preview and PDF download.</p></section>}
   </>;
  })()}
  {data&&section==='jobs'&&<section className="card careers-panel"><h2>Saved Jobs and Applications</h2>
   <div className="careers-grid"><Field label="Search saved jobs by title or company" value={query} change={setQuery} max={80}/><button className="btn" type="button" onClick={()=>{setOffset(0);setSearch(query.trim());}}>Search</button><Field label="Filter application status" value={filter} options={[...states,'expired']} change={v=>{setOffset(0);setFilter(v);}}/></div>
   {!jobItems.length&&<p>No jobs in this view. New matches appear here after a successful scan.</p>}
  </section>}
  {(section==='jobs'||section==='discover')&&jobItems.length>0&&<div className="careers-job-list">{jobItems.map(x=><JobCard key={x.fingerprint} item={x} save={saveJob} busy={busy}/>)}</div>}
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
