'use client';
import {useId,useState,type FormEvent,type ReactNode} from 'react';
import {careerLevels,qualifications,arrangements,employmentTypes,registeredProfile,requiresCareerCountry,type CareerProfile,type Preferences} from '@/lib/careers/schema';

const split=(value:string)=>value.split(',').map(x=>x.trim()).filter(Boolean);
const fields=['Professional information','Qualifications','Job preferences','Review and save'];
type FieldProps={label:string;value:string;change:(value:string)=>void;type?:string;max?:number;multiline?:boolean;options?:readonly string[];required?:boolean;disabled?:boolean};
export function Field({label,value,change,type='text',max=180,multiline=false,options,required,disabled}:FieldProps){
 return <label className="field">{label}{options?<select className="input" value={value} onChange={e=>change(e.target.value)} required={required} disabled={disabled}>
  <option value="">Choose…</option>{options.map(x=><option key={x}>{x}</option>)}</select>:multiline?
  <textarea className="input" rows={3} maxLength={max} value={value} onChange={e=>change(e.target.value)} required={required} disabled={disabled}/>:
  <input className="input" type={type} maxLength={max} value={value} onChange={e=>change(e.target.value)} required={required} disabled={disabled}/>}</label>;
}
function Tags({label,value,change,uppercase=false}:{label:string;value:string[];change:(value:string[])=>void;uppercase?:boolean}){
 const [draft,setDraft]=useState('');
 const id=useId();
 const add=()=>{
  const entries=split(uppercase?draft.toUpperCase():draft).map(tag=>tag.slice(0,100));
  change([...new Set([...value,...entries])].slice(0,30));
  setDraft('');
 };
 return <div className="careers-tag-field"><label htmlFor={id}>{label}</label>
  <div className="careers-actions"><input id={id} className="input" value={draft} onChange={event=>setDraft(event.target.value)} maxLength={260}
   onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();add();}}}/>
   <button type="button" className="btn" onClick={add} disabled={!draft.trim()}>Add</button></div>
  <div className="careers-tags">{value.map(tag=><button key={tag} type="button" className="btn" aria-label={'Remove '+tag} onClick={()=>change(value.filter(x=>x!==tag))}>{tag} ×</button>)}</div>
 </div>;
}
function Checks<T extends string>({label,values,selected,change}:{label:string;values:readonly T[];selected:T[];change:(items:T[])=>void}){
 return <fieldset><legend>{label}</legend><div className="careers-tags">{values.map(x=><label key={x}><input type="checkbox" checked={selected.includes(x)} onChange={e=>change(e.target.checked?[...selected,x]:selected.filter(v=>v!==x))}/> {x}</label>)}</div></fieldset>;
}
export function PreferenceFields({data,change}:{data:Preferences;change:(data:Preferences)=>void}){
 const set=<K extends keyof Preferences>(key:K,value:Preferences[K])=>change({...data,[key]:value});
 return <div className="careers-grid">
  <Tags label="Desired job titles" value={data.titles} change={v=>set('titles',v)}/><Tags label="Preferred industries" value={data.industries} change={v=>set('industries',v)}/>
  <Tags label="Preferred country codes (NG, CA, US)" value={data.countries} change={v=>set('countries',v)} uppercase/>
  <Tags label="Preferred cities or regions" value={data.cities} change={v=>set('cities',v)}/>
  <Checks label="Work arrangements" values={arrangements} selected={data.arrangements} change={v=>set('arrangements',v)}/>
  <Checks label="Employment types" values={employmentTypes} selected={data.types} change={v=>set('types',v)}/>
  <label><input type="checkbox" checked={data.relocate} onChange={e=>set('relocate',e.target.checked)}/> Willing to relocate</label>
  <label><input type="checkbox" checked={data.international} onChange={e=>set('international',e.target.checked)}/> Interested in international work</label>
  <Tags label="Countries where you have work authorization (country codes)" value={data.authorization} change={v=>set('authorization',v)} uppercase/>
  <label className="field">Visa sponsorship<select className="input" value={data.sponsorship} onChange={e=>set('sponsorship',e.target.value as Preferences['sponsorship'])}><option value="unspecified">Unspecified</option><option value="required">Required</option><option value="not-required">Not required</option></select></label>
  <Field label="Expected salary" value={data.salary} change={v=>set('salary',v)}/><Field label="Currency code" max={3} value={data.currency} change={v=>set('currency',v.toUpperCase())}/>
  <Field label="Pay period" value={data.period} options={['hourly','monthly','annual']} change={v=>set('period',v as Preferences['period'])}/>
  <Field label="Available to start" value={data.availability} change={v=>set('availability',v)}/>
 </div>;
}
const schemas={
 experience:{label:'Work or project record',fields:{company:'Organization',title:'Role',location:'Location',type:'Employment type',start:'Start (YYYY-MM)',end:'End (YYYY-MM)',current:'Current role',responsibilities:'Responsibilities',achievements:'Achievements'},limit:15},
 education:{label:'Education record',fields:{qualification:'Qualification',institution:'Institution',field:'Field of study',start:'Start (YYYY-MM)',end:'Completed (YYYY-MM)',graduationYear:'Graduation year',current:'Currently studying',achievements:'Academic achievements'},limit:15},
 certifications:{label:'Certification',fields:{name:'Certification',issuer:'Issuer',issued:'Issued (YYYY-MM)',expires:'Expires (YYYY-MM)'},limit:20},
 languages:{label:'Language',fields:{language:'Language',proficiency:'Proficiency'},limit:20},
 projects:{label:'Project',fields:{name:'Project name',description:'Description'},limit:15},
};
type Records=keyof typeof schemas;
function Repeat({kind,records,change}:{kind:Records;records:Record<string,string|boolean>[];change:(records:Record<string,string|boolean>[])=>void}){
 const {label,fields,limit}=schemas[kind];
 const entries=Object.entries(fields);
 const swap=(a:number,b:number)=>{const next=[...records];[next[a],next[b]]=[next[b],next[a]];change(next);};
 return <div className="careers-stack">{records.map((record,index)=><fieldset key={index}>
  <legend>{label} {index+1}</legend><div className="careers-grid">{entries.map(([key,name])=>key==='current'?
   <label key={key}><input type="checkbox" checked={Boolean(record[key])} onChange={e=>change(records.map((r,i)=>i===index?{...r,[key]:e.target.checked}:r))}/> {name}</label>:
   <Field key={key} label={name} value={String(record[key]??'')} change={v=>change(records.map((r,i)=>i===index?{...r,[key]:v}:r))}
    options={key==='qualification'?qualifications:key==='type'?employmentTypes:undefined}
    multiline={['achievements','responsibilities','description'].includes(key)} max={1600}/>)}</div>
  <div className="careers-actions"><button type="button" className="btn" onClick={()=>swap(index,index-1)} disabled={!index}>Move up</button>
   <button type="button" className="btn" onClick={()=>swap(index,index+1)} disabled={index===records.length-1}>Move down</button>
   <button type="button" className="btn" onClick={()=>change(records.filter((_,i)=>i!==index))}>Remove</button></div>
 </fieldset>)}
 <button type="button" className="btn" disabled={records.length>=limit} onClick={()=>change([...records,Object.fromEntries(entries.map(([key])=>[key,key==='current'?false:'']))])}>Add {label.toLowerCase()}</button></div>;
}
function ProfileDetails({profile,change,detailsOpen}:{profile:CareerProfile;change:(value:CareerProfile)=>void;detailsOpen:boolean}){
 const field=(key:'email'|'phone'|'region'|'city'|'linkedin'|'portfolio'|'background'|'objectives'|'industry',label:string,max=180,multiline=false)=>
  <Field key={key} label={label} value={profile[key]} change={value=>change({...profile,[key]:value})} max={max} multiline={multiline}/>;
 return <details className="careers-disclosure" open={detailsOpen||undefined}>
  <summary>Additional CV and matching information</summary>
  <div className="careers-stack">
   <div className="careers-grid">
    {field('email','Professional email (optional)',254)}{field('phone','Phone with country code (optional)',30)}
    {field('region','State or region')}{field('city','City')}{field('linkedin','LinkedIn URL',500)}
    {field('portfolio','Portfolio URL',500)}{field('industry','Industry')}
    <Field label="Years of relevant experience" type="number" value={String(profile.years)} change={value=>change({...profile,years:Number(value)})}/>
    {field('background','Professional summary',1600,true)}{field('objectives','Career objectives',1600,true)}
   </div>
   {(Object.keys(schemas) as Records[]).map(kind=><Repeat key={kind} kind={kind} records={profile[kind]} change={values=>change({...profile,[kind]:values})}/>)}
   <div className="careers-grid">
    {(['professionalSkills','softSkills','tools','awards','accomplishments'] as const).map(key=><Tags key={key}
     label={{professionalSkills:'Professional skills',softSkills:'Soft skills',tools:'Tools',awards:'Awards',accomplishments:'Accomplishments'}[key]}
     value={profile[key]} change={values=>change({...profile,[key]:values})}/>)}
   </div>
   <PreferenceFields data={profile.preferences} change={preferences=>change({...profile,preferences})}/>
  </div>
 </details>;
}

