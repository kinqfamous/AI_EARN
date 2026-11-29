import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const modulePath = process.env.CAREERS_PGLITE_MODULE;
if (!modulePath) throw Error('Set CAREERS_PGLITE_MODULE to a local PGlite module.');
const { PGlite } = await import(modulePath);
const db = await PGlite.create();
const sql = async statement => (await db.query(statement)).rows[0];
const migration = path => readFile(new URL('../supabase/migrations/' + path + '.sql', import.meta.url), 'utf8');
const legacy = (await migration('202611260007_careers_financial_reconciliation'))
  .match(/create or replace function public\.get_public_diamond_totals\(\)[\s\S]*?\$\$;/)[0];
const rollup = await migration('202611280005_diamond_supply_rollup');
const setup = `
  create role anon; create role authenticated; create role service_role;
  create schema account_closure_private; create schema careers_private; create schema game_private;
  create table public.eligible_chat_earning_events (user_id uuid,chat_request_id uuid,eligible_diamonds bigint);
  create index on eligible_chat_earning_events(user_id,chat_request_id);
  create table public.chat_reward_ledger (user_id uuid,chat_request_id uuid,diamonds bigint);
  create index on chat_reward_ledger(user_id,chat_request_id);
  create table public.chat_reward_requests (user_id uuid,chat_request_id uuid,reward_diamonds bigint, status text, free_reward boolean);
  create table public.referral_reward_ledger (event_type text, diamonds bigint);
  create table public.admin_reward_adjustments (adjustment_type text, diamond_delta bigint);
  create table public.withdrawals (id uuid primary key,status text,completed_at timestamptz,verified_payout_signature text);
  create table public.withdrawal_wallet_ledger (withdrawal_id uuid references public.withdrawals(id),event_type text,burned_delta bigint, unique(withdrawal_id,event_type));
  create table public.prediction_fee_burns (amount bigint);
  create table public.diamond_flip_ledger (burned_delta bigint);
  create table public.platform_wallet_operations (action text,burned_delta bigint);
  create table game_private.diamond_spin_ledger (burned numeric);
  create table game_private.stake_ledger (burned bigint);
  create table account_closure_private.diamond_burns (amount bigint);
  create table careers_private.financial_burns (reference uuid primary key,amount bigint);
`;
const timings = [];
const compare = async stage => {
  const result = (await sql('select public.reconcile_diamond_supply() as report')).report;
  assert.equal(result.matches, true, stage + JSON.stringify(result));
  return result.rolling;
};
function percentile(samples, percentile) {
  return [...samples].sort((a,b)=>a-b)[Math.ceil(samples.length*percentile)-1];
}
async function samples(query, iterations=12) {
  const results=[];
  for(let i=0;i<iterations;i++){
    const started=performance.now();
    await db.exec(query);
    results.push(performance.now()-started);
  }
  return {medianMs:+percentile(results,.5).toFixed(2),p95Ms:+percentile(results,.95).toFixed(2)};
}
const user="'00000000-0000-4000-8000-000000000001'";
const request="'00000000-0000-4000-8000-000000000008'";
try {
  await db.exec(setup);
  await db.exec("create function public.get_public_diamond_totals() returns jsonb language sql as 'select null::jsonb'");
  await assert.rejects(db.exec(rollup), /DIAMOND_SUPPLY_BASELINE_MISMATCH/);
  await db.exec('rollback');
  await db.exec(legacy);
  let before=0;
  for(const size of [10_000,100_000,1_000_000]){
    await db.exec(`insert into eligible_chat_earning_events
      select ${user},md5('request-'||n)::uuid,2 from generate_series(${before+1},${size}) n`);
    before=size;
    await db.exec('analyze');
    const plan = (await db.query('explain (analyze,format json) select sum(eligible_diamonds) from eligible_chat_earning_events')).rows[0]['QUERY PLAN'][0];
    const baseline=await samples('select get_public_diamond_totals()');
    const writeBaseline=await samples('insert into prediction_fee_burns values(1)',35);
    const began=performance.now();
    await db.exec(rollup);
    const backfillMs=+(performance.now()-began).toFixed(1);
    await compare('backfill '+size);
    const afterPlan=(await db.query('explain (analyze,format json) select sum(amounts[1]) from diamond_supply_private.buckets')).rows[0]['QUERY PLAN'][0];
    const candidate=await samples('select get_public_diamond_totals()');
    const writeCandidate=await samples('insert into prediction_fee_burns values(1)',35);
    timings.push({size,baseline,candidate,writeBaseline,writeCandidate,backfillMs,
      oldSourcePlan:plan.Plan.Plans[0]['Node Type'],oldSourceRows:plan.Plan.Plans[0]['Actual Rows'],
      newSourcePlan:afterPlan.Plan.Plans[0]['Node Type'],newSourceRows:afterPlan.Plan.Plans[0]['Actual Rows']});
    await compare('repeated writes');
    if(size!==1_000_000){
      await db.exec('drop schema diamond_supply_private cascade; drop function public.reconcile_diamond_supply();');
      await db.exec(legacy);
    }
  }
  const initial=await compare('initial');
  await db.exec(`begin;
    insert into public.chat_reward_requests values (${user},${request},3,'completed',true);
    insert into public.chat_reward_ledger values (${user},${request},5),(${user},${request},6);
    insert into public.eligible_chat_earning_events values (${user},${request},14);
    insert into public.referral_reward_ledger values ('REFERRAL_COMMISSION',6),('REFERRAL_CLAIM',6);
    insert into public.admin_reward_adjustments values ('support_compensation',8),('support_compensation',-2),('other',100);
    insert into public.withdrawals values (${request},'processing',null,null);
    insert into public.withdrawal_wallet_ledger values (${request},'withdrawal_burn',100),(${request},'withdrawal_reserve',0);
    update public.withdrawals set status='completed',completed_at=now(),verified_payout_signature='synthetic';
    insert into public.diamond_flip_ledger values(5),(0);
    insert into public.platform_wallet_operations values('burn',2),('transfer',0);
    insert into game_private.diamond_spin_ledger values(0.25);
    insert into game_private.stake_ledger values(4),(0);
    insert into account_closure_private.diamond_burns values(7);
    insert into careers_private.financial_burns values(${request},10) on conflict(reference) do nothing;
    insert into careers_private.financial_burns values(${request},10) on conflict(reference) do nothing;
  `);
  const current=await compare('own transaction and duplicate insertion');
  assert.equal(BigInt(current.totalDiamondsMinted)-BigInt(initial.totalDiamondsMinted),28n);
  assert.equal(current.withdrawalDiamondsBurned,'100');
  assert.equal(current.diamondSpinDiamondsBurned,'0.25');
  assert.equal(current.careersDiamondsBurned,'10');
  await db.exec('commit');
  assert.deepEqual(await compare('after deferred commit'),current);
  await db.exec('begin; insert into game_private.stake_ledger values(99); rollback;');
  assert.deepEqual(await compare('after rollback'),current);
  await db.exec(`delete from eligible_chat_earning_events where chat_request_id=${request};
    update withdrawals set status='processing',completed_at=null,verified_payout_signature=null;
    update chat_reward_ledger set diamonds=8 where chat_request_id=${request} and diamonds=5;`);
  const changed=await compare('ledger updates and deletes');
  assert.equal(changed.withdrawalDiamondsBurned,'0');
  assert.equal(changed.totalDiamondsMinted,current.totalDiamondsMinted);
  assert.equal((await sql("select has_function_privilege('anon','public.reconcile_diamond_supply()','execute') as allowed")).allowed,false);
  console.log(JSON.stringify(timings,null,2));
  console.log('Exact rollup, delivery at commit, rollback, retries, historical precedence, revisions and grants verified.');
} finally { await db.close(); }
