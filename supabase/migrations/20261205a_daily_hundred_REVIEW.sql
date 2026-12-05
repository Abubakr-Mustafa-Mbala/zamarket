-- 65. Today's growth checklist: the Rule of 100.
-- Each day: post on every channel, and make 100 reach-outs (people you know,
-- offices, calls, visits, messages). Reach-outs you log in Customer Finder and
-- the automatic office emails count by themselves; the rest you tap in.
begin;

create table if not exists public.daily_actions (
  user_id uuid not null default auth.uid(),
  day date not null,
  key text not null check (key in ('post_instagram', 'post_facebook', 'post_tiktok', 'post_youtube', 'post_status', 'warm', 'calls', 'visits', 'dms')),
  n int not null default 0 check (n between 0 and 1000),
  updated_at timestamptz not null default now(),
  primary key (user_id, day, key)
);
alter table public.daily_actions enable row level security;
drop policy if exists daily_actions_own on public.daily_actions;
create policy daily_actions_own on public.daily_actions for select using (user_id = auth.uid());

create or replace function public.bump_daily_action(p_key text, p_delta int) returns int
language plpgsql security definer set search_path = public as $$
declare d date := lusaka_date(now()); v int;
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed'; end if;
  if p_key like 'post\_%' then
    insert into daily_actions (user_id, day, key, n) values (auth.uid(), d, p_key, case when p_delta > 0 then 1 else 0 end)
    on conflict (user_id, day, key) do update set n = case when p_delta > 0 then 1 else 0 end, updated_at = now() returning n into v;
  else
    insert into daily_actions (user_id, day, key, n) values (auth.uid(), d, p_key, greatest(0, least(p_delta, 1000)))
    on conflict (user_id, day, key) do update set n = greatest(0, least(daily_actions.n + p_delta, 1000)), updated_at = now() returning n into v;
  end if;
  return v;
end $$;
revoke all on function public.bump_daily_action(text, int) from public, anon;
grant execute on function public.bump_daily_action(text, int) to authenticated;

-- Today, and the last 7 days, for the signed-in person (the automatic counts are the team's).
create or replace function public.my_today() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d date := lusaka_date(now()); start timestamptz := (d::timestamp at time zone 'Africa/Lusaka'); manual jsonb; week jsonb;
  em int := 0; warm int := 0; office int := 0;
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed'; end if;
  select coalesce(jsonb_object_agg(key, n), '{}') into manual from daily_actions where user_id = auth.uid() and day = d;
  begin select count(*) into em from email_outbox where kind = 'abm_outreach' and created_at >= start; exception when others then em := 0; end;
  select count(*) filter (where list = 'warm'), count(*) filter (where list <> 'warm') into warm, office from leads where last_contact_at >= start;
  select coalesce(jsonb_agg(jsonb_build_object('day', g::date, 'total', t) order by g), '[]') into week from (
    select g, coalesce((select sum(n) from daily_actions a where a.user_id = auth.uid() and a.day = g::date and a.key not like 'post\_%'), 0)
            + (select count(*) from leads l where l.last_contact_at >= (g::timestamp at time zone 'Africa/Lusaka') and l.last_contact_at < ((g + interval '1 day')::timestamp at time zone 'Africa/Lusaka')) as t
      from generate_series(d - 6, d, interval '1 day') g) w;
  return jsonb_build_object('day', d, 'manual', manual, 'auto', jsonb_build_object('emails', em, 'warm_logged', warm, 'office_logged', office), 'week', week);
end $$;
revoke all on function public.my_today() from public, anon;
grant execute on function public.my_today() to authenticated;

commit;
