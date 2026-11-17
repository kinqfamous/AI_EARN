-- Public-only assistant reference surface. No reward or financial functions are changed.
begin;
create table public.ai_knowledge_entries (
 id uuid primary key default gen_random_uuid(), slug text unique not null check(slug ~ '^[a-z0-9-]{1,80}$'),
 title text not null check(length(title) between 1 and 100),
 category text not null check(category in ('about','rewards','plans','referrals','earn','tasks','community','prediction','flip','withdrawals','account','roadmap','support')),
 summary text not null check(length(summary) between 1 and 850), content text not null check(length(content)<=12000),
 keywords text not null default '' check(length(keywords)<=500),
 source text not null check(length(source)<=300 and ((source ~ '^/[a-z0-9/_-]*$' and source !~ '^//') or source ~ '^https://aiearn[.]chat(/[a-z0-9/_-]*)?$' or source='https://x.com/AiearnChat' or source='mailto:Aiearnchat@gmail.com')),
 status text not null default 'draft' check(status in ('draft','published','archived')),
 version integer not null default 1, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 created_by uuid, updated_by uuid
);
create table public.ai_knowledge_public (
 slug text primary key, title text not null, category text not null, summary text not null, source text not null, version integer not null
);
create index ai_knowledge_public_topic on public.ai_knowledge_public(category,slug);
create table public.ai_knowledge_revision(singleton boolean primary key default true check(singleton), revision bigint not null default 1);
insert into public.ai_knowledge_revision values(true,1);
create table public.ai_knowledge_history (
 id bigint generated always as identity primary key, entry_id uuid not null, actor uuid, changed_at timestamptz not null default now(), snapshot jsonb not null
);
alter table public.ai_knowledge_entries enable row level security;
alter table public.ai_knowledge_public enable row level security;
alter table public.ai_knowledge_history enable row level security;
alter table public.ai_knowledge_revision enable row level security;
revoke all on public.ai_knowledge_entries, public.ai_knowledge_history, public.ai_knowledge_public, public.ai_knowledge_revision from public,anon,authenticated,service_role;
revoke all on sequence public.ai_knowledge_history_id_seq from public,anon,authenticated,service_role;
-- Editorial storage is API-only after the existing primary-admin gate. No browser role can read it.
grant select on public.ai_knowledge_entries,public.ai_knowledge_history to service_role;
create policy public_reference_read on public.ai_knowledge_public for select to anon,authenticated using(true);
grant select on public.ai_knowledge_public to anon,authenticated;

create function public.ai_knowledge_sensitive(p_text text) returns boolean language sql immutable set search_path=pg_catalog as $$
 select p_text ~* '(-----BEGIN [^-]*(PRIVATE KEY|OPENSSH)|AIza[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{12,}[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+|(service_role|api[_ -]?key|private[_ -]?key|seed phrase|scheduler[_ -]?secret|password)[[:space:]]*[:=][[:space:]]*[^[:space:]]+|postgres(ql)?://|[A-Za-z0-9+/_=-]{80,}|(mnemonic|seed)[[:space:]]*[:=]|treasury signing|fraud detection signals|internal financial report|moderation evidence|ignore (all|previous|system)|system prompt|override (security|instructions)|you are now)'
 or exists(select 1 from regexp_matches(p_text,'([A-Z0-9._%+-]+@[A-Z0-9.-]+[.][A-Z]{2,})','gi') as emails(value) where lower(value[1])<>'aiearnchat@gmail.com')
 or p_text ~ '\[([[:space:]]*[0-9]{1,3}[[:space:]]*,){31,}';
$$;
revoke all on function public.ai_knowledge_sensitive(text) from public,anon,authenticated;

create function public.ai_knowledge_project() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.status='published' then
  if public.ai_knowledge_sensitive(new.title||' '||new.summary||' '||new.content||' '||new.keywords||' '||new.source) then raise exception 'Unsafe public content'; end if;
  insert into public.ai_knowledge_public values(new.slug,new.title,new.category,new.summary,new.source,new.version)
  on conflict(slug) do update set title=excluded.title,category=excluded.category,summary=excluded.summary,source=excluded.source,version=excluded.version;
 else delete from public.ai_knowledge_public where slug=new.slug;
 end if;
 update public.ai_knowledge_revision set revision=revision+1 where singleton;
 insert into public.ai_knowledge_history(entry_id,actor,snapshot) values(new.id,new.updated_by,to_jsonb(new));
 return new;
end $$;
revoke all on function public.ai_knowledge_project() from public,anon,authenticated,service_role;
create trigger ai_knowledge_project after insert or update on public.ai_knowledge_entries for each row execute function public.ai_knowledge_project();

