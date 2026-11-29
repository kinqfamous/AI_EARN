'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getAccessToken } from '@/lib/supabase/auth';
import { slugifyBlogTitle, type Taxonomy } from '@/lib/blog/schema';
import { ArticleManagement } from './ArticleManagement';
import { BlogModeration } from './BlogModeration';
import { PrivateBlogImage } from './PrivateBlogImage';
import { blogAdminRequest, writeBlog } from './blog-admin-client';

const sections=['Overview','Articles','Categories and Tags','Media','Comments','Newsletter Subscribers','Blog Settings'] as const;
type Section=typeof sections[number];
type Stats=Record<string,number>;
type Subscriber={email:string;status:string;source:string;subscribed_at:string|null;verified:boolean;registered:boolean;topics:string[]};
type Subscribers={subscribers:Subscriber[];stats:Stats;page:number;hasMore:boolean};
const subscriberPath='/api/admin/blog-newsletter';
const message=(cause:unknown)=>cause instanceof Error?cause.message:'The request failed.';
const dateLabel=(value:string|null)=>value?new Date(value).toLocaleString():'—';
const activeStates=['active','pending','unsubscribed','suppressed'] as const;
const topicLabels:Record<string,string>={blog:'Blog and educational content',updates:'Product updates',offers:'Promotions and offers'};

function Metrics({data,labels}:{data:Stats;labels:[string,string][]}){
  return <dl className="blog-metrics">{labels.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{data[key]??0}</dd></div>)}</dl>;
}

export function BlogAdmin(){
  const [section,setSection]=useState<Section>('Overview');
  const [articlesOpened,setArticlesOpened]=useState(false);
  return <div className="blog-admin">
    <nav className="blog-admin-tabs" aria-label="Blog management">
      {sections.map(item=><button type="button" className="btn" key={item} aria-pressed={section===item} onClick={()=>{
        if(item==='Articles')setArticlesOpened(true);
        setSection(item);
      }}>{item}</button>)}
    </nav>
    {section==='Overview'&&<Overview/>}
    {articlesOpened&&<div hidden={section!=='Articles'}><ArticleManagement active={section==='Articles'}/></div>}
    {section==='Categories and Tags'&&<TaxonomyPanel/>}
    {section==='Media'&&<MediaPanel/>}
    {section==='Comments'&&<BlogModeration section="comments"/>}
    {section==='Newsletter Subscribers'&&<SubscribersPanel/>}
    {section==='Blog Settings'&&<BlogModeration section="settings"/>}
  </div>;
}

