'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { articleSlug, blogStates, slugifyBlogTitle, type AdminBlogArticle, type ArticleInput, type BlogState, type Taxonomy } from '@/lib/blog/schema';
import { ArticleBody } from './ArticleBody';
import { PrivateBlogImage } from './PrivateBlogImage';
import { blogAdminRequest, uploadBlogImage, writeBlog, type BlogMedia } from './blog-admin-client';

const emptyArticle:ArticleInput = {
  title:'',slug:'',excerpt:'',coverId:null,coverAlt:'',author:'',categoryId:null,tagIds:[],
  content:{type:'doc',content:[{type:'paragraph'}]},featured:false,likes:true,comments:true,seoTitle:'',
  metaDescription:'',socialImageId:null,
};
const BlogEditor = dynamic(() => import('./BlogEditor').then(module=>module.BlogEditor), {
  ssr:false,loading:()=> <p role="status">Loading article editor…</p>,
});
const toError = (cause:unknown) => cause instanceof Error ? cause.message : 'Try again.';
const timeLabel = (value:string|null) => value ? new Date(value).toLocaleString() : '—';
const localInputTime = (value:string|null) => {
  if (!value) return '';
  const date=new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16);
};

type Taxonomies={categories:Taxonomy[];tags:Taxonomy[]};
type List={articles:AdminBlogArticle[];total:number};
type PublishAction='save'|'publish'|'schedule';

export function ArticleManagement({active}:{active:boolean}) {
  const [query,setQuery]=useState('');
  const [search,setSearch]=useState('');
  const [state,setState]=useState<BlogState|''>('');
  const [page,setPage]=useState(1);
  const [list,setList]=useState<List|null>(null);
  const [taxonomy,setTaxonomy]=useState<Taxonomies|null>(null);
  const [record,setRecord]=useState<AdminBlogArticle|null>(null);
  const [mode,setMode]=useState<'list'|'new'|'edit'>('list');
  const [reload,setReload]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  useEffect(() => {
    if (!active||mode!=='list') return;
    const controller=new AbortController();
    blogAdminRequest<List>(`/api/admin/blog?section=list&q=${encodeURIComponent(search)}&state=${state}&page=${page}`,{signal:controller.signal})
      .then(result=>{if(!controller.signal.aborted)setList(result);})
      .catch(cause=>{if(!controller.signal.aborted)setError(toError(cause));});
    return ()=>controller.abort();
  },[active,mode,search,state,page,reload]);
  async function open(row?:AdminBlogArticle) {
    if(busy)return;
    setBusy(true);setError('');setNotice('');
    try{
      const [tags,article]=await Promise.all([
        taxonomy ? Promise.resolve(taxonomy) : blogAdminRequest<Taxonomies>('/api/admin/blog?section=taxonomy'),
        row ? blogAdminRequest<AdminBlogArticle>('/api/admin/blog?section=article&id='+row.id) : Promise.resolve(null),
      ]);
      setTaxonomy(tags);setRecord(article);setMode(article?'edit':'new');
    }catch(cause){setError(toError(cause));}
    finally{setBusy(false);}
  }
  async function act(action:'archive'|'unpublish'|'delete'|'duplicate',row:AdminBlogArticle) {
    if(busy)return;
    if(action==='delete'&&!window.confirm('Permanently delete this article and its engagement?'))return;
    if((action==='unpublish'||action==='archive')&&!window.confirm('Remove this article from public view?'))return;
    setBusy(true);setError('');setNotice('');
    try{
      await writeBlog({action,id:row.id,revision:row.revision,confirmed:action==='delete'});
      setNotice(action==='duplicate'?'A copy was saved as a draft.':'Article updated.');
      setReload(value=>value+1);
    }catch(cause){setError(toError(cause));}
    finally{setBusy(false);}
  }
  if(mode!=='list'&&taxonomy){
    return <EditArticle initial={record} taxonomy={taxonomy} close={()=>{setMode('list');setList(null);}}/>;
  }
  return <section className="card">
    <div className="blog-admin-actions"><h2>Articles</h2><button className="btn btn-primary" disabled={busy} onClick={()=>void open()}>New article</button></div>
    <form className="blog-admin-actions" onSubmit={event=>{event.preventDefault();setError('');setPage(1);setSearch(query.trim());setReload(value=>value+1);}}>
      <label>Search articles<input type="search" value={query} maxLength={100} onChange={event=>setQuery(event.target.value)}/></label>
      <label>Status<select value={state} onChange={event=>{setState(event.target.value as BlogState|'');setPage(1);setError('');}}>
        <option value="">All statuses</option>{blogStates.map(value=><option key={value} value={value}>{value}</option>)}
      </select></label><button className="btn" type="submit">Search</button>
    </form>
    {error&&<p role="alert" className="error">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!list? <p role="status">{error?'Articles are unavailable.':'Loading articles…'}</p> : list.articles.length===0 ? <p>No matching articles.</p> :
      <div className="blog-admin-table"><table><thead><tr><th>Title</th><th>Category</th><th>Status</th><th>Publication</th><th>Modified</th><th>Actions</th></tr></thead>
        <tbody>{list.articles.map(row=><tr key={row.id}><th scope="row">{row.article.title||row.article.slug}</th><td>{row.category?.name||'—'}</td>
          <td>{row.state}</td><td>{timeLabel(row.publicationAt)}</td><td>{timeLabel(row.updatedAt)}</td>
          <td><div className="blog-admin-actions">
            <button type="button" className="btn" disabled={busy} onClick={()=>void open(row)}>Edit or preview</button>
            <button type="button" className="btn" disabled={busy} onClick={()=>void act('duplicate',row)}>Duplicate</button>
            {['published','scheduled'].includes(row.state)&&<button type="button" className="btn" disabled={busy} onClick={()=>void act('unpublish',row)}>Unpublish</button>}
            {row.state!=='archived'&&<button type="button" className="btn" disabled={busy} onClick={()=>void act('archive',row)}>Archive</button>}
            <button type="button" className="btn" disabled={busy} onClick={()=>void act('delete',row)}>Delete</button>
          </div></td></tr>)}</tbody>
      </table></div>}
    {!!list?.total&&<div className="blog-admin-actions">
      <button type="button" className="btn" disabled={page<=1} onClick={()=>setPage(value=>value-1)}>Previous page</button>
      <span>Page {page} of {Math.ceil(list.total/20)}</span>
      <button type="button" className="btn" disabled={page*20>=list.total} onClick={()=>setPage(value=>value+1)}>Next page</button>
    </div>}
  </section>;
}

