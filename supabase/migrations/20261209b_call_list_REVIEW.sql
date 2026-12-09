-- SQL 70: Today's calls. Businesses the machine found, with a public phone
-- number, put in order for a person to ring. Each call is one tap to record;
-- "call back" brings them back on the right day; "interested" makes them a
-- lead; "stop" is respected for good.
alter table public.business_accounts add column if not exists call_on date;
alter table public.business_accounts add column if not exists last_called_at timestamptz;
alter table public.business_accounts add column if not exists call_count int not null default 0;
alter table public.business_accounts add column if not exists no_answers int not null default 0;
create index if not exists business_accounts_calls on public.business_accounts (call_on, tier, score desc) where phone is not null;

create or replace function public.call_list_today(p_limit int default 40) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare today date := lusaka_date(now());
begin
  perform discovery_staff();
  return jsonb_build_object(
    'today', today,
    'done', (select coalesce(jsonb_object_agg(o, n), '{}') from (
        select split_part(detail, ':', 1) o, count(*) n from account_activities
        where kind = 'call' and lusaka_date(created_at) = today group by 1) x),
    'calls', (select coalesce(jsonb_agg(c order by c->>'due' desc, (c->>'tier')::int, (c->>'score')::int desc), '[]') from (
        select jsonb_build_object(
          'id', a.id, 'name', a.name, 'phone', a.phone, 'industry', a.industry, 'area', a.area, 'address', a.address, 'website', a.website,
          'tier', a.tier, 'score', a.score, 'stage', a.stage, 'calls', a.call_count, 'no_answers', a.no_answers,
          'due', (a.call_on is not null and a.call_on <= today),
          'last_called', a.last_called_at, 'offer', p.offer, 'pitch', p.pitch,
          'why', left(coalesce(a.brief->>'what_they_do', a.brief->>'summary', ''), 300),
          'people', (select coalesce(jsonb_agg(jsonb_build_object('name', k.name, 'role', k.role)), '[]') from (
              select name, role from account_contacts where account_id = a.id and status in ('found', 'confirmed') order by status desc, created_at limit 2) k),
          'last_note', (select detail from account_activities where account_id = a.id and kind = 'call' order by created_at desc limit 1)) c
        from business_accounts a left join abm_profiles p on p.id = a.profile_id
        where a.phone is not null and length(regexp_replace(a.phone, '\D', '', 'g')) >= 9
          and not a.opted_out and a.stage not in ('won', 'lost', 'disqualified')
          and (a.call_on <= today or (a.call_on is null and (a.last_called_at is null or a.last_called_at < now() - interval '3 days')))
        order by (a.call_on is not null and a.call_on <= today) desc, a.tier, a.score desc
        limit greatest(1, least(coalesce(p_limit, 40), 100))) y));
end $$;

create or replace function public.log_call(p_id uuid, p_outcome text, p_note text default null, p_call_on date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a business_accounts; today date := lusaka_date(now()); next date;
begin
  perform discovery_staff();
  select * into a from business_accounts where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if p_outcome not in ('no_answer', 'call_back', 'interested', 'ordered', 'not_interested', 'wrong_number', 'do_not_call') then raise exception 'Unknown outcome'; end if;
  next := case p_outcome
    when 'no_answer' then today + case when a.no_answers >= 2 then 7 else 1 end
    when 'call_back' then coalesce(p_call_on, today + 2)
    when 'interested' then coalesce(p_call_on, today + 2)
    else null end;
  update business_accounts set
    last_called_at = now(), call_count = call_count + 1,
    no_answers = case when p_outcome = 'no_answer' then no_answers + 1 else 0 end,
    call_on = next,
    phone = case when p_outcome = 'wrong_number' then null else phone end,
    updated_at = now()
  where id = a.id;
  insert into account_activities (account_id, kind, detail) values (a.id, 'call', p_outcome || coalesce(': ' || nullif(left(trim(p_note), 400), ''), ''));
  if p_outcome = 'interested' and a.stage not in ('replied', 'meeting', 'proposal') then perform set_account_stage_core(a.id, 'replied', p_note); end if;
  if p_outcome = 'ordered' then perform set_account_stage_core(a.id, 'won', coalesce(p_note, 'Ordered after a call')); end if;
  if p_outcome = 'not_interested' then perform set_account_stage_core(a.id, 'lost', coalesce(p_note, 'Not interested on the phone')); end if;
  if p_outcome = 'do_not_call' then perform set_account_stage_core(a.id, 'opted_out', p_note); end if;
  return jsonb_build_object('ok', true, 'call_on', next);
end $$;

revoke all on function public.call_list_today(int) from public, anon;
grant execute on function public.call_list_today(int) to authenticated;
revoke all on function public.log_call(uuid, text, text, date) from public, anon;
grant execute on function public.log_call(uuid, text, text, date) to authenticated;

-- Check: how many businesses can be called today.
select count(*) as ready_to_call from business_accounts where phone is not null and length(regexp_replace(phone, '\D', '', 'g')) >= 9 and not opted_out and stage not in ('won', 'lost', 'disqualified');
