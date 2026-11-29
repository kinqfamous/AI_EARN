'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { engagementMessages, type BlogModerationSettings, type ModerationPage, type ModerationRow } from '@/lib/blog/engagement';
import { getAccessToken } from '@/lib/supabase/auth';
import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';

const initialFilters={q:'',article:'',user:'',status:''};
const statusLabel:Record<string,string>={approved:'Approved',pending:'Pending',rejected:'Rejected',hidden:'Hidden',deleted:'Deleted',reported:'Reported'};
type AdminAction='approve'|'reject'|'hide'|'restore'|'delete'|'dismiss_reports'|'restrict'|'unrestrict'|'reply';
type PendingAction={action:AdminAction;row:ModerationRow};
const actionLabel:Record<AdminAction,string>={
  approve:'Approve',reject:'Reject',hide:'Hide',restore:'Restore',delete:'Delete',
  dismiss_reports:'Dismiss reports',restrict:'Restrict commenting',unrestrict:'Remove restriction',reply:'Official reply',
};

async function request<T>(query='',body?:object,signal?:AbortSignal){
 const response=await fetch('/api/admin/blog/moderation'+query,{
  cache:'no-store',signal:deadlineSignal(body?REQUEST_DEADLINES.browserMutation:REQUEST_DEADLINES.browserRead,signal),
  headers:{Authorization:'Bearer '+(getAccessToken()??''),...(body?{'Content-Type':'application/json'}:{})},
  ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
 });
 const result=await response.json();
 if(!response.ok)throw new Error(engagementMessages[result.code]??'Blog moderation is temporarily unavailable.');
 return result as T;
}

