import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import ts from 'typescript';
import { sanitizeEditorDocument, articleDocumentFacts, safeArticleHref } from '../src/lib/blog/schema.ts';

test('article documents preserve semantic content and safe links while dropping executable markup',()=>{
  const id='0983c3d2-3701-4ad9-a194-5701d411b810';
  const doc=sanitizeEditorDocument({type:'doc',attrs:{onerror:'alert(1)'},content:[
    {type:'heading',attrs:{level:1,id:'x'},content:[{type:'text',text:'Use safe links'}]},
    {type:'paragraph',content:[{type:'text',text:'Example and source',marks:[
      {type:'link',attrs:{href:'javascript:alert(1)'}},{type:'bold'},{type:'script'}]}]},
    {type:'image',attrs:{src:'/blog/media/'+id,alt:' Platform diagram ',onload:'alert(1)'}},
  ]});
  assert.deepEqual(doc.content[0].attrs,{level:2});
  assert.deepEqual(doc.content[1].content[0].marks,[{type:'bold'}]);
  assert.deepEqual(doc.content[2].attrs,{src:'/blog/media/'+id,alt:'Platform diagram'});
  assert.deepEqual(articleDocumentFacts(doc),{wordCount:6,readingTime:1,mediaIds:[id],missingAlt:false});
  assert.throws(()=>sanitizeEditorDocument({type:'doc',content:[{type:'image',attrs:{src:'//example.test/tracker'}}]}));
  assert.throws(()=>sanitizeEditorDocument({type:'doc',content:[{type:'script',text:'hello'}]}));
  assert.equal(safeArticleHref('/\\example.test'),null);
  assert.equal(safeArticleHref('https://user:pass@example.test'),null);
  assert.equal(safeArticleHref('https://example.test/citation'),'https://example.test/citation');
});

test('blog media verifies the actual image encoding and outputs stripped responsive WebP',async()=>{
  const source=await readFile('src/lib/blog/media.ts','utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const module={exports:{}};
  const require=createRequire(import.meta.url);
  const resolve=id=>id==='server-only'||id.startsWith('@/')?{}:require(id);
  new Function('module','exports','require',compiled)(module,module.exports,resolve);
  const {optimizeBlogImage}=module.exports;
  const png=await sharp({create:{width:2400,height:800,channels:3,background:'#ffd642'}})
    .withMetadata({orientation:1}).png().toBuffer();
  const optimized=await optimizeBlogImage(png);
  const metadata=await sharp(optimized.data).metadata();
  assert.equal(metadata.format,'webp');
  assert.equal(optimized.width,1920);
  assert.equal(optimized.height,640);
  assert.equal(metadata.exif,undefined);
  await assert.rejects(optimizeBlogImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),/BLOG_INVALID_MEDIA/);
  await assert.rejects(optimizeBlogImage(png.subarray(0,24)),/BLOG_INVALID_MEDIA/);
});

