import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';

if (process.env.PROMPT_TEST_TARGET!=='disposable-local-postgres') throw new Error('Set PROMPT_TEST_TARGET=disposable-local-postgres.');
const socket='/tmp/aiearn-spin-pg';
let database='postgres';
const env={PATH:process.env.PATH,PGCONNECT_TIMEOUT:'3'};
const args=()=>['-X','-qAt','-h',socket,'-p','55483','-U',userInfo().username,'-d',database,'-v','ON_ERROR_STOP=1','-c',"set timezone='Pacific/Auckland'",'-f','-'];
function sql(input) {
  const result=spawnSync('psql',args(),{input,env,encoding:'utf8',timeout:20000});
  if (result.status!==0) throw result.error ?? Error(result.stderr);
  return result.stdout.trim();
}
function parallel(input) {
  return new Promise((resolve,reject)=>{
    const running=spawn('psql',args(),{env});
    let out='',error='';
    running.stdout.on('data',data=>{out+=data;});
    running.stderr.on('data',data=>{error+=data;});
    running.on('error',reject);
    running.on('close',status=>resolve({status,out:out.trim(),error}));
    running.stdin.end(input);
  });
}
assert.equal(sql('show data_directory'),socket+'/data');
assert.equal(sql('show listen_addresses'),'');
const target='prompt_test_'+randomUUID().replaceAll('-','');
sql('create database '+target);
database=target;
try {
  sql(readFileSync('tests/sql/free_reward_policy_bootstrap.sql','utf8'));
  sql(`create table public.test_prompt_restricted(id uuid primary key);
    create function public.admin_user_is_restricted(p_user uuid) returns boolean language sql stable
      as $$select exists(select 1 from public.test_prompt_restricted where id=p_user)$$;`);
  sql(readFileSync('supabase/migrations/202611210008_prompt_library.sql','utf8'));
  sql(readFileSync('supabase/migrations/202611260008_prompt_library_server_pagination.sql','utf8'));
  sql(readFileSync('tests/sql/prompt_library.sql','utf8'));
  console.log('PASS metadata, RLS grants, Free and paid access, expiry, UTC reset, favorites, chat-linked analytics, generation modes and administrator audit');
  console.log('PASS 15-item server pagination for short, exact, and multi-page datasets, search/category filters, ordering, stable page numbers, and duplicate-free coverage');
  const actor=randomUUID();
  sql(`insert into auth.users values('${actor}');`);
  const prompts=JSON.parse(sql("select json_agg(id) from (select id from prompt_private.prompts where state='published' limit 5) p"));
  const results=await Promise.all(prompts.map(id=>parallel(`select public.prompt_library_action('${actor}','${id}','open')`)));
  assert.equal(results.filter(row=>row.status===0).length,2);
  assert.ok(results.filter(row=>row.status!==0).every(row=>/PROMPT_LIMIT/.test(row.error)));
  const locked=sql(`select count(*) from prompt_private.unlocks where user_id='${actor}'`);
  assert.equal(locked,'2');
  const day=sql('select prompt_private.day()-2');
  const batches=await Promise.all(Array.from({length:4},()=>parallel(`select public.prompt_library_begin('${day}')`)));
  assert.ok(batches.every(row=>row.status===0));
  assert.equal(batches.filter(row=>JSON.parse(row.out).lease).length,1);
  console.log('PASS concurrent Free unlocks and concurrent daily batch leasing');
} finally {
  database='postgres';
  sql('drop database '+target);
}