function Overview(){
  const [data,setData]=useState<Stats|null>(null);
  const [newsletter,setNewsletter]=useState<Stats|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    const fail=(cause:unknown)=>{if(!controller.signal.aborted)setError(message(cause));};
    blogAdminRequest<Stats>('/api/admin/blog?section=overview',{signal:controller.signal}).then(setData).catch(fail);
    blogAdminRequest<Subscribers>(subscriberPath,{signal:controller.signal}).then(result=>setNewsletter(result.stats)).catch(fail);
    return ()=>controller.abort();
  },[]);
  return <section className="card"><h2>Overview</h2>
    {error&&<p className="error" role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Loading publishing and engagement metrics…</p>}
    {data&&<Metrics data={data} labels={[
      ['total','Total articles'],['published','Published'],['draft','Drafts'],['scheduled','Scheduled'],['archived','Archived'],
      ['likes','Total likes'],['comments','Approved comments'],['pending','Pending comments'],['reported','Reported comments'],
    ]}/>}
    {newsletter&&<Metrics data={newsletter} labels={[['active','Active subscribers'],['pending','Pending subscriptions'],['unsubscribed','Unsubscribed recipients']]}/>}
    <Link href="/blog">Open public blog</Link>
  </section>;
}
type Kind='category'|'tag';
const emptyTaxonomy={id:'',name:'',slug:'',description:'',archived:false};
function TaxonomyPanel(){
  const [data,setData]=useState<{categories:Taxonomy[];tags:Taxonomy[]}|null>(null);
  const [kind,setKind]=useState<Kind>('category');
  const [input,setInput]=useState<Taxonomy>(emptyTaxonomy);
  const [autoSlug,setAutoSlug]=useState(true);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    blogAdminRequest<typeof data>('/api/admin/blog?section=taxonomy',{signal:controller.signal})
      .then(setData).catch(cause=>{if(!controller.signal.aborted)setError(message(cause));});
    return ()=>controller.abort();
  },[reload]);
  function edit(value:Taxonomy=emptyTaxonomy){setInput(value);setAutoSlug(!value.id);setError('');}
  async function save(){
    if(busy)return;
    setBusy(true);setError('');
    try{
      await writeBlog({action:'taxonomy',kind,...input,id:input.id||undefined});
      edit();setReload(value=>value+1);
    }catch(cause){setError(message(cause));}finally{setBusy(false);}
  }
  async function remove(item:Taxonomy){
    if(busy||!window.confirm('Permanently remove this unused ' + kind + '?'))return;
    setBusy(true);setError('');
    try{
      await writeBlog({action:'deleteTaxonomy',kind,id:item.id,confirmed:true});
      edit();setReload(value=>value+1);
    }catch(cause){setError(message(cause));}finally{setBusy(false);}
  }
  const items=(kind==='category'?data?.categories:data?.tags)??[];
  return <section className="card blog-admin-form"><h2>Categories and Tags</h2>
    <div className="blog-admin-actions"><button type="button" className="btn" aria-pressed={kind==='category'} onClick={()=>{setKind('category');edit();}}>Categories</button>
      <button type="button" className="btn" aria-pressed={kind==='tag'} onClick={()=>{setKind('tag');edit();}}>Tags</button></div>
    <form className="blog-admin-form" onSubmit={event=>{event.preventDefault();void save();}}>
      <h3>{input.id?'Edit':'Create'} {kind}</h3>
      <div className="blog-admin-fields">
        <label>Name<input required maxLength={100} value={input.name} disabled={busy} onChange={event=>{
          const name=event.target.value;setInput(value=>({...value,name,...(autoSlug?{slug:slugifyBlogTitle(name)}:{})}));
        }}/></label>
        <label>Slug<input required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={96} value={input.slug} disabled={busy} onChange={event=>{setAutoSlug(false);setInput(value=>({...value,slug:event.target.value}));}}/></label>
      </div>
      <label>Description<textarea value={input.description} maxLength={400} rows={2} disabled={busy} onChange={event=>setInput(value=>({...value,description:event.target.value}))}/></label>
      {input.id&&<div className="blog-toggles"><label><input type="checkbox" checked={input.archived} disabled={busy}
        onChange={event=>setInput(value=>({...value,archived:event.target.checked}))}/>Archived</label></div>}
      <div className="blog-admin-actions"><button type="submit" className="btn btn-primary" disabled={busy}>Save {kind}</button>
        {input.id&&<button type="button" className="btn" onClick={()=>edit()}>Cancel edit</button>}</div>
    </form>
    {error&&<p className="error" role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Loading categories and tags…</p>}
    {data&&items.length===0&&<p>No {kind==='category'?'categories':'tags'} yet.</p>}
    {items.map(item=><div className="blog-taxonomy-item" key={item.id}>
      <strong>{item.name}</strong><p>{item.slug}{item.archived?' · Archived':''}</p>{item.description&&<p>{item.description}</p>}
      <div className="blog-admin-actions"><button type="button" className="btn" disabled={busy} onClick={()=>edit(item)}>Edit</button>
        <button type="button" className="btn" disabled={busy} onClick={()=>void remove(item)}>Delete if unused</button></div>
    </div>)}
  </section>;
}
type Media={id:string;mime:string;width:number;height:number;state:string;created_at:string;referenced:boolean};
function MediaPanel(){
  const [data,setData]=useState<Media[]|null>(null);
  const [preview,setPreview]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  const [busy,setBusy]=useState(false);
  const [page,setPage]=useState(1);
  const [orphaned,setOrphaned]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    blogAdminRequest<Media[]>(`/api/admin/blog/media?page=${page}${orphaned?'&orphaned=1':''}`,{signal:controller.signal}).then(setData)
      .catch(cause=>{if(!controller.signal.aborted)setError(message(cause));});
    return ()=>controller.abort();
  },[reload,page,orphaned]);
  async function remove(media:Media){
    if(busy||!window.confirm('Delete this unreferenced blog image?'))return;
    setBusy(true);setError('');
    try{await blogAdminRequest('/api/admin/blog/media?id='+media.id,{method:'DELETE'});setReload(value=>value+1);}
    catch(cause){setError(message(cause));}finally{setBusy(false);}
  }
  return <section className="card"><h2>Media</h2>
    <p className="help">Upload images while editing an article. Remove unused images here.</p>
    <label className="checkrow"><input type="checkbox" checked={orphaned} onChange={event=>{setPage(1);setOrphaned(event.target.checked);}}/> Unused images only</label>
    {error&&<p className="error" role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Loading blog images…</p>}
    {data?.length===0&&<p>No images uploaded.</p>}
    {data?.map(media=><div className="blog-taxonomy-item" key={media.id}>
      <p>{media.width} × {media.height} · {media.referenced?'In use':media.state} · {dateLabel(media.created_at)}</p>
      <div className="blog-admin-actions"><button type="button" className="btn" onClick={()=>setPreview(value=>value===media.id?null:media.id)}>{preview===media.id?'Hide preview':'Preview'}</button>
        {!media.referenced&&<button type="button" className="btn" disabled={busy} onClick={()=>void remove(media)}>Delete</button>}</div>
      {preview===media.id&&<PrivateBlogImage id={media.id} alt="Uploaded blog media" width={media.width} height={media.height}/>}
    </div>)}
    {data&&(page>1||data.length===75)&&<div className="blog-admin-actions">
      <button type="button" className="btn" disabled={page<=1} onClick={()=>setPage(value=>value-1)}>Previous page</button><span>Page {page}</span>
      <button type="button" className="btn" disabled={data.length<75} onClick={()=>setPage(value=>value+1)}>Next page</button>
    </div>}
  </section>;
}

