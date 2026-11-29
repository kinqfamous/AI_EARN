// Isolated SQL only. No external databases or mail transports are used.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

if (!process.env.PERFORMANCE_PGLITE_MODULE) throw Error('Set PERFORMANCE_PGLITE_MODULE to a local PGlite installation.');
const { PGlite } = await import(process.env.PERFORMANCE_PGLITE_MODULE);
const db = await PGlite.create();
const readSql = name => readFile(new URL('../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8');
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = uuid(90000);
const oldBilling = await readSql('202610310001_subscription_rewards_promotions');
const oldEmail = await readSql('202611030001_email_system');
const definition = (code, name) => {
  const match = code.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?end \\$\\$;`, 'i'));
  assert.ok(match, name);
  return match[0];
};
const query = async (statement, values = []) => (await db.query(statement, values)).rows;
const median = values => values.toSorted((a,b) => a-b)[Math.floor(values.length/2)];
const sample = async action => {
  const times = [];
  let value;
  for(let i=0;i<7;i++) {
    const start = performance.now();
    value = await action();
    times.push(performance.now()-start);
  }
  return { value, medianMs: +median(times).toFixed(2), p95Ms: +Math.max(...times).toFixed(2) };
};
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table admin_staff_roles(user_id uuid,role text);
    insert into admin_staff_roles values('${actor}','super_admin');
    create table subscription_promotions(id uuid primary key, name text, description text, discount_type text, discount_value numeric,
      start_at timestamptz,end_at timestamptz,status text,promo_code text,visibility text,banner_text text,max_redemptions int,per_user_limit int,
      created_at timestamptz,updated_at timestamptz,created_by uuid,version int);
    create table subscription_promotion_plans(promotion_id uuid,plan_id text,primary key(promotion_id,plan_id));
    create table subscription_promotion_redemptions(id int primary key,promotion_id uuid,payment_id uuid,discount_amount_usd_cents int,redeemed_at timestamptz);
    create index on subscription_promotion_redemptions(promotion_id,redeemed_at desc);
    create table subscription_promotion_audit(id int,created_at timestamptz,before_state jsonb);
    create table crypto_payments(intent_id uuid,amount_usdc_base_units bigint);
    create table email_campaigns(id int primary key,status text,scheduled_at timestamptz,completed_at timestamptz);
    create table campaign_recipients(campaign_id int,user_id int,status text,unique(campaign_id,user_id));
  `);
  await db.exec(definition(oldBilling,'get_admin_subscription_promotion_metrics'));
  await db.exec(await readSql('202611280002_admin_promotion_pages'));
  const callPage = async (offset=0, search='', status=null, metrics=true) =>
    (await query('select public.get_admin_subscription_promotion_page($1,$2,$3,$4,$5) as value',[actor,offset,search,status,metrics]))[0].value;
  for (const size of [100,1000,10000]) {
    await db.exec(`
      truncate subscription_promotion_audit,subscription_promotion_redemptions,subscription_promotion_plans,subscription_promotions;
      insert into subscription_promotions
       select md5(i::text)::uuid,'Promotion '||i,repeat('description ',8),'percentage',10,now(),now()+interval '1 day',
       'draft','CODE'||i,'public','Banner',null,null,now(),now(),'${actor}',1 from generate_series(1,${size}) i;
      update subscription_promotions set promo_code='FIND-REDEEMED' where id=md5('1')::uuid;
      insert into subscription_promotion_plans select id,p from subscription_promotions cross join (values ('starter'),('basic')) t(p);
      insert into subscription_promotion_redemptions select i,md5('1')::uuid,null,100,now() from generate_series(1,250) i;
      insert into subscription_promotion_audit select i,now(),jsonb_build_object('prior',repeat('a',100)) from generate_series(1,200) i;
    `);
    const before = await sample(async () => {
      const promotions = await query('select * from subscription_promotions order by created_at desc');
      const redemptions = await query('select * from subscription_promotion_redemptions order by redeemed_at desc limit 200');
      const audits = await query('select * from subscription_promotion_audit order by created_at desc limit 200');
      const metrics = (await query('select get_admin_subscription_promotion_metrics($1) as value',[actor]))[0].value;
      const mappings = await query('select * from subscription_promotion_plans');
      return { promotions: promotions.map(row => ({
        ...row, planIds: mappings.filter(m => m.promotion_id===row.id).map(m=>m.plan_id),
      })), redemptions, audits, metrics };
    });
    const after = await sample(() => callPage());
    assert.equal(after.value.promotions.length,25);
    assert.deepEqual(after.value.metrics,before.value.metrics);
    assert.equal(after.value.hasMore,true);
    const second = await callPage(25,'',null,false);
    assert.equal(second.metrics,null);
    assert.equal(new Set([...after.value.promotions,...second.promotions].map(row=>row.id)).size,50);
    const filtered=await callPage(0,'CODE1','draft',false);
    assert.ok(filtered.promotions.length>0 && filtered.promotions.every(row=>row.name.startsWith('Promotion 1')));
    assert.equal((await callPage(0,'x%_','draft',false)).promotions.length,0);
    assert.equal((await callPage(0,'','expired',false)).promotions.length,0);
    assert.equal((await callPage(0,'','draft',false)).promotions[0].planIds.join(','),'basic,starter');
    const redeemed=(await callPage(0,'find-redeemed','draft',false)).promotions;
    assert.equal(redeemed.length,1);
    assert.equal(redeemed[0].redemptionCount,250);
    console.log(JSON.stringify({ promotions:size,baselineBytes:Buffer.byteLength(JSON.stringify(before.value)),
      candidateBytes:Buffer.byteLength(JSON.stringify(after.value)),baselineMedianMs:before.medianMs,
      baselineP95Ms:before.p95Ms,candidateMedianMs:after.medianMs,candidateP95Ms:after.p95Ms }));
  }
  assert.equal((await query("select has_function_privilege('authenticated','public.get_admin_subscription_promotion_page(uuid,integer,text,text,boolean)','EXECUTE') as allowed"))[0].allowed,false);
  await assert.rejects(query('select public.get_admin_subscription_promotion_page($1,0,null,null,false)',[uuid(99)]),/Super admin required/);

  await db.exec(`
    insert into email_campaigns values (1,'scheduled',now()-interval '1 hour',null),
      (2,'scheduled',now()+interval '1 hour',null),(3,'sending',null,null),
      (4,'queued',null,null),(5,'cancelled',null,null),(6,'queued',null,null);
    insert into campaign_recipients values (1,1,'queued'),(3,1,'failed'),(4,1,'sent'),(6,1,'sending'),(6,2,'failed');
    insert into email_campaigns select i,'completed',now()-interval '1 day',now() from generate_series(100,10100) i;
  `);
  let previous;
  for (const [label,sql] of [['baseline',definition(oldEmail,'sync_email_campaign_statuses')],['candidate',await readSql('202611280003_email_campaign_status_pass')]]) {
    await db.exec(sql);
    const worker = await sample(async () => {
      await db.exec('begin; select public.sync_email_campaign_statuses();');
      const rows = await query('select status from email_campaigns where id < 10 order by id');
      await db.exec('rollback;');
      return rows;
    });
    assert.deepEqual(worker.value.map(row=>row.status),['queued','scheduled','failed','completed','cancelled','queued']);
    if (previous) assert.deepEqual(worker.value, previous);
    previous = worker.value;
    console.log(JSON.stringify({emailCampaignStatus:label,medianMs:worker.medianMs,p95Ms:worker.p95Ms}));
  }
} finally {
  await db.close();
}
