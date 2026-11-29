import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

if (!process.env.BLOG_PGLITE_MODULE) throw new Error('Set BLOG_PGLITE_MODULE to the local @electric-sql/pglite entry point.');
const { PGlite } = await import(process.env.BLOG_PGLITE_MODULE);
const db = await PGlite.create();
const exec = sql => db.exec(sql);
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
const actor = '00000000-0000-4000-8000-000000000001';
const member = '00000000-0000-4000-8000-000000000002';
const moderator = '00000000-0000-4000-8000-000000000003';
const article = '00000000-0000-4000-8000-000000000004';
const guestEmail = 'case@example.test';
const origin = 'https://aiearn.test';
try {
  await exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb
    $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,encrypted_password text);
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key,bucket_id text);
    create table public.profiles(user_id uuid primary key references auth.users on delete cascade,username text,
      username_normalized text generated always as (lower(username)) stored);
    create table public.admin_staff_roles(user_id uuid,role text);
    create table public.admin_audit_logs(actor_user_id uuid,actor_role text,action_type text,target_type text,target_id text,reason text,new_values jsonb,previous_values jsonb);
    create function public.admin_user_is_restricted(uuid) returns boolean language sql as 'select false';
    create table public.payment_intents(id uuid);
    create table public.crypto_payments(id uuid,status text);
    create table public.user_subscriptions(id uuid,status text);
    create table public.withdrawals(id uuid,status text);
    insert into auth.users values ('${actor}','admin@example.test',now(),null),
      ('${moderator}','moderator@example.test',now(),null);
    insert into public.admin_staff_roles values ('${actor}','super_admin'),('${moderator}','moderator');
  `);
  for (const name of ['202611030001_email_system','202611030003_marketing_subscription_management',
    '202611290001_blog_content','202611290002_blog_newsletter','202611290003_blog_engagement']) {
    if (name === '202611290001_blog_content') {
      await exec(`
        create role managed_auth_owner;
        create role migration_runner bypassrls;
        alter schema auth owner to managed_auth_owner;
        alter table auth.users owner to managed_auth_owner;
        grant create on database ${await one('select quote_ident(current_database()) as result')} to migration_runner;
        grant usage on schema auth,storage to migration_runner;
        grant create on schema public to migration_runner;
        grant select,update,references,trigger on auth.users to migration_runner;
        grant all on all tables in schema public to migration_runner;
        grant usage,select on all sequences in schema public to migration_runner;
        alter table storage.buckets owner to migration_runner;
        alter table storage.objects owner to migration_runner;
        alter table public.email_outbox owner to migration_runner;
        alter table public.email_campaigns owner to migration_runner;
        alter table public.campaign_recipients owner to migration_runner;
        alter function public.is_email_recipient_eligible(uuid,text,text,boolean) owner to migration_runner;
        alter function public.set_marketing_email_preference(uuid,boolean) owner to migration_runner;
        alter function public.admin_email_marketing_analytics() owner to migration_runner;
        alter function public.count_marketing_email_subscribers() owner to migration_runner;
        set role migration_runner;
      `);
    }
    const source = await readFile(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');
    // PGlite does not package the pgcrypto extension. The migrations' tested
    // paths use built-in hash/UUID operators. Hosted migration remains intact.
    const migration = source.replace('create extension if not exists pgcrypto;', '');
    if (name === '202611290002_blog_newsletter') {
      const beforeFix = migration.replace('alter table public.email_outbox alter column user_id drop not null;',
        'create index newsletter_confirmed_auth_email on auth.users ((lower(email))) where email_confirmed_at is not null;');
      await assert.rejects(exec(beforeFix), { code:'42501' });
      await exec('rollback');
      assert.equal(await one("select to_regnamespace('newsletter_private') as result"), null);
    }
    await exec(migration);
  }
  await exec('reset role');
  assert.equal(await one("select has_function_privilege('anon','public.newsletter_admin(uuid,text,text,integer,boolean,text,text)','execute') as result"), false);
  await assert.rejects(one('select public.newsletter_admin($1) as result', [moderator]), /NEWSLETTER_FORBIDDEN/);

  const subscribe = () => one('select public.newsletter_request($1, $2, $3) as result', [' Case@Example.Test ', 'article', origin]);
  await subscribe(); await subscribe();
  assert.equal(await one("select count(*)::integer as result from public.email_outbox where template_id='newsletter_verification'"), 1);
  const nonceHash = await one("select variables->>'verification_hash' as result from public.email_outbox where template_id='newsletter_verification'");
  const nonceUrl = await one("select variables->>'verification_url' as result from public.email_outbox where template_id='newsletter_verification'");
  assert.match(nonceUrl, /^https:\/\/aiearn\.test\/api\/newsletter\/confirm#t=[A-Za-z0-9_-]{43}$/);
  assert.equal(await one('select public.newsletter_delivery_allowed(null,$1,null,$2) as result', [guestEmail, nonceHash]), true);
  assert.equal(await one("select count(*)::int as result from newsletter_private.audience('blog')"), 0);
  assert.equal(await one('select public.newsletter_confirm($1) as result', ['0'.repeat(64)]), false);
  assert.equal(await one('select public.newsletter_confirm($1) as result', [nonceHash]), true);
  assert.equal(await one('select public.newsletter_confirm($1) as result', [nonceHash]), false);
  assert.equal(await one('select public.newsletter_delivery_allowed(null,$1,null,$2) as result', [guestEmail, nonceHash]), false);
  assert.equal(await one("select count(*)::int as result from newsletter_private.audience('blog')"), 1);
  const compose = (topic, slug, articleId, confirm) => one(
    'select public.newsletter_campaign($1,$2,$3,$4,$5,$6,null,$7,$8) as result',
    [actor, topic, 'AI EARN articles', `<p>Text</p><a href="${origin}/blog/${slug}">Read</a>`, 'Read', origin, articleId, confirm]);
  assert.equal((await compose('blog', 'fixture', null, false)).recipients, 1);
  const guestCampaign = await compose('blog','fixture', null, true);
  assert.equal(guestCampaign.recipients, 1);
  assert.equal(await one('select count(*)::int as result from public.campaign_recipients where campaign_id=$1 and user_id is null', [guestCampaign.campaignId]), 1);
  assert.equal(await one('select public.newsletter_delivery_allowed(null,$1,$2,null) as result', [guestEmail, guestCampaign.campaignId]), true);

  await db.query('insert into auth.users values ($1,$2,now(),null)', [member, 'Case@Example.Test']);
  let state = await one('select public.newsletter_account_state($1) as result', [member]);
  assert.deepEqual(state.topics, ['blog','updates','offers']);
  assert.equal(await one("select user_id as result from newsletter_private.audience('blog')"), member);
  await one('select public.newsletter_set_account($1,$2) as result', [member, ['blog']]);
  assert.equal(await one("select count(*)::int as result from newsletter_private.audience('blog')"), 1);
  assert.equal(await one("select count(*)::int as result from newsletter_private.audience('offers')"), 0);
  assert.equal(await one("select public.is_email_recipient_eligible($1,$2,'marketing',false) as result", [member,guestEmail]), false);
  assert.equal(await one("select public.is_email_recipient_eligible($1,$2,'transactional',false) as result", [member,guestEmail]), true);
  await db.query(`insert into blog_private.articles(id,state,draft,draft_slug,publication_at,published,published_slug,published_updated_at)
    values ($1,'scheduled',$2,'fixture',now()+interval '1 hour',$2,'fixture',now())`,
    [article, { title:'Test', slug:'fixture', likes:true, comments:true }]);
  const announcement = await compose('blog','fixture', article, true);
  assert.equal(announcement.status, 'scheduled');
  assert.equal((await compose('blog','fixture', article, true)).alreadyQueued, true);
  assert.equal(await one('select public.newsletter_delivery_allowed($1,$2,$3,null) as result', [member,guestEmail,announcement.campaignId]), false);
  assert.equal((await one("select public.blog_public_article('fixture') as result")).article, null);
  assert.equal(await one('select public.newsletter_cancel_announcement($1,$2,$3) as result', [actor,article,'Reviewed cancellation controls']), true);
  assert.equal(await one('select public.newsletter_cancel_announcement($1,$2,$3) as result', [actor,article,'Reviewed cancellation controls']), false);
  await db.query("update public.email_campaigns set status='scheduled' where id=$1", [announcement.campaignId]);
  await db.query("update blog_private.articles set state='published',publication_at=now() where id=$1", [article]);
  await db.query("update public.email_campaigns set status='queued' where id=$1", [announcement.campaignId]);
  assert.equal(await one('select public.newsletter_delivery_allowed($1,$2,$3,null) as result', [member,guestEmail,announcement.campaignId]), true);
  assert.equal((await one("select public.blog_public_article('fixture') as result")).article.title, 'Test');
  assert.equal((await one('select public.get_blog_engagement($1,null,0,false) as result', [article])).likes, 0);
  await db.query("update blog_private.articles set state='archived' where id=$1", [article]);
  assert.equal(await one('select public.newsletter_delivery_allowed($1,$2,$3,null) as result', [member,guestEmail,announcement.campaignId]), false);

  const unsubscribeHash = await one('select token_hash as result from newsletter_private.email_links where campaign_id=$1', [guestCampaign.campaignId]);
  assert.deepEqual((await one("select public.newsletter_email_preferences($1,'preview') as result", [unsubscribeHash])).topics, ['blog']);
  assert.deepEqual((await one("select public.newsletter_email_preferences($1,'unsubscribe') as result", [unsubscribeHash])).topics, []);
  assert.deepEqual((await one("select public.newsletter_email_preferences($1,'save',array['offers']) as result", [unsubscribeHash])).topics, []);
  assert.equal(await one('select public.newsletter_delivery_allowed(null,$1,$2,null) as result', [guestEmail, guestCampaign.campaignId]), false);
  assert.equal(await one("select public.is_email_recipient_eligible($1,$2,'transactional',false) as result", [member,guestEmail]), true);

  const dashboard = await one('select public.newsletter_admin($1) as result', [actor]);
  assert.equal(dashboard.subscribers[0].status,'unsubscribed');
  assert.equal(dashboard.subscribers[0].registered,true);
  assert.equal(dashboard.stats.pending,0);
  const exported = await one("select public.newsletter_admin($1,p_export=>true) as result", [actor]);
  assert.deepEqual(exported, []);
  assert.equal(await one("select count(*)::int as result from public.admin_audit_logs where action_type='newsletter_export'"), 1);
  assert.equal((await one('select public.admin_email_marketing_analytics() as result')).activeSubscribers, 0);
  await one('select public.newsletter_set_account($1,$2) as result', [moderator, ['offers']]);
  assert.equal((await one("select public.newsletter_admin($1,p_export=>true) as result", [actor]))[0].email, 'moderator@example.test');
  await db.query('delete from public.admin_staff_roles where user_id=$1', [moderator]);
  await exec('set role managed_auth_owner');
  await db.query('delete from auth.users where id=$1', [moderator]);
  await exec('reset role');
  assert.equal(await one("select count(*)::int as result from newsletter_private.audience('offers')"), 0);
  await db.exec(`
    insert into newsletter_private.subscribers(email,status,source,verified_at,consent_at,topics)
      select 'export-'||lpad(i::text,4,'0')||'@example.test','active','article',now(),now(),array['blog']
      from generate_series(1,502) i;
    insert into public.email_suppressions(email,reason,source) values('EXPORT-0001@example.test','fixture','fixture');
  `);
  assert.equal(await one("select status as result from newsletter_private.directory('export-0001@example.test')"), 'suppressed');
  const first = await one("select public.newsletter_admin($1,p_export=>true) as result", [actor]);
  assert.equal(first.length,501);
  assert.equal(first[0].email,'export-0002@example.test');
  const second = await one("select public.newsletter_admin($1,p_query=>$2,p_export=>true) as result", [actor,first[499].email]);
  assert.deepEqual(second.map(row=>row.email),['export-0502@example.test']);
  console.log('Newsletter database checks passed.');
} finally {
  await db.close();
}