function SubscribersPanel(){
  const [data,setData]=useState<Subscribers|null>(null);
  const [search,setSearch]=useState('');
  const [query,setQuery]=useState('');
  const [status,setStatus]=useState('');
  const [page,setPage]=useState(1);
  const [refresh,setRefresh]=useState(0);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    blogAdminRequest<Subscribers>(`${subscriberPath}?q=${encodeURIComponent(query)}&status=${status}&page=${page}`,{signal:controller.signal})
      .then(setData).catch(cause=>{if(!controller.signal.aborted)setError(message(cause));});
    return ()=>controller.abort();
  },[query,status,page,refresh]);
  async function suppress(email:string){
    const reason=window.prompt('Enter an audit reason for suppressing marketing delivery to this address.');
    if(!reason||reason.trim().length<8||busy)return;
    setBusy(true);setNotice('');setError('');
    try{
      await blogAdminRequest(subscriberPath,{method:'POST',body:JSON.stringify({action:'suppress',email,reason})});
      setNotice('Recipient suppressed.');setRefresh(value=>value+1);
    }catch(cause){setError(message(cause));}finally{setBusy(false);}
  }
  async function exportCsv(){
    if(busy)return;
    const token=getAccessToken();
    if(!token){setError('Sign in again to continue.');return;}
    setBusy(true);setError('');setNotice('Preparing subscriber export…');
    try{
      const chunks:Blob[]=[];
      let cursor='';
      do {
        const response=await fetch(subscriberPath,{method:'POST',
          headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},cache:'no-store',
          body:JSON.stringify({action:'export',cursor}),signal:AbortSignal.timeout(15000)});
        if(!response.ok)throw new Error('The subscriber export is unavailable.');
        chunks.push(await response.blob());
        const next=response.headers.get('X-Newsletter-Next')||'';
        if(next&&next===cursor)throw new Error('The subscriber export could not advance.');
        cursor=next;
      } while(cursor);
      const url=URL.createObjectURL(new Blob(chunks,{type:'text/csv;charset=utf-8'}));
      try {
        const link=document.createElement('a');link.href=url;link.download='aiearn-newsletter-subscribers.csv';link.click();
      } finally { window.setTimeout(()=>URL.revokeObjectURL(url),1000); }
      setNotice('Consenting subscriber export downloaded.');
    }catch(cause){setNotice('');setError(message(cause));}finally{setBusy(false);}
  }
  return <section className="card blog-admin-form"><h2>Newsletter Subscribers</h2>
    <div className="blog-admin-actions"><Link href="/admin/email">Email campaigns and delivery statistics</Link>
      <button type="button" className="btn" disabled={busy} onClick={()=>void exportCsv()}>Export active subscribers</button></div>
    {data&&<Metrics data={data.stats} labels={([
      ['total','Total subscribers'],['active','Active'],['pending','Pending verification'],['unsubscribed','Unsubscribed'],['suppressed','Suppressed'],['registered','Registered'],['guest','Guests'],
    ])}/>}
    <form className="blog-admin-actions" onSubmit={event=>{event.preventDefault();setError('');setQuery(search.trim());setPage(1);setRefresh(value=>value+1);}}>
      <label>Search email<input type="search" value={search} maxLength={254} onChange={event=>setSearch(event.target.value)}/></label>
      <label>Filter by status<select value={status} onChange={event=>{setStatus(event.target.value);setPage(1);}}>
        <option value="">All statuses</option>{activeStates.map(state=><option key={state} value={state}>{state}</option>)}</select></label>
      <button type="submit" className="btn">Search</button></form>
    {notice&&<p role="status">{notice}</p>}{error&&<p className="error" role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Loading subscribers…</p>}
    {data?.subscribers.length===0&&<p>No subscribers match.</p>}
    {!!data?.subscribers.length&&<div className="blog-admin-table"><table>
      <thead><tr><th>Email</th><th>Status</th><th>Source</th><th>Subscribed</th><th>Account</th><th>Preferences</th><th>Actions</th></tr></thead>
      <tbody>{data.subscribers.map(row=><tr key={row.email}>
        <th scope="row">{row.email}</th><td>{row.status}{row.verified?' · Verified':''}</td><td>{row.source}</td><td>{dateLabel(row.subscribed_at)}</td>
        <td>{row.registered?'Registered':'Guest'}</td><td>{row.topics.map(topic=>topicLabels[topic]||topic).join(', ')||'—'}</td>
        <td>{row.status!=='suppressed'&&<button type="button" className="btn" disabled={busy} onClick={()=>void suppress(row.email)}>Suppress</button>}</td>
      </tr>)}</tbody>
    </table></div>}
    {data&&(page>1||data.hasMore)&&<div className="blog-admin-actions"><button type="button" className="btn" disabled={page<=1} onClick={()=>setPage(value=>value-1)}>Previous page</button>
      <span>Page {page}</span><button type="button" className="btn" disabled={!data.hasMore} onClick={()=>setPage(value=>value+1)}>Next page</button></div>}
  </section>;
}