const postgresModule=process.env.BLOG_PGLITE_MODULE;
test('blog content migrations isolate drafts and media and preserve direct, canonical slug redirects',
  {skip:!postgresModule},async()=>{
  const {PGlite}=await import(postgresModule);
  const db=await PGlite.create();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(bucket_id text);
      alter table storage.objects enable row level security;
      create table public.admin_staff_roles(user_id uuid primary key,role text);
      create table public.admin_audit_logs(actor_user_id uuid,actor_role text,action_type text,target_type text,target_id text,
        reason text not null,new_values jsonb,previous_values jsonb);
      create function public.admin_user_is_restricted(uuid) returns boolean language sql as 'select false';
    `);
    await db.exec(await readFile('supabase/migrations/202611290001_blog_content.sql','utf8'));
    await db.exec(`
      do $fixture$
      declare
        actor uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); moderator uuid:=gen_random_uuid();
        article uuid; asset uuid:=gen_random_uuid(); category uuid; rev integer; result jsonb; base jsonb;
      begin
        insert into public.admin_staff_roles values(actor,'super_admin'),(moderator,'moderator');
        select id into category from blog_private.categories where slug='guides';
        assert not has_table_privilege('authenticated','blog_private.articles','select');
        assert not has_function_privilege('authenticated','public.blog_admin_read(uuid,text,uuid,text,text,integer)','execute');
        assert has_function_privilege('anon','public.blog_slug_redirect(text)','execute');
        begin
          perform public.blog_admin_read(moderator,'overview');
          raise exception 'Expected authorization error';
        exception when raise_exception then assert sqlerrm='BLOG_FORBIDDEN'; end;
        begin
          perform public.blog_admin_read(outsider,'overview');
          raise exception 'Expected authorization error';
        exception when raise_exception then assert sqlerrm='BLOG_FORBIDDEN'; end;
        perform public.blog_media_admin(actor,'reserve',asset,'image/webp',1200,630);
        perform public.blog_media_admin(actor,'ready',asset);
        base:=jsonb_build_object('title','Practical AI Guides','slug','practical-ai','excerpt','Learn useful AI workflows',
          'author','Editorial team','content','{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Source text."}]}]}'::jsonb,
          'coverId',asset,'coverAlt','An AI workflow','categoryId',category,'tagIds','[]'::jsonb,'wordCount',2,'readingTime',1,
          'likes',true,'comments',true,'featured',true);
        result:=public.blog_admin_article(actor,'save',null,null,base,null,array[asset]);
        article:=(result->>'id')::uuid;
        rev:=(result->>'revision')::integer;
        assert rev=1;
        assert not ((result->'article') ? 'wordCount');
        assert public.blog_public_list()->>'total'='0';
        assert public.blog_media_public(asset) is null;
        assert public.blog_public_article('practical-ai')->'article'='null'::jsonb;
        begin
          perform public.blog_media_admin(actor,'remove',asset);
          raise exception 'Expected reference protection';
        exception when raise_exception then assert sqlerrm='BLOG_MEDIA_IN_USE'; end;
        begin
          perform public.blog_admin_taxonomy(actor,'category','delete',null,category);
          raise exception 'Expected category protection';
        exception when raise_exception then assert sqlerrm='BLOG_TAXONOMY_IN_USE'; end;
        result:=public.blog_admin_article(actor,'schedule',article,rev,base,now()+interval '1 day',array[asset]);
        assert result->>'state'='scheduled';
        assert public.blog_public_list()->>'total'='0';
        assert public.blog_media_public(asset) is null;
        assert jsonb_array_length(public.blog_public_manifest()->'articles')=0;
        rev:=(result->>'revision')::integer;
        result:=public.blog_admin_article(actor,'publish',article,rev,base,null,array[asset]);
        assert result->>'state'='published';
        assert public.blog_public_list('workflows')->>'total'='1';
        assert public.blog_public_list('','guides')#>>'{categories,0,articleCount}'='1';
        assert jsonb_array_length(public.blog_public_manifest()->'categories')=0;
        assert public.blog_public_article('practical-ai')#>>'{article,title}'='Practical AI Guides';
        assert public.blog_public_article('practical-ai')#>>array['article','mediaDimensions','/blog/media/'||asset,'width']='1200';
        assert public.blog_media_public(asset)->>'width'='1200';
        rev:=(result->>'revision')::integer;
        result:=public.blog_admin_article(actor,'save',article,rev,base||'{"slug":"improved-ai","title":"Draft revision"}',null,array[asset]);
        assert public.blog_public_article('practical-ai')#>>'{article,title}'='Practical AI Guides';
        assert public.blog_public_article('improved-ai')->'article'='null'::jsonb;
        begin
          perform public.blog_admin_article(actor,'publish',article,rev,base,null,array[asset]);
          raise exception 'Expected optimistic concurrency error';
        exception when raise_exception then assert sqlerrm='BLOG_REVISION_CONFLICT'; end;
        rev:=(result->>'revision')::integer;
        result:=public.blog_admin_article(actor,'publish',article,rev,base||'{"slug":"improved-ai","title":"Updated AI Guides"}',null,array[asset]);
        assert public.blog_slug_redirect('practical-ai')='improved-ai';
        assert public.blog_slug_redirect('improved-ai') is null;
        assert public.blog_public_article('practical-ai')->>'redirect'='improved-ai';
        assert public.blog_public_article('improved-ai')#>>'{article,title}'='Updated AI Guides';
        begin
          perform public.blog_admin_article(actor,'publish',article,(result->>'revision')::integer,base,null,array[asset]);
          raise exception 'A previously redirected slug became canonical again';
        exception when raise_exception then assert sqlerrm='BLOG_SLUG_TAKEN'; end;
        assert public.blog_slug_redirect('practical-ai')='improved-ai';
        begin
          perform public.blog_admin_article(actor,'save',null,null,base,null,array[asset]);
          raise exception 'Expected alias reservation';
        exception when raise_exception then assert sqlerrm='BLOG_SLUG_TAKEN'; end;
        result:=public.blog_admin_article(actor,'archive',article,(result->>'revision')::integer);
        assert public.blog_slug_redirect('practical-ai') is null;
        assert public.blog_media_public(asset) is null;
        assert public.blog_public_list()->>'total'='0';
        perform public.blog_admin_article(actor,'delete',article,(result->>'revision')::integer);
        perform public.blog_media_admin(actor,'remove',asset);
        perform public.blog_media_admin(actor,'removed',asset);
      end
      $fixture$;
    `);
  } catch (error) { throw new Error(error.message + '\n' + (error.where??''),{cause:error}); }
  finally { await db.close(); }
});
