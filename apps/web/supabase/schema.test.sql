-- Exercises the leaderboard SQL, pricing joins, RLS and the link-code handoff.
-- Runs in one transaction and rolls back, so it leaves nothing behind. Needs schema.sql
-- applied first. Safe on a live project (test rows use tm-test-* handles and are rolled back),
-- but prefer a branch or local database.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/schema.test.sql
--
-- `npm test` runs it automatically when SUPABASE_DB_URL is set and psql is on PATH.

begin;

create temp table t_ids as select
  '00000000-0000-4000-8000-00000000000a'::uuid as alice,
  '00000000-0000-4000-8000-00000000000b'::uuid as bob,
  '00000000-0000-4000-8000-00000000000c'::uuid as carol,
  '00000000-0000-4000-8000-0000000000da'::uuid as dev_a,
  '00000000-0000-4000-8000-0000000000db'::uuid as dev_b,
  '00000000-0000-4000-8000-0000000000dc'::uuid as dev_c,
  '00000000-0000-4000-8000-0000000000dd'::uuid as dev_d,
  to_timestamp(floor(extract(epoch from now()) / 3600) * 3600) - interval '1 hour' as h;
grant select on t_ids to anon, authenticated;

insert into auth.users (id) select alice from t_ids union all select bob from t_ids union all select carol from t_ids;

insert into public.profiles (id, handle, public, plans)
select alice, 'tm-test-alice', true, '{"claude":"max-20x"}'::jsonb from t_ids
union all select bob, 'tm-test-bob', true, '{}'::jsonb from t_ids
union all select carol, 'tm-test-carol', false, '{"claude":[{"plan":"pro","qty":2}]}'::jsonb from t_ids;

insert into public.devices (id, user_id, name)
select dev_a, alice, 'a' from t_ids
union all select dev_b, bob, 'b' from t_ids
union all select dev_c, carol, 'c' from t_ids
union all select dev_d, alice, 'a2' from t_ids;

-- The profile's freshness time is the latest recorded push across its devices.
update public.devices set last_push_at = (select h from t_ids) where id = (select dev_a from t_ids);
update public.devices set last_push_at = (select h + interval '1 hour' from t_ids) where id = (select dev_d from t_ids);

-- Prices used below, pinned here so the test does not depend on the seed being applied.
insert into public.model_prices values
  ('claude-fable-5-1', 0.00001, 2.5e-7, 0.0000125, 0.00002, 0.00005, current_date),
  ('tm-test-model', 0.000001, 0.000001, 0.000001, 0.000001, 0.00001, current_date)
on conflict (model) do update set input = excluded.input, cache_read = excluded.cache_read,
  cache_write_5m = excluded.cache_write_5m, cache_write_1h = excluded.cache_write_1h, output = excluded.output;

insert into public.buckets (user_id, device_id, ts, source, model, input, cache_read, cache_write_5m, cache_write_1h, output, requests)
-- alice: the CLI's ccusage sanity row, $125.97
select alice, dev_a, h, 'claude', 'claude-fable-5-1', 21721, 221663704, 3570946, 0, 513976, 10 from t_ids
-- alice, 40 days ago: $1, only counts for `all`
union all select alice, dev_a, h - interval '40 days', 'claude', 'tm-test-model', 1000000, 0, 0, 0, 0, 1 from t_ids
-- bob: $2 exact, $0.50 via the normalised key, 5000 unpriced tokens
union all select bob, dev_b, h, 'codex', 'tm-test-model', 1000000, 0, 0, 0, 100000, 1 from t_ids
union all select bob, dev_b, h, 'claude', 'anthropic/claude-fable-5.1-20260101', 0, 0, 0, 0, 10000, 1 from t_ids
union all select bob, dev_b, h, 'gemini', 'tm-test-mystery-model', 5000, 0, 0, 0, 0, 1 from t_ids
-- carol (private): $100
union all select carol, dev_c, h, 'claude', 'tm-test-model', 0, 0, 0, 0, 10000000, 1 from t_ids;

