import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);

export async function testConcurrentBrowsing(bin,prelude,migrations){
 const root=await mkdtemp(join(tmpdir(),'careers-pg-'));
 const data=join(root,'data');
 const socket=join(root,'socket');
 const pg=(command,args)=>run(join(bin,command),args,{timeout:30_000});
 const sql=async statement=>(await pg('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',socket,'-d','postgres','-c',statement])).stdout.trim();
 let started=false;
 try{
  await mkdir(socket);
  await pg('initdb',['-D',data,'--auth=trust','--no-locale']);
  await pg('pg_ctl',['-D',data,'-l',join(root,'server.log'),'-o',`-k "${socket}" -c listen_addresses= -c max_connections=130`,'-w','start']);
  started=true;
  await sql(prelude);
  for(const migration of migrations)await sql(migration);
  const user='00000000-0000-4000-8000-000000000001';
  await sql(`
   insert into auth.users values('${user}');
   update careers_private.settings set state='live',himalayas_enabled=true where id=true;
   insert into careers_private.jobs(fingerprint,job)
   select lpad(i::text,64,'0'),jsonb_build_object('provider','himalayas','id',i::text,'title','Developer',
    'url','https://himalayas.app/jobs/'||i,'arrangement','remote','countries','["CA"]'::jsonb)
   from generate_series(1,30)i;
   insert into careers_private.available_inventory select fingerprint,now()+interval '5 minutes' from careers_private.jobs;
  `);
  const browse=`select public.careers_available_jobs('${user}',false,true);`;
  const results=await Promise.all(Array.from({length:12},async()=>JSON.parse(await sql(browse))));
  assert.ok(results.every(result=>result.used===2&&result.jobs.length===2));
  assert.equal(new Set(results.flatMap(result=>result.jobs.map(job=>job.fingerprint))).size,2);
  assert.equal(await sql('select count(*) from careers_private.available_allocations'),'2');
  assert.equal(await sql('select count(*) from careers_private.available_selections'),'1');
  assert.equal(await sql('select count(*) from careers_private.discoveries'),'2');
  assert.equal(await sql('select count(*) from careers_private.operations'),'0');
  console.log('12 concurrent PostgreSQL requests returned the same two allocated jobs.');

  const settleUser=randomUUID(),settleId=randomUUID();
  await sql(`
   insert into auth.users values('${settleUser}');
   insert into diamond_wallets(user_id,available_diamonds,reserved_diamonds,burned_diamonds) values('${settleUser}',30,0,0);
   insert into careers_private.entitlements(user_id) values('${settleUser}');
   insert into careers_private.profiles(user_id,profile) values('${settleUser}','{}');
  `);
  const settlement=JSON.parse(await sql(`select public.careers_begin('${settleUser}','${settleId}','cv',10,true)`));
  await sql(`update careers_private.operations set expires_at=clock_timestamp()+interval '2 seconds' where user_id='${settleUser}' and id='${settleId}'`);
  const finishRace=pg('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',socket,'-d','postgres','-c',`
    begin;
    select pg_advisory_xact_lock(hashtextextended('careers:'||'${settleUser}',0));
    select public.careers_finish('${settleUser}','${settleId}','${settlement.lease}','{"name":"settled before expiry"}'::jsonb,false,false);
    select pg_sleep(5);
    commit;
  `]);
  finishRace.catch(()=>{});
  let finishHeld=false;
  for(let attempt=0;attempt<40;attempt++){
   if(Number(await sql("select count(*) from pg_stat_activity where state='active' and query like '%pg_sleep(5)%'"))>0){finishHeld=true;break;}
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(finishHeld,'successful settlement acquired the operation lock before its expiry');
  await new Promise(resolve=>setTimeout(resolve,2100));
  const skipped=JSON.parse(await sql('select public.careers_reconcile_expired(100)'));
  assert.equal(skipped.checked,1);
  assert.equal(skipped.skipped,1,'recovery does not wait for or undo an in-flight settlement');
  await finishRace;
  const replay=JSON.parse(await sql(`select public.careers_finish('${settleUser}','${settleId}','${settlement.lease}','{"name":"lost-response retry"}'::jsonb,false,false)`));
  assert.equal(replay.state,'completed');
  assert.equal(await sql(`select available_diamonds||'|'||reserved_diamonds||'|'||burned_diamonds from diamond_wallets where user_id='${settleUser}'`),'20|0|10');
  assert.equal(await sql(`select count(*) from careers_private.financial_burns where reference=(select financial_reference from careers_private.operations where user_id='${settleUser}' and id='${settleId}')`),'1');
  assert.equal(JSON.parse(await sql('select public.careers_reconcile_expired(100)')).checked,0);
  console.log('PostgreSQL race passed: settlement committed once, recovery skipped its lock, replay did not reburn.');

  const releaseUser=randomUUID(),releaseId=randomUUID();
  await sql(`
   insert into auth.users values('${releaseUser}');
   insert into diamond_wallets(user_id,available_diamonds,reserved_diamonds,burned_diamonds) values('${releaseUser}',30,0,0);
   insert into careers_private.entitlements(user_id) values('${releaseUser}');
   insert into careers_private.profiles(user_id,profile) values('${releaseUser}','{}');
  `);
  const releaseOp=JSON.parse(await sql(`select public.careers_begin('${releaseUser}','${releaseId}','cv',10,true)`));
  await sql(`update careers_private.operations set expires_at=clock_timestamp()-interval '1 second' where user_id='${releaseUser}' and id='${releaseId}'`);
  const recoveryRace=pg('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',socket,'-d','postgres','-c',`
    begin;
    select pg_advisory_xact_lock(hashtextextended('careers:'||'${releaseUser}',0));
    select public.careers_reconcile_expired(100);
    select pg_sleep(1);
    commit;
  `]);
  recoveryRace.catch(()=>{});
  let recoveryHeld=false;
  for(let attempt=0;attempt<40;attempt++){
   if(Number(await sql("select count(*) from pg_stat_activity where state='active' and query like '%pg_sleep(1)%'"))>0){recoveryHeld=true;break;}
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(recoveryHeld,'recovery acquired the operation lock first');
  const lateFinish=pg('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',socket,'-d','postgres','-c',
    `select public.careers_finish('${releaseUser}','${releaseId}','${releaseOp.lease}','{"name":"late result"}'::jsonb,false,false)`]);
  await recoveryRace;
  const lateReceipt=JSON.parse((await lateFinish).stdout.trim());
  assert.equal(lateReceipt.state,'failed');
  assert.equal(await sql(`select available_diamonds||'|'||reserved_diamonds||'|'||burned_diamonds from diamond_wallets where user_id='${releaseUser}'`),'30|0|0');
  assert.equal(await sql(`select count(*) from careers_private.financial_burns where reference=(select financial_reference from careers_private.operations where user_id='${releaseUser}' and id='${releaseId}')`),'0');
  assert.equal(JSON.parse(await sql('select public.careers_reconcile_expired(100)')).checked,0);
  console.log('PostgreSQL race passed: expired no-result operation released once, late finish could not burn or settle.');
  if (process.env.CAREERS_PERF_COMPARE === '1') await compareAllocationLocks(pg, socket, sql, migrations.slice(-2));

 }finally{
  if(started)await pg('pg_ctl',['-D',data,'-m','fast','-w','stop']);
  await rm(root,{recursive:true,force:true});
 }
}

