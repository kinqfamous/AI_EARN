import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

// This harness NEVER links to or accepts the URL/credentials of an existing database.
if(process.env.DIAMOND_FLIP_TEST_TARGET!=='disposable-full-supabase')throw new Error('Opt in with DIAMOND_FLIP_TEST_TARGET=disposable-full-supabase');
if(['DATABASE_URL','PGSERVICE','PGSERVICEFILE','SUPABASE_DB_URL'].some(k=>process.env[k]))throw new Error('Unset external PostgreSQL connection overrides');
const environment={PATH:process.env.PATH,HOME:process.env.HOME,DO_NOT_TRACK:'1'};
const root=resolve('.'),directory=mkdtempSync(join(tmpdir(),'diamond-flip-full-'));
// Supabase normalizes/truncates project identifiers beyond 30 characters.
// Keep the generated name within that limit so the isolation guard compares
// the exact Docker Compose project name instead of failing after startup.
const project='flip-'+randomUUID().replaceAll('-','').slice(0,24);
const container='supabase_db_'+project;
let started=false;
function command(binary,args,options={}){
 const r=spawnSync(binary,args,{env:environment,encoding:'utf8',timeout:120000,...options});
 // CLI startup can print credentials. Never emit its raw stdout/stderr.
 if(r.status!==0&&binary==='docker'&&args[0]==='exec'&&r.stderr)process.stderr.write(r.stderr.slice(-5000));
 if(r.error||r.status!==0)throw new Error(`${binary} ${args[0]} failed (${r.error?.code||r.status}); no integration pass claimed`);
 return r.stdout;
}
const sql=query=>command('docker',['exec','-i',container,'psql','-X','-qAt','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{input:query});
const parallel=query=>new Promise((resolveResult,reject)=>{
 const p=spawn('docker',['exec','-i',container,'psql','-X','-qAt','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{env:environment});
 let stdout='',stderr='';p.stdout.on('data',x=>stdout+=x);p.stderr.on('data',x=>stderr+=x);p.on('error',reject);
 p.on('close',code=>resolveResult({ok:code===0,stdout:stdout.trim(),stderr}));p.stdin.end(query);
});
try{
 command('docker',['info','--format','{{.ServerVersion}}']);
 mkdirSync(join(directory,'supabase'));
 cpSync(join(root,'supabase/migrations'),join(directory,'supabase/migrations'),{recursive:true});
 cpSync(join(root,'supabase/functions'),join(directory,'supabase/functions'),{recursive:true});
 let config=readFileSync(join(root,'supabase/config.toml'),'utf8').replace(/^project_id\s*=.*$/m,`project_id = "${project}"`);
 // Separate project and ports; never read the repository's .env or project link.
 let port=22000+Math.floor(Math.random()*1000)*10;
 config=config.replace(/^(port|shadow_port|inspector_port)\s*=\s*\d+/gm,(_,key)=>`${key} = ${port++}`);
 writeFileSync(join(directory,'supabase/config.toml'),config);
 const cli=join(root,'node_modules/.bin/supabase');
 console.log('Starting a fresh isolated Supabase project; CLI output withheld to protect generated local keys.');
 command(cli,['start','--workdir',directory],{cwd:directory});
 // Verify isolation before reset or cleanup. A CLI that ignores --workdir must
 // never reset or stop the developer's existing local Supabase project.
 assert.equal(command('docker',['inspect','--format','{{.Name}}',container]).trim(),`/${container}`);
 started=true;
 command(cli,['db','reset','--local','--no-seed','--workdir',directory],{cwd:directory});
 assert.equal(sql('select current_database()').trim(),'postgres');
 assert.equal(sql("select to_regprocedure('public.diamond_flip_reconciliation(uuid)') is not null").trim(),'t');
 console.log('PASS full applicable migration chain, including historical totals and audit remediation');
 sql(readFileSync(join(root,'tests/sql/diamond_flip_remediation.sql'),'utf8'));
 console.log('PASS actual SQL remediation, independent conservation, rollback, ownership, grants and profile scenarios');
 // Committed fixture specifically for multi-connection races; confined to this generated container.
 sql(readFileSync(join(root,'tests/sql/diamond_flip_concurrency_setup.sql'),'utf8'));
 const provider='f1000000-0000-4000-8000-000000000001';
 const supply=()=>sql('select (select sum(available_diamonds::numeric+reserved_diamonds)from diamond_wallets)+(select equity::numeric+claimable+withdrawals from diamond_flip_pool)+(select coalesce(sum(burned_delta),0)from diamond_flip_ledger)').trim();
 let baseline=supply();
 sql(`select diamond_flip_prepare(id,true) from auth.users where email like 'flip-race-trader-%@example.invalid'`);
 // Preparation order is independent; pair by stored owner, not array ordering.
 const pairs=JSON.parse(sql(`select json_agg(json_build_object('id',id,'user',user_id)) from diamond_flip_flips where status='prepared'`));
 let results=await Promise.all(pairs.map(f=>parallel(`select diamond_flip_accept('${f.user}','${f.id}',10,'heads',repeat('ab',32),true,false,1000)`)));
 assert.equal(results.filter(r=>r.ok).length,5,'50% combined risk admits five net-9 wagers against equity 100');
 const accepted=JSON.parse(sql("select json_agg(id) from diamond_flip_flips where status='accepted'"));
 results=await Promise.all([...accepted,...accepted].map(id=>parallel(`select diamond_flip_finalize('${id}')`)));assert.ok(results.every(r=>r.ok));
 assert.equal(sql("select count(*) from diamond_flip_ledger where event_type='settlement'").trim(),'5');
 assert.equal(sql('select game_private.diamond_flip_reconciled()').trim(),'t');
 const key=randomUUID();results=await Promise.all([1,2].map(()=>parallel(`select diamond_flip_liquidity('${provider}','${key}','withdraw',1,true,false)`)));assert.ok(results.every(r=>r.ok));
 assert.equal(sql('select count(*) from diamond_flip_withdrawals').trim(),'1');
 assert.equal(supply(),baseline);
 const claimTrader=randomUUID();
 sql(`select diamond_flip_set_preference('${provider}','${randomUUID()}',false,1); insert into auth.users(id,email)values('${claimTrader}','flip-claim-race@example.invalid');insert into diamond_wallets(user_id,available_diamonds)values('${claimTrader}',1000)on conflict(user_id)do update set available_diamonds=1000;select diamond_flip_accept_terms('${claimTrader}',(select terms_version from diamond_flip_config where id=1));`);
 baseline=supply();
 const claimFlip=JSON.parse(sql(`select diamond_flip_prepare('${claimTrader}',true)`)).id;
 const side=sql(`select case when get_byte(extensions.hmac(convert_to('diamond-flip:v1:${claimFlip}:${'cd'.repeat(32)}','UTF8'),seed,'sha256'),0)&1=0 then 'tails' else 'heads' end from game_private.diamond_flip_seeds where flip_id='${claimFlip}'`).trim();
 sql(`select diamond_flip_accept('${claimTrader}','${claimFlip}',10,'${side}','${'cd'.repeat(32)}',true,false,1000);select diamond_flip_finalize('${claimFlip}')`);
 const quote=JSON.parse(sql(`select diamond_flip_claim_preview('${provider}')`));
 sql("update diamond_flip_config set state='paused',audience='subscribers'");
 const claimBefore=BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${provider}'`).trim());
 results=await Promise.all(Array.from({length:6},()=>parallel(`select diamond_flip_claim('${provider}','${quote.id}')`)));assert.ok(results.every(r=>r.ok));
 assert.equal(BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${provider}'`).trim()),claimBefore+BigInt(quote.net));
 assert.equal(sql(`select count(*) from diamond_flip_ledger where operation_key='claim:${quote.id}'`).trim(),'1');assert.equal(supply(),baseline);
 console.log('PASS six simultaneous claims during emergency pause and ineligible subscription state, one net credit and fee burn');
 sql("update diamond_flip_withdrawals set requested_at=statement_timestamp()-interval '24 hours',eligible_at=statement_timestamp(); update diamond_flip_config set state='paused',audience='subscribers'");
 const releaseBefore=BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${provider}'`).trim());
 results=await Promise.all([parallel('select diamond_flip_tick()'),parallel('select diamond_flip_tick()')]);assert.ok(results.every(r=>r.ok));
 assert.equal(sql('select game_private.diamond_flip_reconciled_deep()').trim(),'t');
 assert.equal(supply(),baseline);
 assert.equal(sql("select count(*) from diamond_flip_ledger where event_type='withdrawal_completed'").trim(),'1');
 assert.equal(BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${provider}'`).trim()),releaseBefore+1n);
 console.log('PASS actual concurrent acceptance, duplicate settlement, withdrawal reservation and due scheduler races');
 if(process.env.DIAMOND_FLIP_PROFILE==='1'){const plan=sql(readFileSync(join(root,'tests/sql/diamond_flip_profile.sql'),'utf8'));writeFileSync('/tmp/diamond-flip-profile.json.log',plan);console.log('Profile plans saved under /tmp/diamond-flip-profile.json.log');}
 console.log('Full database checks completed. Additional production-deployment and real-browser verification remains separate.');
}finally{
 if(started){try{command(join(root,'node_modules/.bin/supabase'),['stop','--no-backup','--workdir',directory],{cwd:directory});}catch{console.error(`Cleanup needs attention for disposable project ${project}; no shared project was targeted.`);}}
 rmSync(directory,{recursive:true,force:true});
}