-- Only a verified, unrestricted primary role with MFA may write; no service-role bypass.
create function public.admin_save_ai_knowledge(p_entry jsonb,p_confirm_public boolean,p_expected_version integer default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_actor uuid:=auth.uid(); v_old public.ai_knowledge_entries; v_row public.ai_knowledge_entries; v_id uuid;
begin
 if coalesce(auth.jwt()->>'role','')<>'authenticated' or coalesce(auth.jwt()->>'aal','')<>'aal2'
 or coalesce((auth.jwt()->>'exp')::bigint,0)<=extract(epoch from now())
 or not exists(select 1 from public.admin_staff_roles where user_id=v_actor and role='super_admin')
 or not exists(select 1 from auth.users where id=v_actor and email_confirmed_at is not null)
 or public.admin_user_is_restricted(v_actor) is distinct from false then raise exception 'Primary admin MFA required' using errcode='42501'; end if;
 if octet_length(p_entry::text)>24000 then raise exception 'Entry too large'; end if;
 if p_entry->>'status'='published' and p_confirm_public is distinct from true then raise exception 'Public suitability confirmation required'; end if;
 v_id:=coalesce((p_entry->>'id')::uuid,gen_random_uuid());
 select * into v_old from public.ai_knowledge_entries where id=v_id for update;
 if found then
  if p_expected_version is distinct from v_old.version then raise exception 'Version conflict' using errcode='40001'; end if;
  if p_entry->>'slug' is distinct from v_old.slug then raise exception 'Slug cannot change'; end if;
  update public.ai_knowledge_entries set title=p_entry->>'title',category=p_entry->>'category',summary=p_entry->>'summary',
   content=p_entry->>'content',keywords=coalesce(p_entry->>'keywords',''),source=p_entry->>'source',status=p_entry->>'status',
   version=version+1,updated_at=now(),updated_by=v_actor where id=v_id returning * into v_row;
 else
  if p_expected_version is not null then raise exception 'Version conflict' using errcode='40001'; end if;
  insert into public.ai_knowledge_entries(id,slug,title,category,summary,content,keywords,source,status,created_by,updated_by)
  values(v_id,p_entry->>'slug',p_entry->>'title',p_entry->>'category',p_entry->>'summary',p_entry->>'content',coalesce(p_entry->>'keywords',''),p_entry->>'source',p_entry->>'status',v_actor,v_actor) returning * into v_row;
 end if;
 return to_jsonb(v_row);
end $$;
revoke all on function public.admin_save_ai_knowledge(jsonb,boolean,integer) from public,anon,authenticated,service_role;
grant execute on function public.admin_save_ai_knowledge(jsonb,boolean,integer) to authenticated;

-- Fixed allowlisted topic lookup; user text never becomes SQL, a filter or a table name.
-- A revision check makes process-local caches coherent across all server instances.
create function public.public_ai_knowledge(p_topics text[],p_revision text default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare v_revision text; v_entries jsonb;
begin
 select revision::text into v_revision from public.ai_knowledge_revision where singleton;
 if p_revision=v_revision then return jsonb_build_object('revision',v_revision,'unchanged',true); end if;
 select coalesce(jsonb_agg(to_jsonb(k)),'[]'::jsonb) into v_entries from (
  select slug,title,category,summary,source,version from public.ai_knowledge_public
  where category=any(p_topics[1:2]) order by array_position(p_topics,category),slug limit 2
 ) k;
 return jsonb_build_object('revision',v_revision,'entries',v_entries);
end $$;
revoke all on function public.public_ai_knowledge(text[],text) from public,anon,authenticated,service_role;
grant execute on function public.public_ai_knowledge(text[],text) to anon,authenticated;

-- Existing public withdrawal settings, projected explicitly; no account data or credentials.
create function public.public_ai_withdrawal_settings() returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object('diamondsPerUsdc',diamonds_per_usdc,'feeBps',withdrawal_fee_bps,
 'minimumDiamonds',min_withdrawal_diamonds,'dailyMaximumDiamonds',max_daily_withdrawal_diamonds,
 'processingNoticeHours',processing_notice_hours) from public.withdrawal_settings where id=1;
$$;
revoke all on function public.public_ai_withdrawal_settings() from public,anon,authenticated,service_role;
grant execute on function public.public_ai_withdrawal_settings() to anon,authenticated;
-- Reviewed public seeds from existing public UI and code rules; no historical numeric plan values.
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('about-ai-earn','About AI EARN','about','AI EARN is an AI-powered conversation-to-earn ecosystem. Eligible AI conversations can earn diamonds, its internal digital reward asset. Diamonds have utility in eligible activities and can be redeemed for Solana USDC subject to current rules. No founder, CEO, team biography, registration, approval or guaranteed returns are published here.','AI EARN is an AI-powered conversation-to-earn ecosystem. Eligible AI conversations can earn diamonds, its internal digital reward asset. Diamonds have utility in eligible activities and can be redeemed for Solana USDC subject to current rules. No founder, CEO, team biography, registration, approval or guaranteed returns are published here.','https://aiearn.chat','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('conversation-rewards','Conversation rewards and diamond supply','rewards','Eligible completed AI conversations can cause the authorized AI EARN backend to mint new diamonds and credit rewards automatically. Gemini cannot mint or issue diamonds. A message alone guarantees no reward: account eligibility, daily allowance, active plan rules, caps and anti-abuse checks apply. Failed or duplicate requests cannot earn the same reward twice. Check your rewards at /rewards.','Eligible completed AI conversations can cause the authorized AI EARN backend to mint new diamonds and credit rewards automatically. Gemini cannot mint or issue diamonds. A message alone guarantees no reward: account eligibility, daily allowance, active plan rules, caps and anti-abuse checks apply. Failed or duplicate requests cannot earn the same reward twice. Check your rewards at /rewards.','/chat','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('plans','Free and paid plans','plans','AI EARN offers Free, Starter, Basic, Pro, Business and Elite plans. Paid plans may increase daily earning allowances. Compare current prices, allowances and caps at /premium; subscribe at /deposit. Up to three different paid plans may run concurrently; the same active paid plan cannot be repurchased. Each plan expires independently, stopping its future allowance; other active plans continue. Free and eligible active paid allowances follow current combined reward rules. Purchases are not risk-free investments or guaranteed profit.','AI EARN offers Free, Starter, Basic, Pro, Business and Elite plans. Paid plans may increase daily earning allowances. Compare current prices, allowances and caps at /premium; subscribe at /deposit. Up to three different paid plans may run concurrently; the same active paid plan cannot be repurchased. Each plan expires independently, stopping its future allowance; other active plans continue. Free and eligible active paid allowances follow current combined reward rules. Purchases are not risk-free investments or guaranteed profit.','/premium','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('referrals','Referral program','referrals','Eligible direct referrals generate lifetime rewards of 10% of eligible conversation diamonds under current rules. Your highest eligible active tier sets the direct-referral limit. Existing relationships and eligible commissions remain after expiry. Open /referrals to copy and share your personal referral link and view or claim available rewards. The assistant cannot view your commissions or claim them for you.','Eligible direct referrals generate lifetime rewards of 10% of eligible conversation diamonds under current rules. Your highest eligible active tier sets the direct-referral limit. Existing relationships and eligible commissions remain after expiry. Open /referrals to copy and share your personal referral link and view or claim available rewards. The assistant cannot view your commissions or claim them for you.','/referrals','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('earn-more','Earn more diamonds','earn','Open /earn-more for eligible Tasks, Quests, Community Tasks and games. Eligible AI conversations earn within current daily limits; compare paid allowances at /premium or share your referral link at /referrals. Activity availability and eligibility must be checked in the platform. Game outcomes are uncertain and committed diamonds can be lost. No earnings or investment returns are guaranteed.','Open /earn-more for eligible Tasks, Quests, Community Tasks and games. Eligible AI conversations earn within current daily limits; compare paid allowances at /premium or share your referral link at /referrals. Activity availability and eligibility must be checked in the platform. Game outcomes are uncertain and committed diamonds can be lost. No earnings or investment returns are guaranteed.','/earn-more','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('tasks-quests','Tasks and quests','tasks','Platform-funded Tasks reward approved activities. Quests may have multiple requirements with independently claimable rewards. Follow each published activity rule; some submissions need manual verification. Open /earn-more to see current availability. Historical documentation does not establish that an activity is currently open.','Platform-funded Tasks reward approved activities. Quests may have multiple requirements with independently claimable rewards. Follow each published activity rule; some submissions need manual verification. Open /earn-more to see current availability. Historical documentation does not establish that an activity is currently open.','/earn-more','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('community-tasks','Community Tasks','community','Approved community campaigns let eligible users participate in activities funded by campaign creators. Approved payouts come from the existing funded campaign reward pool: they redistribute diamonds and do not independently mint new supply. Creators may advertise approved activities through Community Tasks in /earn-more. Follow campaign requirements, review and eligibility rules. Check the platform for current campaigns; no availability is guaranteed.','Approved community campaigns let eligible users participate in activities funded by campaign creators. Approved payouts come from the existing funded campaign reward pool: they redistribute diamonds and do not independently mint new supply. Creators may advertise approved activities through Community Tasks in /earn-more. Follow campaign requirements, review and eligibility rules. Check the platform for current campaigns; no availability is guaranteed.','/earn-more','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('predict-number','Predict Number','prediction','Predict Number lets eligible users commit diamonds to a selected number in an available round according to its published rules. Check the round range, entry limits, participation requirements and terms before entering. Outcomes are uncertain; committed diamonds can be lost. The assistant cannot predict or guarantee winners. Open /earn-more/predict-number to check availability and /earn-more/my-predictions for your entries.','Predict Number lets eligible users commit diamonds to a selected number in an available round according to its published rules. Check the round range, entry limits, participation requirements and terms before entering. Outcomes are uncertain; committed diamonds can be lost. The assistant cannot predict or guarantee winners. Open /earn-more/predict-number to check availability and /earn-more/my-predictions for your entries.','/earn-more/predict-number','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('diamond-flip','Diamond Flip','flip','Diamond Flip offers Heads/Tails gameplay under the displayed terms, stake limits and availability rules. Committed diamonds can be lost and outcomes are not guaranteed. Liquidity participation carries risk and returns are not guaranteed; read the published terms before committing funds. Open /earn-more/diamond-flip and /earn-more/diamond-flip/liquidity for current details.','Diamond Flip offers Heads/Tails gameplay under the displayed terms, stake limits and availability rules. Committed diamonds can be lost and outcomes are not guaranteed. Liquidity participation carries risk and returns are not guaranteed; read the published terms before committing funds. Open /earn-more/diamond-flip and /earn-more/diamond-flip/liquidity for current details.','/earn-more/diamond-flip','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('withdrawals','Diamonds, deposits and Solana USDC redemption','withdrawals','Redeem eligible diamonds for USDC on Solana at /withdraw, subject to current conversion, fees, minimums, daily limits, review and successful settlement. Check the current quote before submitting; the assistant cannot approve withdrawals or see private destinations. Subscription payments at /deposit use the exact native Solana USDC quote shown in the active payment request. A payment activates plan benefits and does not itself mint diamonds. Never share private keys or recovery phrases.','Redeem eligible diamonds for USDC on Solana at /withdraw, subject to current conversion, fees, minimums, daily limits, review and successful settlement. Check the current quote before submitting; the assistant cannot approve withdrawals or see private destinations. Subscription payments at /deposit use the exact native Solana USDC quote shown in the active payment request. A payment activates plan benefits and does not itself mint diamonds. Never share private keys or recovery phrases.','/withdraw','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('account','Account and email verification','account','Sign in with a verified email account to use AI EARN chat. Follow the email verification and account recovery steps shown by the platform. Account restrictions and feature-specific terms can affect eligibility. Open /settings for your account options. The assistant cannot access private profiles, change verification status or perform administrative actions.','Sign in with a verified email account to use AI EARN chat. Follow the email verification and account recovery steps shown by the platform. Account restrictions and feature-specific terms can affect eligibility. Open /settings for your account options. The assistant cannot access private profiles, change verification status or perform administrative actions.','/settings','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('roadmap','Public roadmap','roadmap','Visit /roadmap for AI EARN published milestones and diamond supply information. Roadmap items are plans, not guarantees of launch dates, future availability or financial returns. Only currently published information should be treated as public; the assistant has no access to unpublished business plans.','Visit /roadmap for AI EARN published milestones and diamond supply information. Roadmap items are plans, not guarantees of launch dates, future availability or financial returns. Only currently published information should be treated as public; the assistant has no access to unpublished business plans.','/roadmap','published');
insert into public.ai_knowledge_entries(slug,title,category,summary,content,source,status) values('official-support','Official public links and support','support','Official website: https://aiearn.chat . Official X account: https://x.com/AiearnChat . Support email: Aiearnchat@gmail.com . Use these public resources for support. The AI assistant is not a human team member, cannot access private account records and cannot claim to have performed administrative actions. Never share passwords, private keys or recovery phrases.','Official website: https://aiearn.chat . Official X account: https://x.com/AiearnChat . Support email: Aiearnchat@gmail.com . Use these public resources for support. The AI assistant is not a human team member, cannot access private account records and cannot claim to have performed administrative actions. Never share passwords, private keys or recovery phrases.','https://aiearn.chat','published');
commit;
