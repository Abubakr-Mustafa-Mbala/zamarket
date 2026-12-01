-- ============================================================
-- 47. Search phrases rest instead of retiring, and costs show reserved vs actual.
-- A phrase that finds nobody 8 times in a row now rests for 30 days, then is
-- tried again (demand changes: nobody wants a Fortuner today, someone does next
-- month). A phrase that finds a buyer starts its count again.
-- Each run keeps what it reserved before starting next to what it really cost,
-- so the difference is visible.
-- Safe to re-run.
-- ============================================================

alter table public.discovery_queries add column if not exists empty_streak int not null default 0;
alter table public.discovery_queries add column if not exists paused_until timestamptz;
alter table public.discovery_queries drop constraint if exists discovery_queries_status_check;
alter table public.discovery_queries add constraint discovery_queries_status_check check (status in ('active', 'paused', 'retired'));
update public.discovery_queries set status = 'paused', paused_until = coalesce(paused_until, now() + interval '30 days') where status = 'retired';
alter table public.discovery_settings add column if not exists rest_days int not null default 30;
alter table public.discovery_runs add column if not exists reserved_usd numeric(10,4);

create or replace function public.discovery_run_reserved() returns trigger language plpgsql as $$
begin new.reserved_usd := coalesce(new.reserved_usd, new.cost_usd); return new; end $$;
drop trigger if exists trg_discovery_run_reserved on public.discovery_runs;
create trigger trg_discovery_run_reserved before insert on public.discovery_runs for each row execute function discovery_run_reserved();

create or replace function public.discovery_run_done() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int; rest int;
begin
  if old.status = 'running' and new.status <> 'running' and new.query_id is not null then
    select retire_after, rest_days into lim, rest from discovery_settings where id = 1;
    update discovery_queries set runs = runs + 1, results = results + coalesce(new.found, 0), kept = kept + coalesce(new.saved, 0),
      cost_usd = cost_usd + coalesce(new.cost_usd, 0), last_run_at = now(), last_kept_at = case when new.saved > 0 then now() else last_kept_at end,
      empty_streak = case when new.saved > 0 then 0 when new.status = 'ok' then empty_streak + 1 else empty_streak end,
      status = case when new.status = 'ok' and coalesce(new.saved, 0) = 0 and empty_streak + 1 >= coalesce(lim, 8) then 'paused' else status end,
      paused_until = case when new.status = 'ok' and coalesce(new.saved, 0) = 0 and empty_streak + 1 >= coalesce(lim, 8) then now() + make_interval(days => coalesce(rest, 30)) else paused_until end
    where id = new.query_id;
    -- rested phrases come back once their rest is over
    update discovery_queries set status = 'active', empty_streak = 0
     where campaign_id = (select campaign_id from discovery_queries where id = new.query_id) and status = 'paused' and paused_until <= now();
  end if;
  return new;
end $$;

-- Waking rested phrases also happens before choosing one.
create or replace function public.discovery_pick_query(p_campaign uuid) returns discovery_queries
language plpgsql security definer set search_path = public as $$
declare q discovery_queries;
begin
  update discovery_queries set status = 'active', empty_streak = 0 where campaign_id = p_campaign and status in ('paused', 'retired') and paused_until <= now();
  if not exists (select 1 from discovery_queries where campaign_id = p_campaign and status = 'active') then perform discovery_expand(p_campaign); end if;
  select * into q from discovery_queries where campaign_id = p_campaign and status = 'active'
   order by (last_run_at is null or last_run_at < now() - interval '1 day') desc, (runs = 0) desc, (origin = 'yours') desc,
            (kept + 1.0) / (runs + 2) desc, last_run_at nulls first
   limit 1;
  return q;
end $$;
revoke all on function public.discovery_pick_query(uuid) from public, anon, authenticated;

create or replace function public.set_discovery_query(p_campaign uuid, p_query text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status = 'add' then
    if length(trim(coalesce(p_query, ''))) < 4 then raise exception 'Write the phrase buyers would use'; end if;
    insert into discovery_queries (campaign_id, query, origin) values (p_campaign, left(trim(p_query), 120), 'yours')
    on conflict (campaign_id, lower(query)) do update set status = 'active', empty_streak = 0, paused_until = null;
  elsif p_status = 'regenerate' then perform discovery_expand(p_campaign);
  elsif p_status = 'active' then
    update discovery_queries set status = 'active', empty_streak = 0, paused_until = null where campaign_id = p_campaign and lower(query) = lower(p_query);
  elsif p_status in ('paused', 'retired') then   -- you rest it by hand: back in 30 days
    update discovery_queries set status = 'paused', paused_until = now() + make_interval(days => (select rest_days from discovery_settings where id = 1))
     where campaign_id = p_campaign and lower(query) = lower(p_query);
  else raise exception 'Unknown action'; end if;
end $$;
revoke all on function public.set_discovery_query(uuid, text, text) from public, anon; grant execute on function public.set_discovery_query(uuid, text, text) to authenticated;