-- Same cases as KEY_CASES in scripts/seed-prices.test.ts.
do $$
declare c record;
begin
  for c in select * from (values
    ('anthropic/Claude-Fable-5.1-20260101', 'claude-fable-5-1'),
    ('us.anthropic.claude-opus-5-5-v1:0', 'claude-opus-5-5'),
    ('gpt-5.1-codex-max', 'gpt-5-1-codex-max'),
    ('claude-opus-5-5', 'claude-opus-5-5'),
    ('gemini-3.1-pro@20260301', 'gemini-3-1-pro'),
    ('gpt-6-astra-2026-08-01', 'gpt-6-astra'),
    ('  Mixed.Case.Name  ', 'mixed.case.name')
  ) as t(input, expected) loop
    if public.model_key(c.input) is distinct from c.expected then
      raise exception 'model_key(%) = %, expected %', c.input, public.model_key(c.input), c.expected;
    end if;
  end loop;
end $$;

-- plans_monthly_usd: the legacy string shape, the list shape, and a provider mixing
-- listed, custom and legacy-style string lines. Same rules as sanitizePlans in lib/plans.ts.
do $$
declare c record;
begin
  for c in select * from (values
    ('{"claude":"max-20x"}', 200),
    ('{"claude":"max-20x","openai":"pro","google":"ai-pro"}', 419.99),
    ('{"claude":[{"plan":"max-20x","qty":5},{"plan":"pro","qty":1}]}', 1020),
    ('{"claude":[{"plan":"max-20x","qty":5},{"plan":"pro"}],"openai":[{"plan":"pro","qty":2},{"plan":"custom","label":"Codex $100 promo","monthly":100},"plus"],"cursor":"teams"}', 1580),
    ('{"openai":[{"plan":"custom","label":"x","monthly":12.5,"qty":2}]}', 25),
    ('{"google":[{"plan":"ai-plus","qty":3},{"plan":"ai-ultra-100"}]}', 114.96),
    -- nothing priceable: unknown providers and plans, bad qty, bad custom amounts, junk
    ('{"claude":"ultra","evil":"pro","openai":"enterprise"}', 0),
    ('{"claude":[{"plan":"pro","qty":0},{"plan":"pro","qty":100},{"plan":"pro","qty":1.5},{"plan":"pro","qty":"2"},{"plan":"pro","qty":null},{"qty":1},{"plan":7},7,null,[]]}', 0),
    ('{"openai":[{"plan":"custom","monthly":0},{"plan":"custom","monthly":10001},{"plan":"custom","monthly":"50"},{"plan":"custom"}],"evil":[{"plan":"custom","monthly":5}]}', 0),
    ('{"claude":{"plan":"pro"},"openai":42,"cursor":null}', 0),
    ('{}', 0),
    ('[]', 0),
    ('"pro"', 0)
  ) as t(plans, expected) loop
    if public.plans_monthly_usd(c.plans::jsonb) is distinct from c.expected::numeric then
      raise exception 'plans_monthly_usd(%) = %, expected %', c.plans, public.plans_monthly_usd(c.plans::jsonb), c.expected;
    end if;
  end loop;
  if public.plans_monthly_usd(null) <> 0 then raise exception 'plans_monthly_usd(null) should be 0'; end if;
end $$;

-- -------------------------------------------------------------- leaderboards (as anon)
set local role anon;

