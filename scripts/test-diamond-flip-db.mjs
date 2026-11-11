import { spawn, spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { randomUUID, createHash, createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

// Never honor DATABASE_URL, Supabase credentials, arbitrary hosts or PG service files.
if (process.env.DIAMOND_FLIP_TEST_TARGET !== 'disposable-local-postgres') throw new Error('Set DIAMOND_FLIP_TEST_TARGET=disposable-local-postgres. This test only uses the dedicated /tmp Unix socket.');
const socket = '/tmp/diamond-flip-pg';
const binary = '/usr/lib/postgresql/18/bin/psql';
const user = userInfo().username;
const env = { PATH: process.env.PATH, HOME: process.env.HOME, PGCONNECT_TIMEOUT: '3' };
let database = 'postgres';
const args = () => ['-X','-qAt','-h',socket,'-p','55478','-U',user,'-d',database,'-v','ON_ERROR_STOP=1'];
function sql(query) {
 const run = spawnSync(binary,[...args(),'-c',query],{env,encoding:'utf8',timeout:30000});
 if(run.error) throw run.error;
 if(run.status!==0) throw new Error(run.stderr || 'PostgreSQL test failed');
 return run.stdout.trim();
}
function file(path) {
 const run = spawnSync(binary,[...args(),'-f',path],{env,encoding:'utf8',timeout:90000});
 if(run.error) throw run.error;
 if(run.status!==0) throw new Error(`${path}: ${run.stderr}\n${run.stdout.slice(-2000)}`);
}
function parallelSql(query) {
 return new Promise((resolve,reject)=>{
  const proc=spawn(binary,[...args(),'-c',query],{env});let stdout='',stderr='';
  proc.stdout.on('data',data=>stdout+=data);proc.stderr.on('data',data=>stderr+=data);
  proc.on('error',reject);proc.on('close',code=>resolve({ok:code===0,stdout:stdout.trim(),stderr}));
 });
}
const dataDirectory=sql('show data_directory');
assert.equal(dataDirectory,'/tmp/diamond-flip-pg/data','refuse any other cluster');
assert.equal(sql('show listen_addresses'),'','test cluster must have no network listener');
const testDatabase=`diamond_flip_${randomUUID().replaceAll('-','')}`;
sql(`create database ${testDatabase}`);database=testDatabase;
let checks=0;
try {
 file('tests/sql/diamond_flip_bootstrap.sql');
 file('supabase/migrations/202611100001_diamond_flip.sql');
 file('supabase/migrations/202611100002_diamond_flip_configurable_fees.sql');
 file('tests/sql/diamond_flip_staging_before_fix.sql');
 file('supabase/migrations/202611100003_diamond_flip_staging_availability.sql');
 file('tests/sql/diamond_flip_staging.sql');
 file('supabase/migrations/202611100004_diamond_flip_shared_database_access.sql');
 file('tests/sql/diamond_flip.sql');
 file('tests/sql/diamond_flip_fees.sql');
 console.log('PASS: legacy financial migration, transactional accounting, cooldown and security scenarios');checks++;
 file('supabase/migrations/202611100005_diamond_flip_three_state_launch.sql');
 sql(`insert into auth.users(id) values('79999999-9999-4999-8999-999999999999'); select diamond_flip_accept_terms('79999999-9999-4999-8999-999999999999',(select terms_version from diamond_flip_config where id=1))`);
 file('supabase/migrations/202611100006_diamond_flip_ui_terms_and_global_stats.sql');
 file('tests/sql/diamond_flip_shared_database.sql');
 console.log('PASS: shared Active / Coming Soon / Paused schedule, recovery, RPC restrictions and no tester enrollment');checks++;
 file('tests/sql/diamond_flip_reinvestment.sql');
 console.log('PASS: default ON, persistent saved OFF/ON, idempotent preference saves and prospective reinvestment accounting');checks++;
 const acceptanceUser=randomUUID();
 sql(`insert into auth.users(id) values('${acceptanceUser}'); insert into diamond_wallets(user_id,available_diamonds) values('${acceptanceUser}',1000);`);
 const acceptanceVersion=sql('select terms_version from diamond_flip_config where id=1');
 const acceptanceTime=()=>sql(`select accepted_at::text from diamond_flip_terms_acceptances where user_id='${acceptanceUser}' and version='${acceptanceVersion}'`);
 let acceptanceResults=await Promise.all(Array.from({length:6},()=>parallelSql(`select diamond_flip_accept_terms('${acceptanceUser}','${acceptanceVersion}')`)));
 assert.ok(acceptanceResults.every(result=>result.ok),'concurrent acceptance requests all complete idempotently');
 const storedAcceptanceTime=acceptanceTime();
 assert.ok(storedAcceptanceTime,'acceptance is persisted with a server timestamp');
 assert.equal(sql(`select count(*) from diamond_flip_terms_acceptances where user_id='${acceptanceUser}'`),'1','the unique user/version acceptance row is stored once');
 acceptanceResults=await Promise.all([1,2].map(()=>parallelSql(`select diamond_flip_accept_terms('${acceptanceUser}','${acceptanceVersion}')`)));
 assert.ok(acceptanceResults.every(result=>result.ok));assert.equal(acceptanceTime(),storedAcceptanceTime,'retries preserve the original timestamp');
 assert.equal(JSON.parse(sql(`select diamond_flip_snapshot('${acceptanceUser}')`)).termsAccepted,true,'a fresh database read recognizes the accepted current version');
 const nextAcceptanceVersion='diamond-terms-regression-v2';
 sql(`insert into diamond_flip_terms(version,body) values('${nextAcceptanceVersion}','Regression test terms v2'); update diamond_flip_config set terms_version='${nextAcceptanceVersion}' where id=1`);
 assert.equal(JSON.parse(sql(`select diamond_flip_snapshot('${acceptanceUser}')`)).termsAccepted,false,'publishing a new version requires renewed acceptance');
 sql(`update diamond_flip_config set terms_version='${acceptanceVersion}' where id=1`);
 console.log('PASS: terms acceptance persists across connections, is concurrent/idempotent, and new versions require consent');checks++;
 const provider=randomUUID(),admin=randomUUID(),traders=Array.from({length:6},()=>randomUUID());
 const all=[provider,admin,...traders];
 sql(`insert into auth.users(id) values ${all.map(id=>`('${id}')`).join(',')}; insert into diamond_wallets(user_id,available_diamonds) select id,1000 from auth.users on conflict(user_id) do nothing; insert into admin_staff_roles values('${admin}','super_admin'); update diamond_flip_config set state='coming_soon',visible=true,armed=true,readiness_approved=true,audience='everyone',launch_at=clock_timestamp()-interval '1 second'; select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config where id=1)) from auth.users; select diamond_flip_liquidity('${provider}','${randomUUID()}','deposit',100,true,true);`);
 const preference=user=>JSON.parse(sql(`select diamond_flip_snapshot('${user}')`)).position.autoReinvest;
 assert.equal(preference(traders[0]),true,'a user without a saved preference defaults ON');
 sql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','mode',0,false,false)`);
 assert.equal(preference(provider),false,'committed OFF survives opening a fresh database connection');
 assert.equal(preference(provider),false,'another fresh authenticated account read retains OFF');
 sql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','mode',0,true,false)`);
 assert.equal(preference(provider),true,'committed ON survives opening a fresh database connection');
 console.log('PASS: saved OFF and ON survive independent committed connections; absent preference remains ON');checks++;
 const supply=()=>BigInt(sql(`select (select sum(available_diamonds+reserved_diamonds) from diamond_wallets)+(select equity+claimable+withdrawals from diamond_flip_pool)+(select coalesce(sum(burned_delta),0) from diamond_flip_ledger)`));
 const baseline=supply();
 const commitments=traders.map(u=>JSON.parse(sql(`select diamond_flip_prepare('${u}',true)`)));
 let responses=await Promise.all(traders.map((u,i)=>parallelSql(`select diamond_flip_accept('${u}','${commitments[i].id}',10,'heads','${'23'.repeat(32)}',true)`)));
 const rejectedIndex=responses.findIndex(r=>!r.ok);
 assert.equal(responses.filter(r=>r.ok).length,5,'six 9-risk flips must not bypass combined 50 budget');
 assert.equal(sql('select exposure from diamond_flip_pool'),'45');
 assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 assert.equal(supply(),baseline);
 console.log('PASS: six independent concurrent bet connections accept exactly five; total risk 45 <= 50');checks++;
 const mutationResults=await Promise.all([
  parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','withdraw',1,true,false)`),
  parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','mode',0,false,false)`),
  parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','deposit',1,true,true)`),
 ]);
 assert.ok(mutationResults.every(r=>!r.ok && r.stderr.includes('Accepted flips must settle')));
 console.log('PASS: concurrent withdrawal, mode change and deposit cannot change accepted ownership');checks++;
 const accepted=JSON.parse(sql(`select json_agg(id) from diamond_flip_flips where status='accepted'`));
 responses=await Promise.all([...accepted,...accepted].map(id=>parallelSql(`select diamond_flip_finalize('${id}')`)));
 assert.ok(responses.every(r=>r.ok));assert.equal(sql('select exposure from diamond_flip_pool'),'0');
 assert.equal(sql(`select count(*) from diamond_flip_ledger where event_type='settlement'`),'5');
 assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');assert.equal(supply(),baseline);
 const proofs=JSON.parse(sql(`select json_agg(json_build_object('id',id,'commitment',commitment,'seed',seed_reveal,'client',client_seed,'outcome',outcome)) from diamond_flip_flips where status='completed'`));
 for(const proof of proofs){const seed=Buffer.from(proof.seed,'hex');assert.equal(createHash('sha256').update(seed).digest('hex'),proof.commitment);const bit=createHmac('sha256',seed).update(`diamond-flip:v1:${proof.id}:${proof.client}`).digest()[0]&1;assert.equal(bit?'tails':'heads',proof.outcome);}
 console.log('PASS: concurrent duplicate settlements credit/burn once and conserve all diamonds');checks++;
 const key=randomUUID();
 responses=await Promise.all([1,2].map(()=>parallelSql(`select diamond_flip_liquidity('${provider}','${key}','withdraw',20,true,false)`)));
 assert.ok(responses.every(r=>r.ok));assert.equal(sql('select count(*) from diamond_flip_withdrawals'),'1');assert.equal(supply(),baseline);
 console.log('PASS: simultaneous identical withdrawal requests redeem shares once');checks++;
 const equity=BigInt(sql('select equity from diamond_flip_pool'));const amount=equity*3n/4n;
 responses=await Promise.all([1,2].map(()=>parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','withdraw',${amount},true,false)`)));
 assert.equal(responses.filter(r=>r.ok).length,1);assert.equal(supply(),baseline);
 console.log('PASS: simultaneous distinct withdrawals cannot spend the same position twice');checks++;
 sql(`update diamond_flip_config set state='paused',audience='subscribers'; update diamond_flip_withdrawals set requested_at=requested_at-interval '25 hours',eligible_at=eligible_at-interval '25 hours'`);
 responses=await Promise.all([parallelSql('select diamond_flip_tick()'),parallelSql('select diamond_flip_tick()'),parallelSql(`update diamond_wallets set available_diamonds=available_diamonds+7 where user_id='${provider}'`)]);
 assert.ok(responses.every(r=>r.ok));assert.equal(sql('select withdrawals from diamond_flip_pool'),'0');assert.equal(supply(),baseline+7n);
 assert.equal(sql(`select count(*) from diamond_flip_ledger where event_type='withdrawal_completed'`),'2');
 assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 console.log('PASS: simultaneous schedulers and unrelated wallet credit preserve exactly-once release during pause/expiry');checks++;
 // Race an actual known loss against withdrawal, then wager acceptance against withdrawal.
 sql(`update diamond_flip_config set state='active',audience='everyone'; select diamond_flip_liquidity('${provider}','${randomUUID()}','deposit',100,true,true)`);
 const raceUser=traders[rejectedIndex];
 const raceFlip=commitments[rejectedIndex].id;
 const losingChoice=sql(`select case when get_byte(extensions.hmac(convert_to('diamond-flip:v1:${raceFlip}:${'23'.repeat(32)}','UTF8'),seed,'sha256'),0)&1=0 then 'tails' else 'heads' end from game_private.diamond_flip_seeds where flip_id='${raceFlip}'`);
 sql(`select diamond_flip_accept('${raceUser}','${raceFlip}',10,'${losingChoice}','${'23'.repeat(32)}',true)`);
 responses=await Promise.all([parallelSql(`select diamond_flip_finalize('${raceFlip}')`),parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','withdraw',1,true,false)`)]);
 assert.ok(responses[0].ok);assert.ok(responses[1].ok||responses[1].stderr.includes('Accepted flips must settle'));
 assert.equal(supply(),baseline+7n);assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 responses=await Promise.all([parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','mode',0,false,false)`),parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','withdraw',1,true,false)`)]);
 assert.ok(responses.every(r=>r.ok));assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 const newUser=randomUUID();sql(`insert into auth.users values('${newUser}');insert into diamond_wallets(user_id,available_diamonds)values('${newUser}',1000);select diamond_flip_accept_terms('${newUser}',(select terms_version from diamond_flip_config where id=1))`);
 const nextFlip=JSON.parse(sql(`select diamond_flip_prepare('${newUser}',true)`)).id;
 const raceBaseline=supply();
 responses=await Promise.all([parallelSql(`select diamond_flip_accept('${newUser}','${nextFlip}',10,'heads','${'45'.repeat(32)}',true)`),parallelSql(`select diamond_flip_liquidity('${provider}','${randomUUID()}','withdraw',1,true,false)`)]);
 assert.ok(responses[0].ok);assert.ok(responses[1].ok||responses[1].stderr.includes('Accepted flips must settle'));
 sql(`select diamond_flip_finalize('${nextFlip}')`);assert.equal(supply(),raceBaseline);assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 console.log('PASS: withdrawal races with loss settlement, mode change, and new wager acceptance preserve backing and ownership');checks++;
 // Stress many providers, fractional ownership, mixed modes, 1000 accepted settlements.
 const many=Array.from({length:40},()=>randomUUID());
 sql(`update diamond_flip_config set state='active',audience='everyone'; insert into auth.users(id) values ${many.map(id=>`('${id}')`).join(',')}; insert into diamond_wallets(user_id,available_diamonds) select id,10000 from auth.users where id in (${many.map(id=>`'${id}'`).join(',')}); select diamond_flip_accept_terms(id,(select terms_version from diamond_flip_config where id=1)) from auth.users;`);
 many.forEach((u,i)=>sql(`select diamond_flip_liquidity('${u}','${randomUUID()}','deposit',${500+i},${i%2===0},true)`));
 const stressBaseline=supply();
 sql(`do $$declare i integer; f uuid; u uuid:='${many[0]}'; begin for i in 1..1000 loop update diamond_flip_flips set accepted_at=clock_timestamp()-interval '3 seconds' where user_id=u and status='completed' and accepted_at>clock_timestamp()-interval '3 seconds'; f:=(diamond_flip_prepare(u,true)->>'id')::uuid; perform diamond_flip_accept(u,f,10,case when i%2=0 then 'heads' else 'tails' end,repeat('34',32),true); perform diamond_flip_finalize(f); if not game_private.diamond_flip_reconciled() then raise exception 'Stress reconciliation failure';end if; end loop;end$$`);
 assert.equal(supply(),stressBaseline);assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 console.log('PASS: 40 new providers, mixed reinvest modes, 1000 flips, per-flip reconciliation and global conservation');checks++;
 // Small per-flip fractional gains can stay invested; create one real whole-diamond gain for claim tests.
 const finalTrader=many[0];
 sql(`update diamond_flip_flips set accepted_at=clock_timestamp()-interval '3 seconds' where user_id='${finalTrader}' and accepted_at>clock_timestamp()-interval '3 seconds'`);
 const profitFlip=JSON.parse(sql(`select diamond_flip_prepare('${finalTrader}',true)`)).id;
 const profitSeed='67'.repeat(32);
 const losingSide=sql(`select case when get_byte(extensions.hmac(convert_to('diamond-flip:v1:${profitFlip}:${profitSeed}','UTF8'),seed,'sha256'),0)&1=0 then 'tails' else 'heads' end from game_private.diamond_flip_seeds where flip_id='${profitFlip}'`);
 sql(`select diamond_flip_accept('${finalTrader}','${profitFlip}',1000,'${losingSide}','${profitSeed}',true);select diamond_flip_finalize('${profitFlip}')`);
 assert.equal(supply(),stressBaseline);
 // Independent concurrent claim requests use one accepted server quote.
 const claimUser=many[1];
 const claimQuote=JSON.parse(sql(`select diamond_flip_claim_preview('${claimUser}')`));
 const claimBefore=BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${claimUser}'`));
 const claimSupply=supply();
 responses=await Promise.all(Array.from({length:6},()=>parallelSql(`select diamond_flip_claim('${claimUser}','${claimQuote.id}')`)));
 assert.ok(responses.every(r=>r.ok));
 assert.ok(responses.every(r=>JSON.parse(r.stdout).net===claimQuote.net));
 assert.equal(BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${claimUser}'`)),claimBefore+BigInt(claimQuote.net));
 assert.equal(sql(`select count(*) from diamond_flip_ledger where operation_key='claim:${claimQuote.id}'`),'1');
 assert.equal(supply(),claimSupply);assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 console.log('PASS: six simultaneous profit claims return one stored net credit and one fee burn');checks++;
 // Race admin fee update against quote acceptance: either old confirmed rate or a safe rejection.
 const otherClaimUser=many[3];
 const otherQuote=JSON.parse(sql(`select diamond_flip_claim_preview('${otherClaimUser}')`));
 const otherBefore=BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${otherClaimUser}'`));
 const otherSupply=supply();
 responses=await Promise.all([parallelSql(`select diamond_flip_claim('${otherClaimUser}','${otherQuote.id}')`),parallelSql(`select diamond_flip_admin('${admin}','{"claim_fee_bps":2000}','Concurrent fee update test')`)]);
 assert.ok(responses[1].ok);
 if(responses[0].ok){assert.equal(JSON.parse(responses[0].stdout).feeBps,1000);assert.equal(BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${otherClaimUser}'`)),otherBefore+BigInt(otherQuote.net));}
 else{assert.ok(responses[0].stderr.includes('Claim preview changed'));assert.equal(BigInt(sql(`select available_diamonds from diamond_wallets where user_id='${otherClaimUser}'`)),otherBefore);}
 assert.equal(supply(),otherSupply);assert.equal(sql('select game_private.diamond_flip_reconciled()'),'t');
 console.log('PASS: concurrent fee change never silently alters a confirmed claim');checks++;
 console.log(`PASS: ${checks} database scenario groups. Minimal existing-schema fixture; full Supabase migration chain still needs staging validation.`);
} finally {
 database='postgres';sql(`drop database ${testDatabase} with (force)`);
}