function EditArticle({initial,taxonomy,close}:{initial:AdminBlogArticle|null;taxonomy:Taxonomies;close:()=>void}){
  const [record,setRecord]=useState(initial);
  const [input,setInput]=useState(initial?.article??emptyArticle);
  const [automaticSlug,setAutomaticSlug]=useState(!initial);
  const [publication,setPublication]=useState(localInputTime(initial?.publicationAt??null));
  const [preview,setPreview]=useState(false);
  const [announcement,setAnnouncement]=useState(false);
  const [announcementRequested,setAnnouncementRequested]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [busy,setBusy]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const generation=useRef(0);
  const inFlight=useRef(false);
  const update=useCallback((change:Partial<ArticleInput>)=>{
    generation.current++;
    setInput(value=>({...value,...change}));setDirty(true);setError('');
  },[]);
  const persist=useCallback(async (action:PublishAction,auto=false)=>{
    if(inFlight.current)return;
    if(!articleSlug.safeParse(input.slug).success||!input.title.trim()){
      if(!auto)setError('Enter a title and a valid URL slug (lowercase words separated by hyphens).');
      return;
    }
    const date=publication?new Date(publication):null;
    if(action==='schedule'&&(!date||!Number.isFinite(date.getTime())||date.getTime()<=Date.now())){
      setError('Choose a future publication date and time.');return;
    }
    inFlight.current=true;setBusy(true);setError('');
    const started=generation.current;
    try{
      const saved=await writeBlog<AdminBlogArticle>({action,id:record?.id,revision:record?.revision,article:input,
        ...(action==='schedule'?{publicationAt:date?.toISOString()}:{})});
      setRecord(saved);
      if(generation.current===started)setDirty(false);
      setNotice(action==='save'?'Draft saved.':action==='schedule'?'Publication scheduled.':'Article published.');
      if(action!=='save'&&announcementRequested)setAnnouncement(true);
    }catch(cause){setError(toError(cause));}
    finally{inFlight.current=false;setBusy(false);}
  },[input,record,publication,announcementRequested]);

  useEffect(()=>{
    if(!dirty||busy||error||uploading)return;
    const timer=window.setTimeout(()=>void persist('save',true),1800);
    return ()=>window.clearTimeout(timer);
  },[dirty,busy,error,persist,uploading]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);

  async function upload(file:File|undefined,key:'coverId'|'socialImageId'){
    if(!file||uploading)return;
    setUploading(true);setError('');
    try{
      const media=await uploadBlogImage(file);
      update({[key]:media.id});
    }catch(cause){setError(toError(cause));}
    finally{setUploading(false);}
  }
  const asText=(key:'excerpt'|'author'|'coverAlt'|'seoTitle'|'metaDescription',label:string,limit:number,multiline=false)=>
    <label>{label}{multiline?<textarea value={input[key]} maxLength={limit} rows={3} onChange={event=>update({[key]:event.target.value})}/>
      :<input value={input[key]} maxLength={limit} onChange={event=>update({[key]:event.target.value})}/>}</label>;
  const activeCategories=taxonomy.categories.filter(value=>!value.archived||value.id===input.categoryId);
  const activeTags=taxonomy.tags.filter(value=>!value.archived||input.tagIds.includes(value.id));
  const status=record?.state??'draft';
  return <section className="card blog-admin-form">
    <div className="blog-admin-actions">
      <button type="button" className="btn" disabled={busy||uploading} onClick={()=>{if(!dirty||window.confirm('Leave without saving these edits?'))close();}}>Back to articles</button>
      <h2>{initial?'Edit article':'New article'}</h2>
      {record?.published&&status==='published'&&<Link href={'/blog/'+record.published.slug} target="_blank" rel="noopener noreferrer">Open public article</Link>}
    </div>
    <p className="help">{status==='published'||status==='scheduled' ? 'Draft edits stay private until you explicitly update the publication.' : 'Drafts autosave after a short pause.'}</p>
    <div className="blog-admin-fields">
      <label>Title<input value={input.title} maxLength={160} onChange={event=>{
        const title=event.target.value;update(automaticSlug?{title,slug:slugifyBlogTitle(title)}:{title});
      }}/></label>
      <label>URL slug<input value={input.slug} maxLength={96} onChange={event=>{setAutomaticSlug(false);update({slug:event.target.value});}}/></label>
      {asText('author','Author name',100)}
      <label>Category<select value={input.categoryId??''} onChange={event=>update({categoryId:event.target.value||null})}>
        <option value="">Choose a category</option>{activeCategories.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}
      </select></label>
    </div>
    {asText('excerpt','Short description',400,true)}
    <fieldset><legend>Tags</legend><div className="blog-toggles">{activeTags.length?activeTags.map(tag=><label key={tag.id}>
      <input type="checkbox" checked={input.tagIds.includes(tag.id)} disabled={input.tagIds.length>=15&&!input.tagIds.includes(tag.id)}
        onChange={event=>update({tagIds:event.target.checked?[...input.tagIds,tag.id]:input.tagIds.filter(id=>id!==tag.id)})}/>{tag.name}
      </label>):<p className="help">Create tags in Categories and Tags.</p>}</div></fieldset>
    <div className="blog-admin-fields">
      <div className="blog-admin-form">
        <label>Cover picture<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading}
          onChange={event=>{void upload(event.target.files?.[0],'coverId');event.target.value='';}}/></label>
        <small className="help">Recommended size is 1200 × 630 pixels. JPEG, PNG, or WebP up to 4 MiB.</small>
        {input.coverId&&<><PrivateBlogImage id={input.coverId} alt={input.coverAlt}/>
          <button type="button" className="btn" disabled={uploading} onClick={()=>update({coverId:null,coverAlt:''})}>Remove cover picture</button></>}
        {asText('coverAlt','Cover picture alternative text',220)}
      </div>
      <div className="blog-admin-form">
        <label>Social sharing image (optional)<input type="file" accept="image/jpeg,image/png,image/webp" disabled={uploading}
          onChange={event=>{void upload(event.target.files?.[0],'socialImageId');event.target.value='';}}/></label>
        {input.socialImageId&&<><PrivateBlogImage id={input.socialImageId} alt="Social sharing image"/>
          <button type="button" className="btn" disabled={uploading} onClick={()=>update({socialImageId:null})}>Remove sharing image</button></>}
      </div>
    </div>
    <BlogEditor content={input.content} onChange={content=>update({content})}/>
    <button type="button" className="btn" aria-expanded={preview} onClick={()=>setPreview(value=>!value)}>{preview?'Close preview':'Preview draft'}</button>
    {preview&&<div className="blog-preview"><h3>{input.title||'Untitled draft'}</h3>
      <p>{input.excerpt}</p><p>{input.author}</p>{input.coverId&&<PrivateBlogImage id={input.coverId} alt={input.coverAlt}/>}<ArticleBody content={input.content} privateMedia/>
    </div>}
    <div className="blog-admin-fields">
      {asText('seoTitle','SEO title (optional)',100)}
      {asText('metaDescription','Meta description (optional)',255)}
      <label>Schedule date and time (your local time)<input type="datetime-local" value={publication} onChange={event=>{setPublication(event.target.value);setError('');}}/></label>
    </div>
    <fieldset><legend>Article options</legend><div className="blog-toggles">
      {(['featured','likes','comments'] as const).map((key,index)=><label key={key}>
        <input type="checkbox" checked={input[key]} onChange={event=>update({[key]:event.target.checked})}/>{['Featured article','Enable likes','Enable comments'][index]}</label>)}
      {status!=='published'&&<label><input type="checkbox" checked={announcementRequested} onChange={event=>setAnnouncementRequested(event.target.checked)}/> Prepare a newsletter announcement after publication</label>}
    </div></fieldset>
    <div className="blog-admin-actions blog-actions-sticky">
      <button type="button" className="btn" disabled={busy||uploading||!dirty} onClick={()=>void persist('save')}>Save draft</button>
      <button type="button" className="btn btn-primary" disabled={busy||uploading} onClick={()=>void persist('publish')}>{status==='published'?'Update published article':'Publish article'}</button>
      <button type="button" className="btn" disabled={busy||uploading||status==='published'||!publication} onClick={()=>void persist('schedule')}>Schedule publication</button>
      {(status==='published'||status==='scheduled')&&<button type="button" className="btn" disabled={busy||uploading}
        onClick={()=>setAnnouncement(value=>!value)}>{announcement?'Close announcement':'Newsletter announcement'}</button>}
      <span role="status">{uploading?'Uploading image…':busy?'Saving…':dirty&&!error?'Unsaved changes':notice}</span>
    </div>
    {error&&<p className="error" role="alert">{error}</p>}
    {announcement&&record?.published&&['published','scheduled'].includes(record.state)&&<Announcement key={record.id+':'+record.state} article={record}/>}
  </section>;
}