do $$
declare r record; n int;
begin
  -- value
  select count(*) into n from public.leaderboard('week', 'value') where handle like 'tm-test-%';
  if n <> 2 then raise exception 'value: expected 2 test rows (carol is private), got %', n; end if;
  select * into r from public.leaderboard('week', 'value') where handle = 'tm-test-alice';
  if r.api_equiv_usd not between 125.96 and 125.98 then raise exception 'value: alice usd %', r.api_equiv_usd; end if;
  if r.tokens_total <> 225770347 then raise exception 'value: alice tokens %', r.tokens_total; end if;
  if (select rank from public.leaderboard('week', 'value') where handle = 'tm-test-bob') <= r.rank then
    raise exception 'value: bob should rank below alice';
  end if;
  select * into r from public.leaderboard('week', 'value') where handle = 'tm-test-bob';
  if r.api_equiv_usd <> 2.5 then raise exception 'value: bob usd % (normalised key not priced?)', r.api_equiv_usd; end if;
  if r.unpriced_tokens <> 5000 then raise exception 'value: bob unpriced %', r.unpriced_tokens; end if;
  if r.sources <> array['claude', 'codex', 'gemini'] then raise exception 'value: bob sources %', r.sources; end if;

  -- roi: prorated plan cost, users with a plan only
  if exists (select 1 from public.leaderboard('week', 'roi') where handle = 'tm-test-bob') then
    raise exception 'roi: bob has no plan and must not be ranked';
  end if;
  select * into r from public.leaderboard('week', 'roi') where handle = 'tm-test-alice';
  if abs(r.roi - 125.968 / (200 * 7 / 30.4375)) > 0.01 then raise exception 'roi: alice %', r.roi; end if;

  -- efficiency: output per dollar, min $5 spend
  if exists (select 1 from public.leaderboard('week', 'efficiency') where handle = 'tm-test-bob') then
    raise exception 'efficiency: bob spent under $5 and must not be ranked';
  end if;
  select * into r from public.leaderboard('week', 'efficiency') where handle = 'tm-test-alice';
  if abs(r.efficiency - 513976 / 125.968) > 1 then raise exception 'efficiency: alice %', r.efficiency; end if;

  -- volume
  if (select rank from public.leaderboard('week', 'volume') where handle = 'tm-test-alice')
     >= (select rank from public.leaderboard('week', 'volume') where handle = 'tm-test-bob') then
    raise exception 'volume: alice should outrank bob';
  end if;

  -- all-time includes the 40-day-old row
  select * into r from public.leaderboard('all', 'value') where handle = 'tm-test-alice';
  if r.api_equiv_usd not between 126.96 and 126.98 then raise exception 'all: alice usd %', r.api_equiv_usd; end if;
  -- Quarter is a rolling 90-day summary and includes that row; month does not.
  select * into r from public.leaderboard('quarter', 'value') where handle = 'tm-test-alice';
  if r.api_equiv_usd not between 126.96 and 126.98 then raise exception 'quarter: alice usd %', r.api_equiv_usd; end if;
  select * into r from public.leaderboard('month', 'value') where handle = 'tm-test-alice';
  if r.api_equiv_usd not between 125.96 and 125.98 then raise exception 'month: alice usd %', r.api_equiv_usd; end if;

  -- bad input is an error, not an empty board
  begin
    perform * from public.leaderboard('fortnight', 'value');
    raise exception 'period check missing';
  exception when invalid_parameter_value then null;
  end;

  -- user_period_stats hides private users from anon
  if exists (select 1 from public.user_period_stats('week') where handle = 'tm-test-carol') then
    raise exception 'user_period_stats leaked a private user';
  end if;

  -- site tiles
  select * into r from public.site_stats();
  if r.week_usd < 128.47 then raise exception 'site_stats week_usd %', r.week_usd; end if;
  if r.users_tracking < 3 then raise exception 'site_stats users_tracking %', r.users_tracking; end if;

  -- profile pages
  if public.profile_page('tm-test-carol', 'week') is not null then raise exception 'private profile visible to anon'; end if;
  if jsonb_array_length(public.profile_page('tm-test-bob', 'week') -> 'models') <> 3 then
    raise exception 'profile models %', public.profile_page('tm-test-bob', 'week') -> 'models';
  end if;
  if jsonb_array_length(public.profile_page('tm-test-bob', 'week') -> 'daily') <> 30 then
    raise exception 'profile daily series should have 30 days';
  end if;
  if jsonb_array_length(public.profile_page('tm-test-alice', 'quarter') -> 'daily') <> 90 then
    raise exception 'quarter profile daily series should have 90 UTC dates';
  end if;
  if public.profile_page('tm-test-alice', 'quarter') -> 'daily' -> 0 ->> 'day' <> ((now() at time zone 'utc')::date - 89)::text then
    raise exception 'quarter daily series should start 89 UTC calendar dates before today';
  end if;
  if (public.profile_page('tm-test-alice', 'quarter') ->> 'period_days')::numeric <> 90 then
    raise exception 'quarter profile period_days should be 90';
  end if;
  if jsonb_array_length(public.profile_page('tm-test-alice', 'quarter') -> 'models') <> 2
     or jsonb_array_length(public.profile_page('tm-test-alice', 'month') -> 'models') <> 1 then
    raise exception 'quarter models should include the 40-day-old model';
  end if;
  if (public.profile_page('tm-test-alice', 'week') ->> 'last_push_at')::timestamptz is distinct from (select h + interval '1 hour' from t_ids) then
    raise exception 'profile last_push_at should be latest recorded device upload';
  end if;
  if public.profile_page('tm-test-bob', 'week') ->> 'last_push_at' is not null then
    raise exception 'profile without a recorded upload should have null last_push_at';
  end if;

  -- badges
  if (public.badge_stats('tm-test-carol', 'week') ->> 'public')::boolean then raise exception 'badge: carol should be private'; end if;
  if public.badge_stats('tm-test-nobody', 'week') is not null then raise exception 'badge: unknown handle should be null'; end if;
  if public.badge_stats('tm-test-alice', 'week') ->> 'roi' is null then raise exception 'badge: alice roi missing'; end if;

  -- RLS: anon sees no bucket rows and no private profiles
  select count(*) into n from public.buckets;
  if n <> 0 then raise exception 'anon can read % bucket rows', n; end if;
  if exists (select 1 from public.profiles where handle = 'tm-test-carol') then raise exception 'anon can read a private profile'; end if;
  select count(*) into n from public.api_tokens;
  raise exception 'anon can read api_tokens';
