begin;

-- Private, versioned settings. Each published category has a fixed total weight.
create table game_private.diamond_spin_reel_models (
  version integer primary key check (version > 0),
  three_diamonds integer not null check (three_diamonds between 1 and 3999),
  four_diamonds integer not null check (four_diamonds between 1 and 3999),
  moons integer not null check (moons between 1 and 898),
  crowns integer not null check (crowns between 1 and 898),
  boosts integer not null check (boosts between 1 and 898),
  mega integer not null check (mega between 95 and 99),
  gold integer not null check (gold between 1 and 5),
  secondary_bps integer not null check (secondary_bps between 0 and 10000),
  check (three_diamonds + four_diamonds = 4000),
  check (moons + crowns + boosts = 900),
  check (mega + gold = 100)
);

insert into game_private.diamond_spin_reel_models values (1, 3500, 500, 300, 300, 300, 99, 1, 1000);

-- Symbol codes are part of the durable result format: Diamond, Moon, Crown, Boost, Gold.
-- A grid is stored in row-major order with one-based PostgreSQL array indices.
create function game_private.diamond_spin_matches(p_grid smallint[])
returns smallint[] language plpgsql immutable strict
set search_path = pg_catalog as $$
declare
  rewards smallint[] := array[0, 0, 0, 0, 0]::smallint[];
  symbol smallint;
  run_symbol smallint;
  run_length smallint;
  cell integer;
begin
  if array_dims(p_grid) is distinct from '[1:15]' or array_position(p_grid, null) is not null
    or not (p_grid <@ array[1, 2, 3, 4, 5]::smallint[]) then
    raise exception 'Invalid Diamond Spin grid';
  end if;
  for row_index in 0..2 loop
    run_symbol := 0;
    run_length := 0;
    for col in 1..5 loop
      cell := row_index * 5 + col;
      symbol := p_grid[cell];
      run_length := case when symbol = run_symbol then run_length + 1 else 1 end;
      run_symbol := symbol;
      if (symbol = 1 and run_length >= 3) or run_length = 5 then
        rewards[symbol] := greatest(rewards[symbol], run_length);
      end if;
    end loop;
  end loop;
  for col in 1..5 loop
    if p_grid[col] = 1 and p_grid[col + 5] = 1 and p_grid[col + 10] = 1 then
      rewards[1] := greatest(rewards[1], 3);
    end if;
  end loop;
  return rewards;
end
$$;

-- Rejection sampling avoids modulo bias, including for the 10,000-way primary draw.
create function game_private.diamond_spin_uniform(p_bound integer)
returns integer language plpgsql volatile strict
set search_path = pg_catalog, extensions as $$
declare
  bytes bytea;
  sample integer;
  cutoff integer;
begin
  if p_bound < 1 or p_bound > 65536 then raise exception 'Invalid randomness bound'; end if;
  cutoff := 65536 - 65536 % p_bound;
  loop
    bytes := extensions.gen_random_bytes(2);
    sample := get_byte(bytes, 0) * 256 + get_byte(bytes, 1);
    if sample < cutoff then return sample % p_bound; end if;
  end loop;
end
$$;

create function game_private.diamond_spin_primary(
  p_model game_private.diamond_spin_reel_models, p_ticket integer
) returns smallint[] language sql immutable strict
set search_path = pg_catalog as $$
  select (case
    when p_ticket < 5000 then array[0, 0, 0, 0, 0]
    when p_ticket < 5000 + p_model.three_diamonds then array[3, 0, 0, 0, 0]
    when p_ticket < 9000 then array[4, 0, 0, 0, 0]
    when p_ticket < 9000 + p_model.moons then array[0, 5, 0, 0, 0]
    when p_ticket < 9000 + p_model.moons + p_model.crowns then array[0, 0, 5, 0, 0]
    when p_ticket < 9900 then array[0, 0, 0, 5, 0]
    when p_ticket < 9900 + p_model.mega then array[5, 0, 0, 0, 0]
    else array[0, 0, 0, 0, 5]
  end)::smallint[]
$$;

create function game_private.diamond_spin_category(p_matches smallint[])
returns text language sql immutable strict
set search_path = pg_catalog as $$
  select case
    when p_matches[1] = 5 or p_matches[5] = 5 then 'rare'
    when 5 = any(p_matches[2:4]) then 'special'
    when p_matches[1] > 0 then 'regular'
    else 'none'
  end
$$;

create function game_private.diamond_spin_grid(p_version integer)
returns smallint[] language plpgsql volatile strict
set search_path = pg_catalog, extensions, game_private as $$
declare
  model game_private.diamond_spin_reel_models%rowtype;
  target smallint[];
  grid smallint[];
  row_order integer[];
  row_index integer;
  start_cell integer;
  start_col integer;
  col integer;
  bytes bytea;
  sample integer;
  cursor_index integer;
begin
  select * into strict model from game_private.diamond_spin_reel_models where version = p_version;
  target := game_private.diamond_spin_primary(model, game_private.diamond_spin_uniform(10000));

  -- Overlaps preserve their primary classification. Enabled profiles are versioned with the model.
  if game_private.diamond_spin_category(target) in ('special', 'rare')
    and game_private.diamond_spin_uniform(10000) < model.secondary_bps then
    case
      when target[1] = 5 then target[2] := 5;
      when target[5] = 5 then target[3] := 5;
      else target[1] := 3;
    end case;
  end if;

  -- Hold the reward profile fixed while drawing a matching grid. Retrying only the
  -- presentation preserves the exact profile weights even when grids overlap by accident.
  loop
    grid := array[]::smallint[];
    bytes := extensions.gen_random_bytes(32);
    cursor_index := 0;
    while cardinality(grid) < 15 loop
      if cursor_index = length(bytes) then
        bytes := extensions.gen_random_bytes(32);
        cursor_index := 0;
      end if;
      sample := get_byte(bytes, cursor_index);
      cursor_index := cursor_index + 1;
      if sample < 255 then grid := array_append(grid, (1 + sample % 5)::smallint); end if;
    end loop;

    row_order := array[0, 1, 2];
    -- Uniform row permutation by sampling without replacement.
    for symbol in 1..5 loop
      if target[symbol] = 0 then continue; end if;
      row_index := 1 + game_private.diamond_spin_uniform(cardinality(row_order));
      start_cell := row_order[row_index] * 5;
      row_order := array_remove(row_order, row_order[row_index]);
      if symbol = 1 and target[1] = 3 and game_private.diamond_spin_category(target) = 'regular'
        and game_private.diamond_spin_uniform(2) = 0 then
        col := 1 + game_private.diamond_spin_uniform(5);
        grid[col] := 1;
        grid[col + 5] := 1;
        grid[col + 10] := 1;
      else
        start_col := 1 + game_private.diamond_spin_uniform(6 - target[symbol]);
        for offset_index in 0..target[symbol] - 1 loop
          grid[start_cell + start_col + offset_index] := symbol::smallint;
        end loop;
      end if;
    end loop;
    if game_private.diamond_spin_matches(grid) = target then return grid; end if;
  end loop;
end
$$;

revoke all on game_private.diamond_spin_reel_models from public, anon, authenticated, service_role;
revoke all on function game_private.diamond_spin_matches(smallint[]),
  game_private.diamond_spin_uniform(integer),
  game_private.diamond_spin_primary(game_private.diamond_spin_reel_models, integer),
  game_private.diamond_spin_category(smallint[]),
  game_private.diamond_spin_grid(integer)
from public, anon, authenticated, service_role;

alter table game_private.diamond_spin_reel_models enable row level security;

commit;