type AnnouncementPreview = {
  recipients?:number;recipientCount?:number;count?:number;eligibleRecipients?:number;alreadyQueued?:boolean;
  preview:{subject:string;title:string;introduction:string;excerpt:string;image:string|null;url:string};
};
function Announcement({article}:{article:AdminBlogArticle}){
  const [subject,setSubject]=useState(article.published?.title??article.article.title);
  const [intro,setIntro]=useState('');
  const [date,setDate]=useState(article.state==='scheduled'?localInputTime(article.publicationAt):'');
  const [preview,setPreview]=useState<AnnouncementPreview|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const path='/api/admin/blog-newsletter/announcement';
  async function send(confirm:boolean){
    if(busy)return;
    setBusy(true);setError('');setNotice('');
    try{
      const result=await blogAdminRequest<AnnouncementPreview>(path,{method:'POST',body:JSON.stringify({
        articleId:article.id,subject,introduction:intro,confirm,scheduledAt:date?new Date(date).toISOString():null,
      })});
      setPreview(result);
      if(confirm)setNotice(result.alreadyQueued?'This article already has an announcement.':'Newsletter announcement queued.');
    }catch(cause){setError(toError(cause));}
    finally{setBusy(false);}
  }
  async function cancel(){
    const reason=window.prompt('Why are you cancelling this announcement?');
    if(!reason||reason.trim().length<8||busy)return;
    setBusy(true);setError('');setNotice('');
    try{
      await blogAdminRequest(path,{method:'DELETE',body:JSON.stringify({articleId:article.id,reason})});
      setPreview(null);setNotice('Pending announcement cancelled.');
    }catch(cause){setError(toError(cause));}
    finally{setBusy(false);}
  }
  return <div className="blog-preview blog-admin-form"><h3>Newsletter announcement</h3>
    <label>Subject<input maxLength={160} value={subject} disabled={busy} onChange={event=>{setSubject(event.target.value);setPreview(null);}}/></label>
    <label>Introduction<textarea value={intro} maxLength={2000} rows={4} disabled={busy} onChange={event=>{setIntro(event.target.value);setPreview(null);}}/></label>
    <label>Send at (your local time)<input type="datetime-local" value={date} disabled={busy} onChange={event=>{setDate(event.target.value);setPreview(null);}}/></label>
    {preview&&<div className="blog-preview">
      <p><strong>{preview.preview.subject}</strong></p><h4>{preview.preview.title}</h4>
      {article.published?.coverId&&<PrivateBlogImage id={article.published.coverId} alt={article.published.coverAlt}/>}
      <p>{preview.preview.introduction}</p><p>{preview.preview.excerpt}</p>
      <a href={preview.preview.url}>Read Article</a>
      <p>Eligible recipients: {preview.recipients??preview.recipientCount??preview.count??preview.eligibleRecipients??'Unavailable'}</p>
    </div>}
    <div className="blog-admin-actions">
      <button type="button" className="btn" disabled={busy||!subject.trim()} onClick={()=>void send(false)}>Preview email</button>
      <button type="button" className="btn btn-primary" disabled={busy||!preview||!!notice||preview.alreadyQueued} onClick={()=>void send(true)}>Confirm announcement</button>
      <button type="button" className="btn" disabled={busy} onClick={()=>void cancel()}>Cancel pending announcement</button>
    </div>
    {notice&&<p role="status">{notice}</p>}{error&&<p className="error" role="alert">{error}</p>}
  </div>;
}