exception
  when insufficient_privilege then null; -- expected from the api_tokens read above
end $$;

reset role;

-- ROI with several lines: alice now holds 5× Max 20x and 1× Pro ($1,020/mo).
update public.profiles set plans = '{"claude":[{"plan":"max-20x","qty":5},{"plan":"pro","qty":1}]}' where handle = 'tm-test-alice';
set local role anon;
do $$
declare r record;
begin
  select * into r from public.leaderboard('week', 'roi') where handle = 'tm-test-alice';
  if abs(r.roi - 125.968 / (1020 * 7 / 30.4375)) > 0.001 then raise exception 'roi (multi-plan): alice %', r.roi; end if;
  if abs(r.plan_usd - round(1020 * 7 / 30.4375, 2)) > 0.001 then raise exception 'roi (multi-plan): alice plan_usd %', r.plan_usd; end if;
  if (public.profile_page('tm-test-alice', 'week') ->> 'plans_monthly_usd')::numeric <> 1020 then
    raise exception 'profile_page plans_monthly_usd (multi-plan) %', public.profile_page('tm-test-alice', 'week') ->> 'plans_monthly_usd';
  end if;
  if abs((public.badge_stats('tm-test-alice', 'week') ->> 'roi')::numeric - round(125.968 / (1020 * 7 / 30.4375), 2)) > 0.011 then
    raise exception 'badge roi (multi-plan) %', public.badge_stats('tm-test-alice', 'week') ->> 'roi';
  end if;
end $$;
reset role;

