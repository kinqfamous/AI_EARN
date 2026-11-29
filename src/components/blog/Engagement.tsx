'use client';

import Link from 'next/link';
import { Heart, MessageCircle } from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { engagementMessages, type BlogComment, type EngagementPage } from '@/lib/blog/engagement';
import { getAccessToken, initializeAuthSession, subscribeAuthState } from '@/lib/supabase/auth';
import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';
import styles from './engagement.module.css';

type Props = { articleId: string; slug: string; likes: boolean; comments: boolean; likeCount?: number; commentCount?: number };
type Thread = { comments: BlogComment[]; page: number; more: boolean };
type Action = { action: 'post' | 'edit' | 'report'; commentId?: string; original?: string; rootId?: string };
type Mutation = { action:'like';enabled:boolean } | { action:'delete';commentId:string } |
  { action:'post'|'edit'|'report';commentId?:string;body:string };

function CommentText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"']+)/gi);
  return <p className={styles.commentText}>{parts.map((part, index) => {
    try {
      const trimmed = part.replace(/[.,!?:;)\]]+$/, '');
      const url = new URL(trimmed);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
        return <Fragment key={index}><a href={url.href} rel="ugc nofollow noopener noreferrer" target="_blank">{trimmed}</a>{part.slice(trimmed.length)}</Fragment>;
      }
    } catch { /* Ordinary comment text is displayed verbatim. */ }
    return part;
  })}</p>;
}

function date(value: string) {
  return new Intl.DateTimeFormat(undefined,{ dateStyle:'medium',timeStyle:'short' }).format(new Date(value));
}

