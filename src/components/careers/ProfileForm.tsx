'use client';
import {useState,type ReactNode} from 'react';
import {careerLevels,qualifications,arrangements,employmentTypes,registeredProfile,type CareerProfile,type Preferences} from '@/lib/careers/schema';

const split=(value:string)=>value.split(',').map(x=>x.trim()).filter(Boolean);
const fields=['Personal information','Career background','Work experience','Education and qualifications','Skills and achievements','Employment preferences','Review and confirm'];
type FieldProps={label:string;value:string;change:(value:string)=>void;type?:string;max?:number;multiline?:boolean;options?:readonly string[];required?:boolean;disabled?:boolean};
export function Field({label,value,change,type='text',max=180,multiline=false,options,required,disabled}:FieldProps){
 return <label className="field">{label}{options?<select className="input" value={value} onChange={e=>change(e.target.value)} required={required} disabled={disabled}>
  <option value="">Choose…</option>{options.map(x=><option key={x}>{x}</option>)}</select>:multiline?
  <textarea className="input" rows={3} maxLength={max} value={value} onChange={e=>change(e.target.value)} required={required} disabled={disabled}/>:
  <input className="input" type={type} maxLength={max} value={value} onChange={e=>change(e.target.value)} required={required} disabled={disabled}/>}</label>;
}
function Tags({label,value,change,uppercase=false}:{label:string;value:string[];change:(value:string[])=>void;uppercase?:boolean}){
 const [draft,setDraft]=useState('');
 const add=()=>{change([...new Set([...value,...split(uppercase?draft.toUpperCase():draft)])].slice(0,30));setDraft('');};
 return <div><Field label={label} value={draft} change={setDraft} max={260}/>
  <button type="button" className="btn" onClick={add} disabled={!draft.trim()}>Add</button>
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
function values(value:unknown):ReactNode{
 if(Array.isArray(value))return value.length?<ul>{value.map((v,i)=><li key={i}>{values(v)}</li>)}</ul>:null;
 if(value&&typeof value==='object')return <dl>{Object.entries(value).filter(([,v])=>v!==''&&!(Array.isArray(v)&&!v.length)).map(([k,v])=><div key={k}><dt>{k.replace(/[A-Z]/g,m=>' '+m.toLowerCase())}</dt><dd>{values(v)}</dd></div>)}</dl>;
 return typeof value==='boolean'?(value?'Yes':'No'):String(value??'');
}
export function ProfileForm({profile,step,setStep,change,saveDraft,finish,fee,balance,busy,importControls}:{profile:CareerProfile;step:number;setStep:(step:number)=>void;change:(value:CareerProfile)=>void;saveDraft:(step:number)=>void;finish:()=>void;fee:number;balance:string;busy:boolean;importControls:ReactNode}){
 const [confirmed,setConfirmed]=useState(false);
 const set=<K extends keyof CareerProfile>(key:K,value:CareerProfile[K])=>change({...profile,[key]:value});
 const field=(key:keyof CareerProfile,label:string,max=180,multiline=false,options?:readonly string[])=><Field key={key} label={label} value={String(profile[key])} change={v=>change({...profile,[key]:key==='country'?v.toUpperCase():v})} max={max} multiline={multiline} options={options}/>;
 const repeat=(kind:Records)=><Repeat kind={kind} records={profile[kind]} change={v=>change({...profile,[kind]:v})}/>;
 const tags=(key:'skills'|'professionalSkills'|'softSkills'|'tools'|'awards'|'accomplishments',label:string)=><Tags label={label} value={profile[key]} change={v=>set(key,v)}/>;
 const check=registeredProfile.safeParse(profile);
 return <section className="card careers-panel">
  <div className="careers-heading"><h2>{fields[step]}</h2><span>Step {step+1} of {fields.length}</span></div>
  <progress max={fields.length} value={step+1} aria-label="Profile progress"/>
  {step===0&&<>{importControls}<div className="careers-grid">{field('name','Full name')}{field('title','Professional title')}{field('email','Professional email',254)}{field('phone','Phone with country code (optional)',30)}{field('country','Country code (e.g. NG)',2)}{field('region','State or region')}{field('city','City')}{field('linkedin','LinkedIn URL (optional)',500)}{field('portfolio','Portfolio URL (optional)',500)}</div></>}
  {step===1&&<div className="careers-grid">{field('level','Career level',180,false,careerLevels)}{field('industry','Industry')}<Field type="number" label="Years of relevant experience" value={String(profile.years)} change={v=>set('years',Number(v))}/>{field('background','Professional background',1600,true)}{field('objectives','Career objectives',1600,true)}</div>}
  {step===2&&<><p>No formal work experience? Add internships, freelance work, volunteering, apprenticeships or projects, or continue with this step empty.</p>{repeat('experience')}</>}
  {step===3&&<div className="careers-stack">{repeat('education')}{repeat('certifications')}</div>}
  {step===4&&<div className="careers-stack"><div className="careers-grid">{tags('skills','Technical skills')}{tags('professionalSkills','Professional skills')}{tags('softSkills','Soft skills')}{tags('tools','Software and tools')}{tags('awards','Awards')}{tags('accomplishments','Accomplishments')}</div>{repeat('languages')}{repeat('projects')}</div>}
  {step===5&&<PreferenceFields data={profile.preferences} change={v=>set('preferences',v)}/>}
  {step===6&&<><div className="careers-actions">{fields.slice(0,-1).map((label,i)=><button key={label} type="button" className="btn" onClick={()=>{setConfirmed(false);setStep(i);}}>{label}</button>)}</div>
   <div className="careers-review">{values(profile)}</div>
   <p>{fee?fee+' Diamonds to register':'Free to save'} · {balance} Diamonds available</p>
   {!check.success&&<p className="help">{check.error.issues[0]?.message}</p>}
   <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed my information and confirm {fee?'the registration charge':'these changes'}.</label>
  </>}
  <div className="careers-actions">
   {step>0&&<button className="btn" type="button" disabled={busy} onClick={()=>{setConfirmed(false);setStep(step-1);}}>Back</button>}
   <button className="btn" type="button" disabled={busy} onClick={()=>saveDraft(step)}>Save draft</button>
   {step<6?<button className="btn btn-primary" type="button" disabled={busy} onClick={()=>saveDraft(step+1)}>Continue</button>:
    <button className="btn btn-primary" type="button" disabled={busy||!confirmed||!check.success||Number(balance)<fee} onClick={finish}>{fee?'Register profile':'Save profile'}</button>}
  </div>
 </section>;
}