-- ROI board floor: plans under $20/month (a $1 custom line) are not ranked on the ROI board,
-- but still appear on the value board and still get a profile/badge ROI.
update public.profiles set plans = '{"openai":[{"plan":"custom","label":"promo","monthly":1,"qty":1}]}' where handle = 'tm-test-alice';
set local role anon;
do $$
begin
  if exists (select 1 from public.leaderboard('week', 'roi') where handle = 'tm-test-alice') then
    raise exception 'roi floor: alice with a $1 plan must not be ranked on the roi board';
  end if;
  if not exists (select 1 from public.leaderboard('week', 'value') where handle = 'tm-test-alice') then
    raise exception 'roi floor: alice must still be on the value board';
  end if;
  if public.badge_stats('tm-test-alice', 'week') ->> 'roi' is null then
    raise exception 'roi floor: badge roi should still be computed for the owner';
  end if;
end $$;
reset role;
update public.profiles set plans = '{"claude":[{"plan":"max-20x","qty":5},{"plan":"pro","qty":1}]}' where handle = 'tm-test-alice';

-- --------------------------------------------------------------- signed-in users
select set_config('request.jwt.claims', json_build_object('sub', carol, 'role', 'authenticated')::text, true) from t_ids;
set local role authenticated;

do $$
begin
  if public.profile_page('tm-test-carol', 'week') is null then raise exception 'carol cannot see her own private profile'; end if;
  if not (public.profile_page('tm-test-carol', 'week') ->> 'is_you')::boolean then raise exception 'is_you should be true'; end if;
  if (public.profile_page('tm-test-carol', 'week') -> 'plans') <> '{"claude":[{"plan":"pro","qty":2}]}'::jsonb then
    raise exception 'profile_page should return plans as stored, got %', public.profile_page('tm-test-carol', 'week') -> 'plans';
  end if;
  if (public.profile_page('tm-test-carol', 'week') ->> 'plans_monthly_usd')::numeric <> 40 then
    raise exception 'profile_page plans_monthly_usd %', public.profile_page('tm-test-carol', 'week') ->> 'plans_monthly_usd';
  end if;
  if (select count(*) from public.buckets) <> 1 then raise exception 'carol should read exactly her 1 bucket row'; end if;
  begin
    update public.profiles set handle = 'tm-test-carol2' where handle = 'tm-test-carol';
    raise exception 'handle should not be updatable';
  exception when insufficient_privilege then null;
  end;
  update public.profiles set plans = '{"claude":"max-5x"}' where handle = 'tm-test-carol';
  if not found then raise exception 'carol could not update her plans'; end if;
  update public.profiles set plans = '{"claude":[{"plan":"max-5x","qty":3}],"openai":[{"plan":"custom","label":"Codex","monthly":100}]}'
  where handle = 'tm-test-carol';
  if not found then raise exception 'carol could not save plans in the list shape'; end if;
  begin
    update public.profiles set plans = jsonb_build_object('claude', repeat('x', 5000)) where handle = 'tm-test-carol';
    raise exception 'an oversized plans document (>4KB) was accepted';
  exception when check_violation then null;
  end;
  begin
    update public.profiles set avatar_url = 'http://example.com/a.png' where handle = 'tm-test-carol';
    raise exception 'non-https avatar_url was accepted';
  exception when check_violation then null;
  end;
  update public.profiles set public = true where handle = 'tm-test-bob';
  if found then raise exception 'carol updated bob'; end if;
end $$;

reset role;

-- --------------------------------------------------------------------------- orgs
select set_config('request.jwt.claims', json_build_object('sub', alice, 'role', 'authenticated')::text, true) from t_ids;
set local role authenticated;
select public.create_org('tm-test-org', 'Test Org', true);
reset role;

create temp table t_org as select invite_code from public.orgs where slug = 'tm-test-org';
grant select on t_org to authenticated;