async function request<T>(path: string, body?: object, signal?: AbortSignal) {
  const token = getAccessToken();
  const response = await fetch('/api/blog/engagement'+path,{
    cache:'no-store',
    signal:deadlineSignal(body ? REQUEST_DEADLINES.browserMutation : REQUEST_DEADLINES.browserRead,signal),
    headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  const data = await response.json();
  if(!response.ok)throw new Error(engagementMessages[data.code]??'The conversation is temporarily unavailable.');
  return data as T;
}

export function BlogEngagement({ articleId, slug, likes, comments, likeCount = 0, commentCount = 0 }: Props) {
  const [identity,setIdentity]=useState<string|null>();
  const [page,setPage]=useState<EngagementPage|null>(null);
  const [rootPage,setRootPage]=useState(0);
  const [threads,setThreads]=useState<Record<string,Thread>>({});
  const [form,setForm]=useState<Action|null>(null);
  const [text,setText]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [promptSignIn,setPromptSignIn]=useState(false);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const pendingThreads=useRef(new Set<string>());
  const pendingMutation=useRef(false);
  const active=useRef(true);
  const generation=useRef(0);
  const latestLoad=useRef(0);

  useEffect(()=>{
    active.current=true;
    const unsubscribe=subscribeAuthState(session=>setIdentity(session?.user.id??null));
    void initializeAuthSession().then(session=>{
      if(active.current)setIdentity(current=>current===undefined?session?.user.id??null:current);
    });
    return ()=>{active.current=false;unsubscribe();};
  },[]);

  const query=useCallback((number:number,parent?:string,signal?:AbortSignal)=>request<EngagementPage>(
    '?'+new URLSearchParams({article:articleId,page:String(number),...(parent?{parent}:{})}),undefined,signal
  ),[articleId]);

  const reset=useCallback(async(signal?:AbortSignal)=>{
    const token=generation.current;
    const loadNumber=++latestLoad.current;
    setLoading(true);
    try{
      const result=await query(0,undefined,signal);
      if(!signal?.aborted&&active.current&&token===generation.current&&loadNumber===latestLoad.current){
        setPage(result);
        setRootPage(0);
      }
    }catch(cause){
      if(!signal?.aborted&&active.current&&token===generation.current&&loadNumber===latestLoad.current)setError((cause as Error).message);
    }finally{
      if(!signal?.aborted&&active.current&&token===generation.current&&loadNumber===latestLoad.current)setLoading(false);
    }
  },[query]);

  useEffect(()=>{
    if(identity===undefined)return;
    const controller=new AbortController();
    generation.current++;
    setPage(null);
    setThreads({});
    setForm(null);
    setText('');
    setNotice('');
    setError('');
    setPromptSignIn(false);
    void reset(controller.signal);
    return ()=>controller.abort();
  },[identity,reset]);

  const onThread=async (id:string,append:boolean)=>{
    const token=generation.current;
    const requestKey=token+':'+id;
    if(pendingThreads.current.has(requestKey))return;
    pendingThreads.current.add(requestKey);
    const prior=threads[id];
    try{
      const next=await query(append&&prior?prior.page+1:0,id);
      if(!active.current||token!==generation.current)return;
      setThreads(current=>({...current,[id]:{
        comments:append&&prior?[...prior.comments,...next.commentsPage.filter(comment=>!prior.comments.some(known=>known.id===comment.id))]:next.commentsPage,
        page:append&&prior?prior.page+1:0,more:next.hasMore,
      }}));
    }catch(cause){if(active.current&&token===generation.current)setError((cause as Error).message);}
    finally{pendingThreads.current.delete(requestKey);}
  };

  async function more() {
    if(busy||loading||!page?.hasMore)return;
    const token=generation.current;
    setLoading(true);
    setError('');
    try{
      const next=await query(rootPage+1);
      if(!active.current||token!==generation.current)return;
      setPage(current=>current?{...current,hasMore:next.hasMore,
        commentsPage:[...current.commentsPage,...next.commentsPage.filter(comment=>!current.commentsPage.some(known=>known.id===comment.id))]}:next);
      setRootPage(rootPage+1);
    }catch(cause){if(active.current&&token===generation.current)setError((cause as Error).message);}
    finally{if(active.current&&token===generation.current)setLoading(false);}
  }

  function signInNeeded() {
    if(identity)return false;
    setPromptSignIn(true);
    return true;
  }

  async function mutate(data:Mutation,success:string,rootId?:string) {
    if(signInNeeded()||pendingMutation.current)return;
    const token=generation.current;
    pendingMutation.current=true;
    setBusy(true);
    setError('');
    setNotice('');
    try{
      const result=await request<Partial<EngagementPage>&{comment?:BlogComment}>('',{articleId,...data});
      if(!active.current||token!==generation.current)return;
      if('liked' in result&&typeof result.likes==='number'){
        setPage(current=>current?{...current,likes:result.likes??current.likes,liked:Boolean(result.liked)}:current);
      }else if(data.action!=='report'){
        await reset();
        if(rootId&&threads[rootId])await onThread(rootId,false);
      }
      if(!active.current||token!==generation.current)return;
      setNotice(result.comment?.status==='pending'?'Your comment is awaiting approval.':success);
      setForm(null);
      setText('');
    }catch(cause){if(active.current&&token===generation.current)setError((cause as Error).message);}
    finally{
      pendingMutation.current=false;
      if(active.current)setBusy(false);
    }
  }

  function openForm(input:Action) {
    if(signInNeeded())return;
    setText(input.original??'');
    setForm(input);
    setError('');
    setNotice('');
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if(!form)return;
    const message=form.action==='report'?'Report submitted.':form.action==='edit'?'Comment updated.':'Comment posted.';
    void mutate({action:form.action,commentId:form.commentId,body:text},message,form.rootId);
  }

  const showLikes=page?.likesEnabled??likes;
  const acceptComments=page?.commentsEnabled??comments;
  const next=encodeURIComponent('/blog/'+slug+'#blog-comments');
  const signIn=<><Link href={'/login?next='+next}>Sign in</Link> or <Link href={'/register?next='+next}>create an AI EARN account</Link></>;

  function commentItem(comment:BlogComment,isPublic=true){
    const thread=threads[comment.id];
    const rootId=comment.parentId??comment.id;
    return <li className={styles.comment} key={comment.id}>
      <div className={styles.commentMeta}>
        <strong>@{comment.username}</strong>
        {comment.official&&<span className={styles.badge}>AI EARN Admin</span>}
        <time dateTime={comment.createdAt}>{date(comment.createdAt)}</time>
        {comment.edited&&<span>Edited</span>}
        {!isPublic&&<span className={styles.badge}>{comment.status==='pending'?'Awaiting approval':comment.status}</span>}
      </div>
      <CommentText text={comment.body}/>
      <div className={styles.actions}>
        {isPublic&&acceptComments&&!comment.parentId&&<button type="button" onClick={()=>openForm({action:'post',commentId:comment.id,rootId})}>Reply</button>}
        {comment.own&&acceptComments&&!comment.official&&['approved','pending'].includes(comment.status)&&
          <button type="button" onClick={()=>openForm({action:'edit',commentId:comment.id,original:comment.body,rootId:comment.parentId??undefined})}>Edit</button>}
        {comment.own&&<button type="button" disabled={busy} onClick={()=>{
          if(window.confirm('Delete this comment?'))void mutate({action:'delete',commentId:comment.id},'Comment deleted.',comment.parentId??undefined);
        }}>Delete</button>}
        {isPublic&&identity&&!comment.own&&<button type="button" onClick={()=>openForm({action:'report',commentId:comment.id})}>Report</button>}
        {isPublic&&!comment.parentId&&comment.replies>0&&!thread&&<button type="button" onClick={()=>void onThread(comment.id,false)}>
          View {comment.replies} {comment.replies===1?'reply':'replies'}</button>}
      </div>
      {isPublic&&thread&&<><ul className={styles.replies}>{thread.comments.map(reply=>commentItem(reply))}</ul>
        {thread.more&&<button className={styles.button} type="button" onClick={()=>void onThread(comment.id,true)}>Load more replies</button>}</>}
    </li>;
  }

  return <section id="blog-comments" className={styles.engagement} aria-labelledby="blog-comments-title">
    <h2 id="blog-comments-title"><MessageCircle size={19} aria-hidden="true"/> Comments <span className={styles.counter}>{page?.comments??commentCount}</span></h2>
    {showLikes&&<button className={styles.button} type="button" disabled={busy||loading||!page}
      aria-pressed={Boolean(page?.liked)} onClick={()=>{void mutate({action:'like',enabled:!page?.liked},page?.liked?'Like removed.':'Article liked.');}}>
      <Heart size={17} fill={page?.liked?'currentColor':'none'} aria-hidden="true"/> {page?.liked?'Liked':'Like'} <span>{page?.likes??likeCount}</span>
    </button>}
    {!identity&&identity!==undefined&&(acceptComments||promptSignIn)&&
      <p>Join the conversation. {signIn} to comment.</p>}
    {promptSignIn&&!identity&&showLikes&&<p>Please {signIn} to like this article.</p>}
    {page&&!acceptComments&&<p>New comments and replies are closed.</p>}
    {identity&&acceptComments&&!form&&<button className={styles.button} type="button" onClick={()=>openForm({action:'post'})}>Write a comment</button>}
    {form&&identity&&<form className={styles.form} onSubmit={submit}>
      <label>{form.action==='report'?'Report reason':form.action==='edit'?'Edit comment':form.commentId?'Write a reply':'Write a comment'}
        <textarea autoFocus required minLength={form.action==='report'?3:2} maxLength={form.action==='report'?350:2500} value={text}
          rows={4} onChange={event=>setText(event.target.value)}/>
      </label>
      <div className={styles.actions}>
        <button className={styles.primary} disabled={busy}>{form.action==='report'?'Submit report':'Save comment'}</button>
        <button className={styles.button} type="button" onClick={()=>setForm(null)}>Cancel</button>
      </div>
    </form>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {loading&&!page&&<p role="status">Loading comments…</p>}
    {page&&!page.commentsPage.length&&!loading&&<p>No approved comments yet.</p>}
    {page&&page.pending.length>0&&<><h3>Your comments awaiting review or visibility</h3><ul className={styles.commentList}>{page.pending.map(entry=>commentItem(entry,false))}</ul></>}
    {page&&page.commentsPage.length>0&&<ul className={styles.commentList}>{page.commentsPage.map(entry=>commentItem(entry))}</ul>}
    {page?.hasMore&&<button className={styles.button} type="button" disabled={loading||busy} onClick={()=>void more()}>{loading?'Loading…':'Load more comments'}</button>}
    {error&&!page&&!loading&&<button className={styles.button} type="button" onClick={()=>{setError('');void reset();}}>Retry</button>}
  </section>;
}
