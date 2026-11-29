begin;

create function public.get_admin_subscription_promotion_page(
  p_actor uuid, p_offset integer, p_query text, p_status text, p_include_metrics boolean
) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  items jsonb;
  more boolean;
  summary jsonb;
begin
  if not exists(select 1 from public.admin_staff_roles where user_id=p_actor and role='super_admin') then
    raise exception 'Super admin required';
  end if;
  if p_offset is null or p_offset not between 0 and 100000 or length(coalesce(p_query,''))>120
     or (p_status is not null and p_status not in ('draft','scheduled','active','paused','expired','cancelled')) then
    raise exception 'Invalid promotion page';
  end if;

  with page as materialized (
    select p.id,p.name,p.description,p.discount_type,p.discount_value,p.start_at,p.end_at,p.status,
           p.promo_code,p.visibility,p.banner_text,p.max_redemptions,p.per_user_limit,p.created_at
    from public.subscription_promotions p
    where (p_status is null or p.status=p_status)
      and (coalesce(p_query,'')='' or strpos(lower(p.name),lower(p_query))>0
           or strpos(lower(coalesce(p.promo_code,'')),lower(p_query))>0)
    order by p.created_at desc,p.id desc
    limit 26 offset p_offset
  ), display as materialized (
    select * from page order by created_at desc,id desc limit 25
  ), mappings as (
    select m.promotion_id,jsonb_agg(m.plan_id order by m.plan_id) as plan_ids
    from public.subscription_promotion_plans m join display p on p.id=m.promotion_id
    group by m.promotion_id
  ), activity as (
    select r.promotion_id,count(*) as redemptions
    from public.subscription_promotion_redemptions r join display p on p.id=r.promotion_id
    group by r.promotion_id
  )
  select coalesce(jsonb_agg(
           (to_jsonb(p) - 'created_at') || jsonb_build_object(
             'planIds',coalesce(m.plan_ids,'[]'::jsonb),
             'redemptionCount',coalesce(a.redemptions,0)
           ) order by p.created_at desc,p.id desc),'[]'::jsonb),
         (select count(*)>25 from page)
    into items,more
    from display p
    left join mappings m on m.promotion_id=p.id
    left join activity a on a.promotion_id=p.id;

  if p_include_metrics then
    summary:=public.get_admin_subscription_promotion_metrics(p_actor);
  end if;
  return jsonb_build_object('promotions',items,'hasMore',more,'metrics',summary);
end $$;

revoke all on function public.get_admin_subscription_promotion_page(uuid,integer,text,text,boolean) from public,anon,authenticated;
grant execute on function public.get_admin_subscription_promotion_page(uuid,integer,text,text,boolean) to service_role;
notify pgrst,'reload schema';
commit;