select set_config('request.jwt.claims', json_build_object('sub', carol, 'role', 'authenticated')::text, true) from t_ids;
set local role authenticated;
select public.join_org((select invite_code from t_org));
do $$
begin
  if (public.org_page('tm-test-org', 'week') ->> 'invite_code') is null then raise exception 'members should see the invite code'; end if;
  if jsonb_array_length(public.org_page('tm-test-org', 'week') -> 'members') <> 2 then raise exception 'members should see every member'; end if;
end $$;
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
declare o jsonb := public.org_page('tm-test-org', 'week');
begin
  if o ->> 'invite_code' is not null then raise exception 'anon sees invite code'; end if;
  if jsonb_array_length(o -> 'members') <> 1 then raise exception 'anon should see only the public member: %', o -> 'members'; end if;
  if (o ->> 'hidden_members')::int <> 1 then raise exception 'hidden_members %', o ->> 'hidden_members'; end if;
  if (o ->> 'api_equiv_usd')::numeric not between 225.96 and 225.98 then raise exception 'org total %', o ->> 'api_equiv_usd'; end if;
  if (select member_count from public.org_leaderboard('week') where slug = 'tm-test-org') <> 2 then raise exception 'org_leaderboard member_count'; end if;
  begin
    perform invite_code from public.orgs;
    raise exception 'anon can select orgs.invite_code';
  exception when insufficient_privilege then null;
  end;
  begin
    perform owner_id from public.orgs;
    raise exception 'anon can select orgs.owner_id';
  exception when insufficient_privilege then null;
  end;
  begin
    perform user_id from public.org_members;
    raise exception 'anon can select org_members';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.gen_code(8);
    raise exception 'anon can call gen_code';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.consume_link_code('ABCDEFGH');
    raise exception 'anon can call consume_link_code';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.leave_org('tm-test-org');
    raise exception 'anon can call leave_org';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- org owner cannot leave their own org; non-owner member can leave via leave_org()
select set_config('request.jwt.claims', json_build_object('sub', alice, 'role', 'authenticated')::text, true) from t_ids;
set local role authenticated;
do $$
begin
  begin
    perform public.leave_org('tm-test-org');
    raise exception 'org owner was allowed to leave own org';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select set_config('request.jwt.claims', json_build_object('sub', carol, 'role', 'authenticated')::text, true) from t_ids;
set local role authenticated;
do $$
begin
  perform public.leave_org('tm-test-org');
  begin
    perform public.leave_org('tm-test-org');
    raise exception 'leaving a second time should fail';
  exception when no_data_found then null;
  end;
end $$;
reset role;
do $$
begin
  if (select count(*) from public.org_members where org_id = (select id from public.orgs where slug = 'tm-test-org')) <> 1 then
    raise exception 'carol should have been removed from tm-test-org';
  end if;
end $$;

-- ----------------------------------------------------------------- link-code handoff
insert into public.link_codes (code, user_id, token_plain, device_id)
select 'ABCDEFGH', alice, 'tmx_test_plain', dev_a from t_ids;

do $$
declare r record; n int;
begin
  select * into r from public.consume_link_code('ABCDEFGH');
  if r.token is distinct from 'tmx_test_plain' or r.handle is distinct from 'tm-test-alice' then
    raise exception 'first poll should return the token, got %', r;
  end if;
  select count(*) into n from public.consume_link_code('ABCDEFGH');
  if n <> 0 then raise exception 'second poll must return nothing'; end if;
  if (select token_plain from public.link_codes where code = 'ABCDEFGH') is not null then raise exception 'plaintext not nulled'; end if;
  begin
    insert into public.link_codes (code) values ('ABCDEFG0');
    raise exception 'link code alphabet check missing';
  exception when check_violation then null;
  end;
  begin
    insert into public.buckets (user_id, device_id, ts, source, model)
    select alice, dev_a, h + interval '30 minutes', 'claude', 'x' from t_ids;
    raise exception 'whole-hour check missing';
  exception when check_violation then null;
  end;