export function ProfileForm({profile,step,setStep,change,saveDraft,finish,fee,balance,busy,importControls,editing,detailsOpen}:{profile:CareerProfile;step:number;setStep:(step:number)=>void;change:(value:CareerProfile)=>void;saveDraft:()=>void;finish:()=>void;fee:number;balance:string;busy:boolean;importControls:ReactNode;editing:boolean;detailsOpen:boolean}){
 const [validation,setValidation]=useState('');
 const set=<K extends keyof CareerProfile>(key:K,value:CareerProfile[K])=>change({...profile,[key]:value});
 const pref=<K extends keyof Preferences>(key:K,value:Preferences[K])=>set('preferences',{...profile.preferences,[key]:value});
 const education=profile.education[0];
 const educationField=(key:'qualification'|'field',value:string)=>set('education',[
  {...(education??{qualification:'',institution:'',field:'',start:'',end:'',graduationYear:'',current:false,achievements:''}),[key]:value},
  ...profile.education.slice(1),
 ]);
 const selectedArrangement=profile.preferences.arrangements.length===1?profile.preferences.arrangements[0]:'any';
 const selectedType=profile.preferences.types.length===1?profile.preferences.types[0]:'any';
 const countryNeeded=requiresCareerCountry(profile);
 const valid=registeredProfile.safeParse(profile);
 const heading=useId();
 const go=(next:number)=>{
  setValidation('');
  setStep(next);
  requestAnimationFrame(()=>document.getElementById(heading)?.focus());
 };
 const submit=(event:FormEvent)=>{
  event.preventDefault();
  if(step===0&&!(profile.name.trim()&&profile.title.trim()&&profile.level)){setValidation('Enter your name, professional title and experience level.');return;}
  if(step===2&&countryNeeded&&!/^[A-Z]{2}$/.test(profile.country)){setValidation('Enter a two-letter country code for local or hybrid work.');return;}
  if(step<3){go(step+1);return;}
  if(!valid.success){setValidation(valid.error.issues[0]?.message||'Review the profile fields.');return;}
  finish();
 };
 return <section className="card careers-panel careers-form">
  <div className="careers-heading"><h2 id={heading} tabIndex={-1}>{editing?'Edit Career Profile':'Create your Career Profile'}</h2><span>Step {step+1} of {fields.length}</span></div>
  <progress max={fields.length} value={step+1} aria-label="Profile progress"/>
  <h3>{fields[step]}</h3>
  {step===0&&importControls}
  <form className="careers-stack" onSubmit={submit}>
   {step===0&&<div className="careers-grid">
    <Field label="Full name" value={profile.name} change={value=>set('name',value)} required/>
    <Field label="Profession or desired job title" value={profile.title} change={value=>set('title',value)} required/>
    <Field label="Experience level" value={profile.level} change={value=>set('level',value as CareerProfile['level'])} options={careerLevels} required/>
    <Tags label="Skills (optional, comma separated)" value={profile.skills} change={value=>set('skills',value)}/>
   </div>}
   {step===1&&<div className="careers-stack">
    <div className="careers-grid">
     <Field label="Highest qualification (optional)" value={education?.qualification||''} options={qualifications} change={value=>educationField('qualification',value)}/>
     <Field label="Field of study (optional)" value={education?.field||''} change={value=>educationField('field',value)}/>
    </div>
    <details className="careers-disclosure"><summary>Certifications and previous work (optional)</summary>
     <Repeat kind="certifications" records={profile.certifications} change={value=>set('certifications',value as CareerProfile['certifications'])}/>
     <Repeat kind="experience" records={profile.experience} change={value=>set('experience',value as CareerProfile['experience'])}/>
    </details>
   </div>}
   {step===2&&<div className="careers-grid">
    <label className="field">Work arrangement<select className="input" value={selectedArrangement} onChange={event=>{
     const value=event.target.value;
     pref('arrangements',value==='any'?[...arrangements]:[value as Preferences['arrangements'][number]]);
    }}><option value="any">Any</option><option value="on-site">Local</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option></select></label>
    <Field label="Employment type" value={selectedType} options={['any',...employmentTypes]} change={value=>pref('types',!value||value==='any'?[]:[value as Preferences['types'][number]])}/>
    <Field label={countryNeeded?'Country code (e.g. NG)':'Country code (optional, e.g. NG)'} value={profile.country} change={value=>set('country',value.toUpperCase())} max={2} required={countryNeeded}/>
    <Tags label="Preferred job locations (optional)" value={profile.preferences.cities} change={value=>pref('cities',value)}/>
   </div>}
   {step===3&&<>
    <dl className="careers-review-summary">
     <div><dt>Name</dt><dd>{profile.name}</dd></div><div><dt>Profession</dt><dd>{profile.title}</dd></div>
     <div><dt>Experience</dt><dd>{profile.level}</dd></div>
     {profile.skills.length>0&&<div><dt>Skills</dt><dd>{profile.skills.join(', ')}</dd></div>}
     {education?.qualification&&<div><dt>Qualification</dt><dd>{education.qualification}</dd></div>}
     {profile.country&&<div><dt>Country</dt><dd>{profile.country}</dd></div>}
     <div><dt>Work arrangement</dt><dd>{selectedArrangement==='on-site'?'Local':selectedArrangement}</dd></div>
     <div><dt>Employment type</dt><dd>{selectedType}</dd></div>
    </dl>
    {editing&&<ProfileDetails profile={profile} change={change} detailsOpen={detailsOpen}/>}
    <p role="status">{fee?`${fee} Diamonds on successful registration`:'Free to save'} · {balance} Diamonds available</p>
    {Number(balance)<fee&&<p role="alert">You do not have enough available Diamonds to register.</p>}
   </>}
   {validation&&<p className="error" role="alert">{validation}</p>}
   <div className="careers-actions careers-form-actions">
    {step>0&&<button className="btn" type="button" disabled={busy} onClick={()=>go(step-1)}>Back</button>}
    <button className="btn" type="button" disabled={busy} onClick={saveDraft}>Save draft</button>
    <button className="btn btn-primary" type="submit" disabled={busy||step===3&&Number(balance)<fee}>{busy?'Saving…':step<3?'Continue':editing?'Save profile':'Register profile'}</button>
   </div>
  </form>
 </section>;
}