export function BlogModeration({section='all'}:{section?:'settings'|'comments'|'all'}){
 const [filters,setFilters]=useState(initialFilters);
 const [data,setData]=useState<ModerationPage|null>(null);
 const [settings,setSettings]=useState<BlogModerationSettings|null>(null);
 const [page,setPage]=useState(0);
 const [pending,setPending]=useState<PendingAction|null>(null);
 const [reason,setReason]=useState('');
 const [restrictedUsername,setRestrictedUsername]=useState('');
 const [restrictionReason,setRestrictionReason]=useState('');
 const [restrictionAction,setRestrictionAction]=useState<'restrict'|'unrestrict'>('restrict');
 const [body,setBody]=useState('');
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const mutation=useRef(false);
 const previous=useRef<AbortController|null>(null);

 const load=useCallback(async(number:number,input:typeof initialFilters)=>{
  previous.current?.abort();
  const controller=new AbortController();
  previous.current=controller;
  setLoading(true);
  setError('');
  try{
   const params=new URLSearchParams({page:String(number),...(section==='settings'?{section:'read_settings'}:{})});
   for(const [key,value] of Object.entries(input))if(value.trim())params.set(key,value.trim());
   const result=await request<ModerationPage>('?'+params,undefined,controller.signal);
   if(controller.signal.aborted)return;
   setData(result);setSettings(result.settings);setPage(number);
  }catch(cause){if(!controller.signal.aborted)setError((cause as Error).message);}
  finally{if(!controller.signal.aborted)setLoading(false);}
 },[section]);

 useEffect(()=>{void load(0,initialFilters);return ()=>previous.current?.abort();},[load]);

 async function save(payload:object,auditReason=reason){
  if(mutation.current)return;
  mutation.current=true;
  setBusy(true);setError('');setNotice('');
  try{
   await request('',{...payload,reason:auditReason});
   setPending(null);setBody('');setReason('');setNotice('Moderation changes saved.');
   setRestrictedUsername('');setRestrictionReason('');
   await load(page,filters);
  }catch(cause){setError((cause as Error).message);}
  finally{mutation.current=false;setBusy(false);}
 }
 function start(action:AdminAction,row:ModerationRow){
  setPending({action,row});setBody('');setReason('');setNotice('');
 }
 function filterBy(key:'article'|'user',id:string){
  const next={...filters,[key]:id};
  setFilters(next);void load(0,next);
 }

 const controls=(entry:ModerationRow)=>{
  const actions:AdminAction[]=[];
  if(entry.status==='pending')actions.push('approve','reject');
  if(entry.status==='rejected')actions.push('approve');
  if(entry.status==='approved')actions.push('hide');
  if(entry.status==='approved'&&!entry.parent_id)actions.push('reply');
  if(entry.status==='hidden')actions.push('restore');
  if(entry.reports.length)actions.push('dismiss_reports');
  if(entry.status!=='deleted')actions.push('delete');
  actions.push(entry.restricted?'unrestrict':'restrict');
  return actions;
 };

 return <div className="management-user-list">
  {error&&<p role="alert">{error}</p>}
  {notice&&<p role="status">{notice}</p>}
  {loading&&!data&&<p role="status">Loading blog moderation…</p>}
  {error&&!data&&!loading&&<button className="btn" type="button" onClick={()=>void load(0,filters)}>Retry</button>}
  {section!=='comments'&&settings&&<section className="card">
   <h2>Blog settings</h2>
   <form onSubmit={event=>{event.preventDefault();void save({action:'settings',...settings});}}>
    <label className="field">Comment moderation
     <select className="input" value={settings.moderation} onChange={event=>setSettings({...settings,moderation:event.target.value==='automatic'?'automatic':'manual'})}>
      <option value="manual">Manual approval</option><option value="automatic">Publish automatically</option>
     </select>
    </label>
    <label><input type="checkbox" checked={settings.likes_enabled} onChange={event=>setSettings({...settings,likes_enabled:event.target.checked})}/> Allow article likes</label>
    <label><input type="checkbox" checked={settings.comments_enabled} onChange={event=>setSettings({...settings,comments_enabled:event.target.checked})}/> Allow new comments and replies</label>
    <label className="field">Audit reason<input className="input" value={pending?'':reason} disabled={Boolean(pending)} onChange={event=>setReason(event.target.value)} required minLength={8} maxLength={250}/></label>
    <button className="btn btn-primary" type="submit" disabled={busy||Boolean(pending)||reason.trim().length<8}>Save blog settings</button>
   </form>
  </section>}
  {section!=='settings'&&<section className="card">
   <h2>Comments</h2>
   <form className="admin-search" onSubmit={event=>{event.preventDefault();void load(0,filters);}}>
    <label className="field">Search comments, usernames, or articles<input className="input" value={filters.q} maxLength={120} onChange={event=>setFilters({...filters,q:event.target.value})}/></label>
    <label className="field">Status<select className="input" value={filters.status} onChange={event=>setFilters({...filters,status:event.target.value})}>
     <option value="">All statuses</option>{Object.entries(statusLabel).map(([key,label])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    <label className="field">Article ID<input className="input" value={filters.article} maxLength={36} onChange={event=>setFilters({...filters,article:event.target.value})}/></label>
    <label className="field">User ID<input className="input" value={filters.user} maxLength={36} onChange={event=>setFilters({...filters,user:event.target.value})}/></label>
    <button className="btn btn-primary" disabled={loading}>Search</button>
    <button className="btn" type="button" onClick={()=>{setFilters(initialFilters);void load(0,initialFilters);}}>Clear filters</button>
   </form>
   <details><summary>Manage a user’s comment restriction</summary>
    <form onSubmit={event=>{event.preventDefault();void save({action:restrictionAction,username:restrictedUsername},restrictionReason);}}>
     <label className="field">Username<input className="input" value={restrictedUsername} required minLength={3} maxLength={20}
      onChange={event=>setRestrictedUsername(event.target.value)}/></label>
     <label className="field">Action<select className="input" value={restrictionAction}
      onChange={event=>setRestrictionAction(event.target.value==='unrestrict'?'unrestrict':'restrict')}>
      <option value="restrict">Restrict commenting</option><option value="unrestrict">Remove restriction</option>
     </select></label>
     <label className="field">Audit reason<input className="input" value={restrictionReason} required minLength={8} maxLength={250}
      onChange={event=>setRestrictionReason(event.target.value)}/></label>
     <button className="btn" disabled={busy||Boolean(pending)}>Save restriction</button>
    </form>
   </details>
  </section>}
  {section!=='settings'&&data&&<div className="management-user-list">
   {!data.rows.length&&!loading&&<p>No matching comments.</p>}
   {pending&&<form className="card" onSubmit={event=>{
    event.preventDefault();
    const {action,row}=pending;
    void save(action==='restrict'||action==='unrestrict'?{action,userId:row.user_id}:
      action==='reply'?{action,commentId:row.id,body}:{action,commentId:row.id});
   }}>
    <h3>{actionLabel[pending.action]}</h3>
    <p>{pending.row.username?'@'+pending.row.username:'Member'} · {pending.row.article}</p>
    {pending.action==='delete'&&<p>Deleting removes this comment and its replies from public view.</p>}
    {pending.action==='reply'&&<label className="field">Official reply<textarea className="input" value={body} onChange={event=>setBody(event.target.value)} required minLength={2} maxLength={2500}/></label>}
    <label className="field">Audit reason<input className="input" value={reason} onChange={event=>setReason(event.target.value)} required minLength={8} maxLength={250}/></label>
    <div className="admin-actions"><button className="btn btn-primary" disabled={busy||reason.trim().length<8}>Confirm {actionLabel[pending.action].toLowerCase()}</button>
     <button className="btn" type="button" onClick={()=>{setPending(null);setReason('');}}>Cancel</button></div>
   </form>}
   {data.rows.map(entry=><article className="card management-user" key={entry.id}>
    <div className="management-user-head"><div><strong>{entry.username?'@'+entry.username:'Member'}</strong>
     <span>{entry.article} · <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time></span></div>
     <span className="status">{statusLabel[entry.status]}</span>
    </div>
    {(entry.official||entry.restricted)&&<p>{[entry.official?'Official AI EARN reply':'',entry.restricted?'User restricted from commenting':''].filter(Boolean).join(' · ')}</p>}
    {entry.body&&<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{entry.body}</p>}
    {entry.reports.length>0&&<details><summary>Open reports</summary><ul>{entry.reports.map((note,index)=><li key={index}>{note}</li>)}</ul></details>}
    <div className="admin-actions">
     {controls(entry).map(action=><button key={action} type="button" className="btn" disabled={busy} onClick={()=>start(action,entry)}>{actionLabel[action]}</button>)}
     <button type="button" className="btn" disabled={loading} onClick={()=>filterBy('article',entry.article_id)}>Filter this article</button>
     <button type="button" className="btn" disabled={loading} onClick={()=>filterBy('user',entry.user_id)}>Filter this user</button>
    </div>
   </article>)}
   <div className="admin-actions"><button className="btn" type="button" disabled={page===0||loading} onClick={()=>void load(page-1,filters)}>Previous</button>
    <span>Page {page+1}</span><button className="btn" type="button" disabled={!data.hasMore||loading} onClick={()=>void load(page+1,filters)}>Next</button></div>
  </div>}
 </div>;
}