end $$;

-- ------------------------------------------------- v0.2: push granularity and replace
do $$
declare
  dev uuid := (select dev_b from t_ids);
  day0 timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  mon timestamptz := date_trunc('week', now() at time zone 'utc') at time zone 'utc';
  n int;
begin
  if (select count(*) from public.buckets where granularity <> 'hour') <> 0 then
    raise exception 'existing rows should default to hour';
  end if;
  begin
    insert into public.buckets (user_id, device_id, ts, source, model, granularity)
    select bob, dev_b, day0 + interval '1 hour', 'claude', 'x', 'day' from t_ids;
    raise exception 'day rows must start at 00:00 UTC';
  exception when check_violation then null;
  end;
  begin
    insert into public.buckets (user_id, device_id, ts, source, model, granularity)
    select bob, dev_b, mon + interval '1 day', 'claude', 'x', 'week' from t_ids;
    raise exception 'week rows must start on a Monday';
  exception when check_violation then null;
  end;
  begin
    insert into public.buckets (user_id, device_id, ts, source, model, granularity)
    select bob, dev_b, mon, 'claude', 'x', 'fortnight' from t_ids;
    raise exception 'granularity must be hour, day or week';
  exception when check_violation then null;
  end;

  -- bob had 3 hourly rows on dev_b; a replace leaves exactly the batch, all daily
  n := public.replace_device_buckets(dev, jsonb_build_array(
    jsonb_build_object('ts', day0, 'source', 'codex', 'model', 'tm-test-model', 'granularity', 'day',
      'input', 1000000, 'cache_read', 0, 'cache_write_5m', 0, 'cache_write_1h', 0, 'output', 100000,
      'reasoning', 0, 'requests', 3, 'conversations', 1),
    jsonb_build_object('ts', day0 - interval '1 day', 'source', 'claude', 'model', 'tm-test-model', 'granularity', 'day',
      'input', 0, 'cache_read', 0, 'cache_write_5m', 0, 'cache_write_1h', 0, 'output', 10000)
  ));
  if n <> 2 then raise exception 'replace_device_buckets wrote % rows, expected 2', n; end if;
  if (select count(*) from public.buckets where device_id = dev) <> 2 then raise exception 'replace kept old rows'; end if;
  if exists (select 1 from public.buckets where device_id = dev and granularity <> 'day') then raise exception 'replace granularity'; end if;
  if exists (select 1 from public.buckets where device_id = dev and user_id <> (select bob from t_ids)) then
    raise exception 'replace must take the user from the device';
  end if;
  if (select count(*) from public.buckets where device_id = (select dev_a from t_ids)) <> 2 then
    raise exception 'replace touched another device';
  end if;

  -- an empty batch clears the device
  if public.replace_device_buckets(dev, '[]'::jsonb) <> 0 then raise exception 'empty replace'; end if;
  if exists (select 1 from public.buckets where device_id = dev) then raise exception 'empty replace kept rows'; end if;
  -- duplicate keys in one batch keep the last row instead of raising SQLSTATE 21000
  if public.replace_device_buckets(dev, jsonb_build_array(
    jsonb_build_object('ts', mon, 'source', 'codex', 'model', 'tm-test-model', 'granularity', 'week',
      'input', 1, 'cache_read', 0, 'cache_write_5m', 0, 'cache_write_1h', 0, 'output', 0),
    jsonb_build_object('ts', mon, 'source', 'codex', 'model', 'tm-test-model', 'granularity', 'week',
      'input', 1000000, 'cache_read', 0, 'cache_write_5m', 0, 'cache_write_1h', 0, 'output', 0))) <> 1 then
    raise exception 'duplicate replace_device_buckets should keep 1 row';
  end if;
  if (select input from public.buckets where device_id = dev limit 1) <> 1000000 then
    raise exception 'duplicate replace_device_buckets should keep last row';
  end if;

  begin
    perform public.replace_device_buckets('00000000-0000-4000-8000-0000000000ff', '[]'::jsonb);
    raise exception 'unknown device should fail';
  exception when no_data_found then null;
  end;
  begin
    perform public.replace_device_buckets(dev, '{}'::jsonb);
    raise exception 'non-array rows should fail';
  exception when invalid_parameter_value then null;
  end;

  update public.devices set last_push_at = now() where id = dev;
