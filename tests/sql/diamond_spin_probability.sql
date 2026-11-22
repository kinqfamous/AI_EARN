begin;
create temporary table audited_spin_trials on commit drop as
select game_private.diamond_spin_matches(game_private.diamond_spin_grid(1)) AS matches
from generate_series(1,500000);

create temporary view audited_spin_distribution as
select count(*) as samples,
  count(*) filter(where category='none') as no_reward,
  count(*) filter(where category='regular') as regular,
  count(*) filter(where category='special') as special,
  count(*) filter(where category='rare') as rare,
  count(*) filter(where matches[1]=3) as three_diamonds,
  count(*) filter(where matches[1]=4) as four_diamonds,
  count(*) filter(where matches[1]=5) as mega,
  count(*) filter(where matches[2]=5) as moons,
  count(*) filter(where matches[3]=5) as crowns,
  count(*) filter(where matches[4]=5) as boosts,
  count(*) filter(where matches[5]=5) as gold,
  count(*) filter(where (select count(*) from unnest(matches) n where n>0)>1) as overlaps,
  avg(case matches[1] when 3 then 1.5 when 4 then 2 when 5 then 4 else 0 end) as initial_payout,
  avg((case when matches[2]=5 then 1 else 0 end + case when matches[4]=5 then 2 else 0 end)::numeric) as offspring
from (select matches,game_private.diamond_spin_category(matches) AS category from audited_spin_trials) data;

do $$
declare n record; estimate record;
begin
  select * into n from audited_spin_distribution;
  -- Six-sigma bands cover discrete variation in Gold without expecting exact counts.
  for estimate in select * from (values
    ('none',n.no_reward,0.5),('regular',n.regular,0.4),('special',n.special,0.09),('rare',n.rare,0.01),
    ('3 Diamonds',n.three_diamonds,0.359),('4 Diamonds',n.four_diamonds,0.05),('Mega',n.mega,0.0099),
    ('Moon',n.moons,0.03099),('Crown',n.crowns,0.03001),('Boost',n.boosts,0.03),
    ('Gold',n.gold,0.0001),('overlap',n.overlaps,0.01)
  ) v(name,observed,p) loop
    assert abs(estimate.observed-n.samples*estimate.p) <= 6*sqrt(n.samples*estimate.p*(1-estimate.p)),
      estimate.name||' outside expected statistical tolerance';
  end loop;
  assert abs(n.initial_payout-0.6781)<0.01;
  assert abs(n.offspring-0.09099)<0.005;
end
$$;
select *, round(initial_payout/(1-offspring),8) as pool_gross_cost,
  round(initial_payout+0.9*initial_payout*offspring/(1-offspring),8) as diamond_rtp
from audited_spin_distribution;
commit;