async function compareAllocationLocks(pg, socket, sql, [before, after]) {
 const percentile=(values,fraction)=>values.toSorted((a,b)=>a-b)[Math.ceil(values.length*fraction)-1];
 await sql(`
   update careers_private.jobs set first_discovered_at=clock_timestamp();
   create function public.fixture_allocate(p_user uuid) returns jsonb language plpgsql as $$
   declare started timestamptz:=clock_timestamp(); result jsonb;
   begin
     result:=public.careers_available_jobs(p_user,false,true);
     return jsonb_build_object('used',result->'used','jobs',result->'jobs',
       'dbMs',extract(epoch from clock_timestamp()-started)*1000);
   end $$;
 `);
 for(const [label,migration] of [['baseline',before],['candidate',after]]) {
  const definition=migration.match(/create or replace function public\.careers_available_jobs[\s\S]+?end \$\$;/i);
  assert.ok(definition,'the fixture loaded the actual allocation definition');
  await sql(definition[0]);
  for(const count of [1,10,25,50,100]) {
   const durations=[];
   let wallMs=0;
   for(let trial=0;trial<2;trial++) {
    const users=Array.from({length:count},(_,i)=>({id:randomUUID(),paid:i%2===1}));
    await sql(`insert into auth.users values ${users.map(x=>`('${x.id}')`).join(',')};`);
    const paid=users.filter(x=>x.paid);
    if(paid.length) await sql(`insert into user_subscriptions
      select u,'active',now()-interval '1 day',now()+interval '1 day',p
      from unnest(array[${paid.map(x=>`'${x.id}'::uuid`).join(',')}]) u
      cross join (values ('starter'),('basic')) tiers(p);`);
    const began=performance.now();
    const results=await Promise.all(users.map(async x=>JSON.parse(await sql(`select public.fixture_allocate('${x.id}');`))));
    wallMs+=performance.now()-began;
    for(const [i,x] of users.entries()) {
     const result=results[i];
     assert.equal(result.used,x.paid?10:2);
     assert.equal(new Set(result.jobs.map(j=>j.fingerprint)).size,result.used);
     durations.push(result.dbMs);
    }
   }
   console.log(JSON.stringify({label,concurrency:count,samples:durations.length,
     medianMs:percentile(durations,.5),p95Ms:percentile(durations,.95),allocationsPerSecond:durations.length/(wallMs/1000)}));
  }
  const user=randomUUID();
  await sql(`insert into auth.users values('${user}');`);
  const lockSql="select pg_advisory_xact_lock_shared(hashtextextended('careers:shared-jobs',0));";
  const held=pg('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',socket,'-d','postgres','-c',
    `begin; ${lockSql} select pg_sleep(1.5); commit;`]);
  try {
   let holding=false;
   for(let i=0;i<60;i++) {
    holding=(await sql("select exists(select 1 from pg_stat_activity where wait_event='PgSleep' and query like '%pg_sleep(1.5)%');"))==='t';
    if(holding) break;
    await new Promise(resolve=>setTimeout(resolve,20));
   }
   assert.ok(holding,'the competing reader entered its controlled hold');
   const result=JSON.parse(await sql(`select public.fixture_allocate('${user}');`));
   assert.equal(result.used,2);
   console.log(JSON.stringify({label,controlledSharedHoldMs:1500,allocationDbMs:result.dbMs}));
   if(label==='baseline') assert.ok(result.dbMs>750,'baseline waited for the other reader');
   else assert.ok(result.dbMs<750,'candidate can allocate while an independent reader holds the shared lock');
  } finally { await held; }
 }
 const freshUsers=[randomUUID(),randomUUID()];
 await sql(`insert into auth.users values ${freshUsers.map(id=>`('${id}')`).join(',')};
   insert into careers_private.jobs(fingerprint,job)
     select lpad(i::text,64,'0'),jsonb_build_object('provider','himalayas','url','https://himalayas.app/jobs/'||i)
       from generate_series(31,34) i;
   insert into careers_private.available_inventory
     select fingerprint,now()+interval '5 minutes' from careers_private.jobs where first_discovered_at is null;`);
 const fresh=await Promise.all(freshUsers.map(async id=>JSON.parse(await sql(`select public.fixture_allocate('${id}');`))));
 assert.ok(fresh.every(value=>value.used===2));
 assert.equal(new Set(fresh.flatMap(value=>value.jobs.map(job=>job.fingerprint))).size,4,
   'concurrent first discoveries re-rank and prioritize each still-unseen vacancy');
 const browseUser=randomUUID();
 await sql(`insert into auth.users values('${browseUser}');`);
 const writer=pg('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',socket,'-d','postgres','-c',`
   begin;
   select pg_advisory_xact_lock(hashtextextended('careers:shared-jobs',0));
   insert into careers_private.jobs(fingerprint,job)
     values(lpad('35',64,'0'),'{"provider":"himalayas","url":"https://himalayas.app/jobs/35"}');
   insert into careers_private.available_inventory values(lpad('35',64,'0'),now()+interval '5 minutes');
   select pg_sleep(1.1); commit;`]);
 try {
  let holding=false;
  for(let i=0;i<40;i++) {
   holding=(await sql("select exists(select 1 from pg_stat_activity where wait_event='PgSleep' and query like '%pg_sleep(1.1)%');"))==='t';
   if(holding) break;
   await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.ok(holding,'refresh holds the inventory writer lock');
  const result=JSON.parse(await sql(`select public.fixture_allocate('${browseUser}');`));
  assert.equal(result.used,2);
  assert.ok(result.jobs.some(job=>job.fingerprint==='35'.padStart(64,'0')));
 } finally { await writer; }
 console.log('Native first-discovery races preserved global preference and refresh published atomically.');

}