end $$;

set local role anon;
do $$
begin
  if public.profile_page('tm-test-bob', 'all') ->> 'granularity' <> 'week' then
    raise exception 'profile granularity %, expected week', public.profile_page('tm-test-bob', 'all') ->> 'granularity';
  end if;
  if public.profile_page('tm-test-alice', 'all') ->> 'granularity' <> 'hour' then
    raise exception 'alice never pushed coarse rows';
  end if;
  begin
    perform public.replace_device_buckets((select dev_b from t_ids), '[]'::jsonb);
    raise exception 'anon can call replace_device_buckets';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- ------------------------------------------------------------------ v0.2: sponsors
insert into public.sponsors (slug, name, tagline, url, placements, starts_at, ends_at, active) values
  ('tm-test-live', 'Live Co', 'Ships things', 'https://example.com', '{leaderboard:value,profile}', now() - interval '1 day', now() + interval '1 day', true),
  ('tm-test-off', 'Off Co', '', 'https://example.com', '{leaderboard:value}', now() - interval '1 day', now() + interval '1 day', false),
  ('tm-test-old', 'Old Co', '', 'https://example.com', '{leaderboard:value}', now() - interval '9 days', now() - interval '1 day', true);

do $$
begin
  begin
    insert into public.sponsors (slug, name, url, placements) values ('tm-test-bad', 'Bad', 'https://x.test', '{sidebar}');
    raise exception 'placement check missing';
  exception when check_violation then null;
  end;
  begin
    insert into public.sponsors (slug, name, url) values ('tm-test-http', 'Bad', 'http://x.test');
    raise exception 'sponsor url must be https';
  exception when check_violation then null;
  end;
  begin
    insert into public.sponsors (slug, name, url, tagline) values ('tm-test-long', 'Bad', 'https://x.test', repeat('x', 81));
    raise exception 'tagline length check missing';
  exception when check_violation then null;
  end;
  perform public.record_sponsor_impression((select id from public.sponsors where slug = 'tm-test-live'), 'leaderboard:value');
  perform public.record_sponsor_impression((select id from public.sponsors where slug = 'tm-test-live'), 'leaderboard:value', 4);
  if (select count from public.sponsor_impressions i join public.sponsors s on s.id = i.sponsor_id
      where s.slug = 'tm-test-live' and i.placement = 'leaderboard:value') <> 5 then
    raise exception 'impressions should add up to 5';
  end if;
end $$;

set local role anon;
do $$
declare n int;
begin
  select count(*) into n from public.sponsors where slug like 'tm-test-%';
  if n <> 1 then raise exception 'anon should see only the live sponsor, saw %', n; end if;
  if not exists (select 1 from public.sponsors where slug = 'tm-test-live' and placements @> '{profile}') then
    raise exception 'placement filter';
  end if;
  begin
    insert into public.sponsors (slug, name, url) values ('tm-test-anon', 'Anon', 'https://x.test');
    raise exception 'anon can insert sponsors';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_sponsor_impression((select id from public.sponsors where slug = 'tm-test-live'), 'profile');
    raise exception 'anon can record impressions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from public.sponsor_impressions;
    raise exception 'anon can read impressions';
  exception when insufficient_privilege then null;
  end;
  if (select month_usd from public.site_stats()) is null then raise exception 'site_stats month_usd missing'; end if;
end $$;
reset role;

select 'schema.test.sql: all assertions passed' as result;
rollback;
