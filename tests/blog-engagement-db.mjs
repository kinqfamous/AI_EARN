import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const path=process.env.BLOG_PGLITE_MODULE;
if(!path)throw new Error('Set BLOG_PGLITE_MODULE to the installed PGlite ES module path.');
const {PGlite}=await import(path);
const db=await PGlite.create();
const actor='11111111-1111-4111-8111-111111111111';
const second='22222222-2222-4222-8222-222222222222';
const admin='33333333-3333-4333-8333-333333333333';
const moderator='44444444-4444-4444-8444-444444444444';
const article='66666666-6666-4666-8666-666666666666';
const draft='77777777-7777-4777-8777-777777777777';

async function session(id,aal='aal1'){
 await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:'authenticated',sub:id,aal})]);
}
const result=async (sql,args=[]) => (await db.query(sql,args)).rows[0].result;
const read=(id=article,parent=null,include=true,offset=0)=>result('select public.get_blog_engagement($1,$2,$3,$4) result',[id,parent,offset,include]);
const change=(action,id=null,body=null,enabled=null,articleId=article)=>result('select public.mutate_blog_engagement($1,$2,$3,$4,$5) result',[articleId,action,id,body,enabled]);
const moderate=(action,id=null,user=null,input={},status=null)=>result(
 'select public.admin_blog_moderation($1,$2,null,$3,$4,p_input=>$5) result',
 [action,id,user,status,JSON.stringify({reason:'Isolated test review',...input})]
);

try{
 await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth; create schema storage;
  create function auth.jwt() returns jsonb language sql stable as $$
   select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb
  $$;
  create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
  create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
  create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
  create table storage.objects(id uuid primary key,bucket_id text);
  create table public.profiles(user_id uuid primary key references auth.users on delete cascade,username text,
    username_normalized text generated always as (lower(username)) stored);
  create table public.admin_staff_roles(user_id uuid references auth.users,role text);
  create table public.blocked_users(user_id uuid primary key);
  create function public.admin_user_is_restricted(p_user uuid) returns boolean language sql stable as $$
    select exists(select 1 from public.blocked_users where user_id=p_user);
  $$;
  create table public.admin_audit_logs(actor_user_id uuid,actor_role text,action_type text,target_type text,
    target_id text,reason text not null,previous_values jsonb,new_values jsonb);
  insert into auth.users values('${actor}',now()),('${second}',now()),('${admin}',now()),('${moderator}',now());
  insert into public.profiles values('${actor}','writer'),('${second}','reader'),('${admin}','editor');
  insert into public.admin_staff_roles values('${admin}','super_admin'),('${moderator}','moderator');
 `);
 for(const file of ['202611290001_blog_content.sql','202611290003_blog_engagement.sql','202612070001_blog_public_view_counts.sql']){
  await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
 }
 await db.exec(`
  insert into blog_private.articles(id,state,draft,draft_slug,published,published_slug,publication_at,published_updated_at) values
   ('${article}','published','{}','engagement','{"title":"Article","likes":true,"comments":true}','engagement',now(),now()),
   ('${draft}','scheduled','{}','future','{"title":"Future","likes":true,"comments":true}','future',now()+interval '1 day',now());
 `);
 assert.equal(await result("select has_table_privilege('authenticated','blog_private.comments','select') result"),false);
 assert.equal(await result("select has_function_privilege('anon','public.mutate_blog_engagement(uuid,text,uuid,text,boolean)','execute') result"),false);
 assert.equal(await result("select has_table_privilege('anon','blog_private.article_views','select') result"),false);
 assert.equal(await result("select has_function_privilege('anon','public.record_blog_view(uuid,text)','execute') result"),false);
 assert.equal(await result("select has_function_privilege('service_role','public.record_blog_view(uuid,text)','execute') result"),true);
 const visitorHash='a'.repeat(64);
 assert.equal(await result("select public.record_blog_view($1,$2) result",[article,visitorHash]),1);
 assert.equal(await result("select public.record_blog_view($1,$2) result",[article,visitorHash]),1);
 assert.equal(await result("select public.record_blog_view($1,$2) result",[article,'b'.repeat(64)]),2);
 assert.equal(await result("select public.blog_public_view_count($1) result",[article]),2);
 assert.equal(await result("select public.blog_public_article('engagement')#>>'{article,viewCount}' result"),"2");
 await assert.rejects(()=>result("select public.record_blog_view($1,$2) result",[draft,visitorHash]),/BLOG_NOT_FOUND/);
 await assert.rejects(()=>result("select public.record_blog_view($1,$2) result",[article,'invalid']),/BLOG_BAD_REQUEST/);
 await assert.rejects(()=>read(draft),/BLOG_NOT_FOUND/);
 await assert.rejects(()=>change('post',null,'Anonymous'),/BLOG_SIGN_IN/);
 await session(actor);
 await assert.rejects(()=>change('like',null,null,true,draft),/BLOG_NOT_FOUND/);
 assert.equal((await change('like',null,null,true)).likes,1);
 assert.equal((await change('like',null,null,true)).likes,1);
 assert.equal((await read()).liked,true);
 assert.equal((await change('like',null,null,false)).likes,0);
 const {comment}=await change('post',null,'My first comment.');
 assert.equal(comment.status,'pending');
 assert.equal((await read()).pending[0].username,'writer');
 assert.equal((await read()).comments,0);
 assert.equal((await read()).commentsPage.length,0);
 await assert.rejects(()=>change('post',null,' MY FIRST   COMMENT. '),/BLOG_DUPLICATE_COMMENT/);
 await session(null);
 assert.equal((await read()).pending.length,0);
 await session(moderator,'aal2');
 await assert.rejects(()=>moderate('approve',comment.id),/BLOG_ADMIN_REQUIRED/);
 await session(admin);
 await assert.rejects(()=>moderate('approve',comment.id),/BLOG_ADMIN_REQUIRED/);
 await session(admin,'aal2');
 assert.deepEqual(await moderate('approve',comment.id),{ok:true});
 await session(second);
 const publicComment=(await read()).commentsPage[0];
 assert.equal(publicComment.username,'writer');
 assert.equal(publicComment.id,comment.id);
 assert.equal('userId' in publicComment||'email' in publicComment,false);
 await assert.rejects(()=>change('edit',comment.id,'Unauthorized replacement'),/BLOG_NOT_FOUND/);
 await assert.rejects(()=>change('delete',comment.id),/BLOG_NOT_FOUND/);
 assert.equal((await change('report',comment.id,'Review this post')).reported,true);
 assert.equal((await change('report',comment.id,'Repeated request')).reported,true);
 const {comment:reply}=await change('post',comment.id,'Thanks for the post.');
 assert.equal(reply.parentId,comment.id);
 await session(admin,'aal2');
 assert.equal((await moderate('list',null,null,{},'reported')).rows[0].reports.length,1);
 assert.equal((await moderate('overview')).reported,1);
 await moderate('dismiss_reports',comment.id);
 assert.equal((await moderate('overview')).reported,0);
 await moderate('approve',reply.id);
 await moderate('reply',comment.id,null,{body:'Thanks for reading.'});
 await session(null);
 assert.equal((await read()).comments,3);
 assert.equal((await read(article,comment.id)).commentsPage.some(row=>row.official),true);
 await session(second);
 await assert.rejects(()=>change('post',reply.id,'Third level'),/BLOG_INVALID_PARENT/);
 await session(actor);
 await change('edit',comment.id,'Edited and requires approval.');
 assert.equal((await read()).comments,0);
 assert.equal((await read()).pending[0].edited,true);
 await session(admin,'aal2');
 await moderate('approve',comment.id);
 await moderate('restrict',null,null,{username:'READER'});
 await session(second);
 await assert.rejects(()=>change('post',null,'Restricted.'),/BLOG_COMMENT_RESTRICTED/);
 await session(admin,'aal2');
 await moderate('unrestrict',null,second);
 await moderate('settings',null,null,{ likes_enabled:false, comments_enabled:false, moderation:'automatic' });
 await session(second);
 assert.equal((await read()).comments,3);
 assert.equal((await read()).commentsEnabled,false);
 await assert.rejects(()=>change('like',null,null,true),/BLOG_LIKES_DISABLED/);
 await assert.rejects(()=>change('post',null,'Cannot post'),/BLOG_COMMENTS_DISABLED/);
 await session(admin,'aal2');
 await moderate('settings',null,null,{ likes_enabled:true, comments_enabled:true, moderation:'automatic' });
 await session(second);
 assert.equal((await change('post',null,'An automatically published comment.')).comment.status,'approved');
 await db.query('insert into public.blocked_users values($1)',[second]);
 await assert.rejects(()=>change('like',null,null,true),/BLOG_ACCOUNT_RESTRICTED/);
 await db.query('delete from public.blocked_users where user_id=$1',[second]);
 await session(actor);
 await change('like',null,null,true);
 await db.query('delete from auth.users where id=$1',[actor]);
 await session(null);
 assert.equal((await read()).likes,0);
 assert.equal((await read()).comments,1);
 assert.equal((await read()).commentsPage[0].username,'reader');
 await db.query(`insert into blog_private.comments(article_id,user_id,body,status)
   select $1,$2,'Pagination fixture '||n,'approved' from generate_series(1,11) n`,[article,second]);
 const firstPage=await read();
 const secondPage=await read(article,null,true,10);
 assert.equal(firstPage.commentsPage.length,10);
 assert.equal(firstPage.hasMore,true);
 assert.equal(secondPage.commentsPage.length,2);
 assert.equal(secondPage.hasMore,false);
 assert.equal(new Set([...firstPage.commentsPage,...secondPage.commentsPage].map(row=>row.id)).size,12);
 await session(second);
 for(let i=0;i<3;i++)await change('post',null,'Rate fixture '+i);
 await assert.rejects(()=>change('post',null,'This exceeds the write window'),/BLOG_RATE_LIMITED/);
 assert.ok((await result('select count(*)::int result from public.admin_audit_logs'))>=8);
 console.log('Blog engagement database passed published gating, privacy, moderation, deletion, account restrictions, like idempotency and report deduplication.');
}finally{await db.close();}
