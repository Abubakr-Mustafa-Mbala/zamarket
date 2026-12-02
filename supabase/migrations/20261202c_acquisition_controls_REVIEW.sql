-- 57. Acquisition controls and office lunch pilot. Apply after SQL 56.
begin;

-- Use role-filtered RPCs for research records and campaign budgets.
create or replace function public.mk_discovery_runs(p_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (can_market() or can_see_budget()) then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(
    case when can_see_budget() then x.data
         else mk_strip(x.data) - 'error' - 'diag' || jsonb_build_object(
           'error', case when x.status = 'failed' then 'Run failed. See the recorded outcome.' when x.status = 'skipped' then 'Run skipped.' end)
    end order by x.started_at desc), '[]')
    from (select r.status, r.started_at, to_jsonb(r) - 'worker_started_at' ||
                 jsonb_build_object('campaign', jsonb_build_object('name', c.name)) as data
          from discovery_runs r left join discovery_campaigns c on c.id = r.campaign_id
          where p_id is null or r.id = p_id order by r.started_at desc limit 40) x);
end $$;

create or replace function public.mk_discovery_campaigns() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform discovery_staff();
  return (select coalesce(jsonb_agg(case when can_see_budget() then to_jsonb(c)
    else to_jsonb(c) - 'max_cost_month_usd' end order by c.created_at desc), '[]') from discovery_campaigns c);
end $$;

create or replace function public.mk_abm_profiles() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform discovery_staff();
  return (select coalesce(jsonb_agg(case when can_see_budget() then to_jsonb(p)
    else to_jsonb(p) - 'max_cost_month_usd' - 'last_error' end order by p.created_at), '[]') from abm_profiles p);
end $$;

create or replace function public.mk_discovery_spent() returns numeric
language sql stable security definer set search_path = public as $$
  select case when can_see_budget() then discovery_spent(null) end;
$$;

revoke select on public.discovery_runs, public.discovery_campaigns, public.abm_profiles from public, anon, authenticated;
revoke all on function public.discovery_spent(uuid) from public, anon, authenticated;
revoke all on function public.mk_discovery_runs(uuid), public.mk_discovery_campaigns(), public.mk_abm_profiles(), public.mk_discovery_spent() from public, anon;
grant execute on function public.mk_discovery_runs(uuid), public.mk_discovery_campaigns(), public.mk_abm_profiles(), public.mk_discovery_spent() to authenticated;

-- Each paid discovery/ABM run can enter the provider code once.
alter table public.discovery_runs add column if not exists worker_started_at timestamptz;
create or replace function public.start_discovery_worker(p_run uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update discovery_runs set worker_started_at = now()
  where id = p_run and status = 'running' and worker_started_at is null
    and started_at >= now() - interval '10 minutes';
  return found;
end $$;
revoke all on function public.start_discovery_worker(uuid) from public, anon, authenticated;
grant execute on function public.start_discovery_worker(uuid) to service_role;

-- A small office lunch pipeline on top of the existing ABM account and CRM.
alter table public.business_accounts
  add column if not exists acquisition_owner_id uuid references public.profiles(id) on delete set null,
  add column if not exists acquisition_campaign_id uuid references public.campaigns(id) on delete set null,
  add column if not exists acquisition_next_action text,
  add column if not exists acquisition_due_on date;

create or replace function public.save_office_acquisition(p_account uuid, p_campaign uuid, p_action text, p_due date, p_owner uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare a business_accounts; assigned uuid;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select b.* into a from business_accounts b join abm_profiles p on p.id = b.profile_id
    where b.id = p_account and p.offer = 'lunch' for update of b;
  if not found then raise exception 'Choose an office lunch account'; end if;
  if a.opted_out or a.stage in ('lost', 'disqualified') then raise exception 'This office is closed to outreach'; end if;
  if a.acquisition_owner_id is not null and a.acquisition_owner_id <> auth.uid() and not can_approve() then
    raise exception 'This office is assigned to someone else' using errcode = '42501';
  end if;
  assigned := coalesce(p_owner, a.acquisition_owner_id, auth.uid());
  if p_owner is not null and not can_approve() then raise exception 'Founder or Operations assigns the owner' using errcode = '42501'; end if;
  if not exists (select 1 from profiles where id = assigned and role::text in ('founder', 'ops', 'marketing')) then
    raise exception 'Choose a member of the marketing team';
  end if;
  if p_campaign is null or not exists (select 1 from campaigns where id = p_campaign and status = 'active' and goal = 'customers') then
    raise exception 'Choose an active campaign';
  end if;
  if coalesce(length(trim(p_action)), 0) not between 3 and 180 or p_due is null then
    raise exception 'Enter a next action and due date';
  end if;
  update business_accounts set acquisition_owner_id = assigned,
    acquisition_campaign_id = p_campaign, acquisition_next_action = trim(p_action), acquisition_due_on = p_due,
    updated_at = now() where id = a.id;
  if a.lead_id is not null then
    update leads set owner_id = assigned,
      campaign_id = p_campaign, next_follow_up = p_due, updated_at = now() where id = a.lead_id;
  end if;
  insert into account_activities(account_id, kind, detail)
    values(a.id, 'plan', trim(p_action) || ' · due ' || p_due::text);
end $$;

create or replace function public.office_acquisition_queue() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.due, x.name), '[]') from (
    select b.id, b.name, b.stage, b.acquisition_next_action as action,
      coalesce(b.acquisition_due_on, b.follow_up_on) as due, c.name as campaign, p.full_name as owner
    from business_accounts b left join profiles p on p.id = b.acquisition_owner_id
      left join campaigns c on c.id = b.acquisition_campaign_id
    where (can_approve() or b.acquisition_owner_id = auth.uid()) and b.acquisition_next_action is not null
      and not b.opted_out and b.stage not in ('won', 'lost', 'disqualified')
    order by due, b.name limit 50
  ) x);
end $$;
revoke all on function public.save_office_acquisition(uuid, uuid, text, date, uuid), public.office_acquisition_queue() from public, anon;
grant execute on function public.save_office_acquisition(uuid, uuid, text, date, uuid), public.office_acquisition_queue() to authenticated;

create or replace function public.sync_office_acquisition_lead() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lead_id is not null and new.acquisition_owner_id is not null then
    update leads set owner_id = coalesce(owner_id, new.acquisition_owner_id),
      campaign_id = coalesce(campaign_id, new.acquisition_campaign_id),
      next_follow_up = coalesce(new.acquisition_due_on, next_follow_up),
      updated_at = now() where id = new.lead_id;
  end if;
  return new;
end $$;
revoke all on function public.sync_office_acquisition_lead() from public, anon, authenticated;
drop trigger if exists trg_sync_office_acquisition_lead on public.business_accounts;
create trigger trg_sync_office_acquisition_lead after update of lead_id on public.business_accounts
for each row when (new.lead_id is distinct from old.lead_id) execute function public.sync_office_acquisition_lead();
-- Explicitly attach cleared bookings to an owned opportunity. One booking has
-- one credited account. Renewals are additional bookings for the same office.
create table if not exists public.office_acquisition_bookings (
  plan_id uuid primary key references public.meal_plans(id) on delete cascade,
  account_id uuid not null references public.business_accounts(id),
  campaign_id uuid not null references public.campaigns(id),
  variable_cost_zmw numeric(14,2) check (variable_cost_zmw >= 0),
  recorded_by uuid references public.profiles(id),
  recorded_at timestamptz not null default now()
);
alter table public.office_acquisition_bookings enable row level security;
revoke all on public.office_acquisition_bookings from public, anon, authenticated;

create or replace function public.credit_office_booking(p_account uuid, p_plan_number bigint, p_variable_cost numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; m meal_plans; existing office_acquisition_bookings;
begin
  if not can_approve() then raise exception 'Founder or Operations approval is required' using errcode = '42501'; end if;
  select * into a from business_accounts where id = p_account for update;
  if not found then raise exception 'Office account not found'; end if;
  if a.acquisition_owner_id is null or a.acquisition_campaign_id is null then
    raise exception 'Assign the office to a campaign first';
  end if;
  select * into m from meal_plans where plan_number = p_plan_number for update;
  if not found or m.status not in ('first_paid', 'paid') or (
    exists (select 1 from orders where meal_plan_id = m.id)
    and not exists (select 1 from orders where meal_plan_id = m.id and payment_status = 'paid'
      and status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'))
  ) then
    raise exception 'Choose a booking with recorded payment';
  end if;
  select * into existing from office_acquisition_bookings where plan_id = m.id;
  if existing.plan_id is not null then
    if existing.account_id = a.id then
      if p_variable_cost is not null and p_variable_cost is distinct from existing.variable_cost_zmw then
        update office_acquisition_bookings set variable_cost_zmw = p_variable_cost where plan_id = m.id;
        insert into account_activities(account_id, user_id, kind, detail)
          values(a.id, auth.uid(), 'cost_reconciled', 'Costs reconciled for lunch booking #' || m.plan_number);
      end if;
      return;
    end if;
    raise exception 'That booking is already credited to another account';
  end if;
  insert into office_acquisition_bookings(plan_id, account_id, campaign_id, variable_cost_zmw, recorded_by)
    values(m.id, a.id, a.acquisition_campaign_id, p_variable_cost, auth.uid());
  insert into account_activities(account_id, user_id, kind, detail)
    values(a.id, auth.uid(), 'payment', 'Payment recorded for lunch booking #' || m.plan_number);
end $$;

create or replace function public.office_acquisition_results() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.name), '[]') from (
    select c.id, c.name, count(distinct b.account_id) as paying_offices,
      count(*) as bookings, count(*) - count(distinct b.account_id) as repeat_bookings,
      case when can_see_budget() then count(*) filter (where b.variable_cost_zmw is not null) end as costed_bookings,
      case when can_see_budget() and count(*) = count(b.variable_cost_zmw)
        then sum(coalesce(paid.total, m.total) - b.variable_cost_zmw) end as contribution_zmw
    from office_acquisition_bookings b join meal_plans m on m.id = b.plan_id
      join campaigns c on c.id = b.campaign_id join business_accounts a on a.id = b.account_id
      left join lateral (
        select sum(o.total) as total from orders o where o.meal_plan_id = m.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review')
      ) paid on true
    where (can_approve() or a.acquisition_owner_id = auth.uid()) and m.status in ('first_paid', 'paid')
      and (not exists (select 1 from orders o where o.meal_plan_id = m.id)
        or exists (select 1 from orders o where o.meal_plan_id = m.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review')))
    group by c.id, c.name
  ) x);
end $$;
revoke all on function public.credit_office_booking(uuid, bigint, numeric), public.office_acquisition_results() from public, anon;
grant execute on function public.credit_office_booking(uuid, bigint, numeric), public.office_acquisition_results() to authenticated;


create or replace function public.abm_score(a business_accounts, p abm_profiles) returns jsonb
language plpgsql stable set search_path = public as $abm$
declare s discovery_settings; w jsonb; br jsonb := '[]'; total numeric := 0; pts numeric; k text; staff int;
  has_kind boolean := exists (select 1 from jsonb_array_elements(a.facts) f where f->>'kind' = 'kind');
begin
  select * into s from discovery_settings where id = 1; w := s.abm_weights;
  -- industry
  pts := case when a.industry is not null and p.kinds is not null and exists (select 1 from unnest(p.kinds) x where lower(a.industry) = lower(x) or lower(a.industry) like '%' || split_part(lower(x), '=', 2) || '%') then 1
              when a.industry is not null then 0.4 else 0 end;
  total := total + pts * (w->>'industry')::numeric; br := br || jsonb_build_object('part', 'Kind of business', 'points', round(pts * (w->>'industry')::numeric), 'of', (w->>'industry')::int, 'why', case when pts = 1 then 'One of the kinds this profile targets (' || a.industry || ')' when pts > 0 then 'A business, but not a kind this profile targets' else 'Kind of business unknown' end);
  -- location
  pts := case when a.facts @> '[{"kind":"in_area"}]' then 1 when lower(coalesce(a.address, '') || ' ' || coalesce(a.area, '')) like '%' || lower(coalesce(p.area, 'lusaka')) || '%' then 0.8 else 0 end;
  total := total + pts * (w->>'location')::numeric; br := br || jsonb_build_object('part', 'Location', 'points', round(pts * (w->>'location')::numeric), 'of', (w->>'location')::int, 'why', case when pts = 1 then 'Mapped inside ' || coalesce(p.area, 'the area') when pts > 0 then 'Address in ' || p.area else 'Location not confirmed' end);
  -- need (only facts from their own pages count)
  pts := case when a.facts @> '[{"kind":"need"}]' then 1 else 0 end;
  total := total + pts * (w->>'need')::numeric; br := br || jsonb_build_object('part', 'Evidence of need', 'points', round(pts * (w->>'need')::numeric), 'of', (w->>'need')::int, 'why', case when pts = 1 then 'Their own pages show it: ' || (select f->>'fact' from jsonb_array_elements(a.facts) f where f->>'kind' = 'need' limit 1) else 'No evidence yet: to be checked with them' end);
  -- capacity
  staff := substring(regexp_replace(coalesce(a.size_note, ''), '([0-9]),([0-9]{3})', '\1\2', 'g') from $size$^\s*([0-9]{1,7})(?![0-9,])\s*(?:(?:[-–—]|to)\s*[0-9]{1,7}\s*)?(?:\+\s*)?(?:employees?|staff|people|workers?)?\s*$$size$)::int;
  pts := case when staff >= 50 then 1 when staff >= 15 then 0.7 when a.facts @> '[{"kind":"capacity"}]' then 0.5 else 0 end;
  total := total + pts * (w->>'capacity')::numeric; br := br || jsonb_build_object('part', 'Size and capacity', 'points', round(pts * (w->>'capacity')::numeric), 'of', (w->>'capacity')::int, 'why', case when a.size_note is not null then 'They state: ' || a.size_note when pts > 0 then 'Their pages suggest an established business' else 'Size unknown (not guessed)' end);
  -- access
  pts := case when a.email is not null and a.phone is not null then 1 when a.email is not null or a.phone is not null then 0.7 when a.website is not null then 0.3 else 0 end;
  total := total + pts * (w->>'access')::numeric; br := br || jsonb_build_object('part', 'Way to reach them', 'points', round(pts * (w->>'access')::numeric), 'of', (w->>'access')::int, 'why', case when pts >= 0.7 then 'Public business contact: ' || concat_ws(', ', a.phone, a.email) when pts > 0 then 'Website only (contact form or visit)' else 'No public contact found yet' end);
  -- timing / signals
  pts := case when a.facts @> '[{"kind":"signal"}]' then 1 else 0 end;
  total := total + pts * (w->>'timing')::numeric; br := br || jsonb_build_object('part', 'Buying signal or timing', 'points', round(pts * (w->>'timing')::numeric), 'of', (w->>'timing')::int, 'why', case when pts = 1 then (select f->>'fact' from jsonb_array_elements(a.facts) f where f->>'kind' = 'signal' limit 1) else 'No signal seen' end);
  total := least(100, greatest(0, round(total) + coalesce(a.adjust, 0)));
  if coalesce(a.adjust, 0) <> 0 then br := br || jsonb_build_object('part', 'Your adjustment', 'points', a.adjust, 'of', 0, 'why', coalesce(a.adjust_note, 'Adjusted by hand')); end if;
  return jsonb_build_object('score', total, 'breakdown', br, 'tier', case when total >= (s.abm_tiers->>'tier1')::int then 1 when total >= (s.abm_tiers->>'tier2')::int then 2 else 3 end);
end $abm$;

create or replace function public.inquiries_report_core(p_days int default 14) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d int := greatest(1, least(coalesce(p_days, 14), 90)); today date := lusaka_date(now()); d0 date; since timestamptz;
  money boolean := can_see_earnings(); s discovery_settings;
begin
  perform discovery_staff();
  d0 := today - (d - 1);
  since := d0::timestamp at time zone 'Africa/Lusaka';
  select * into s from discovery_settings where id = 1;
  return (
  with inq as (
    select distinct on (e.visitor, lusaka_date(e.created_at)) lusaka_date(e.created_at) as day, coalesce(nullif(e.channel, ''), 'direct') as channel, e.kind
      from traffic_events e where e.created_at >= since and e.kind in ('whatsapp', 'call', 'enquiry')
     order by e.visitor, lusaka_date(e.created_at), e.created_at),
  chats as (select spent_on as day, 'metaads'::text as channel, sum(coalesce(chats, 0))::int as n from marketing_spend where spent_on >= d0 and chats > 0 group by 1),
  ords as (select lusaka_date(created_at) as day, coalesce(nullif(channel, ''), 'marketplace') as channel, count(*) as n, sum(subtotal) as rev
      from orders where created_at >= since and payment_status = 'paid' and status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review') group by 1, 2),
  spend as (select spend_channel(source) as channel, sum(amount) as amt, sum(clicks) as clicks from marketing_spend where spent_on >= d0 group by 1),
  per_day as (
    select day, channel, sum(n)::int as n from (select day, channel, count(*) as n from inq group by 1, 2 union all select day, channel, n from chats) z group by 1, 2),
  chans as (
    select channel from per_day union select channel from ords union select channel from spend)
  select jsonb_build_object(
    'days_back', d, 'from', d0, 'to', today, 'goal', s.inquiries_goal_day, 'can_see_money', money,
    'today', (select coalesce(sum(n), 0) from per_day where day = today),
    'yesterday', (select coalesce(sum(n), 0) from per_day where day = today - 1),
    'total', (select coalesce(sum(n), 0) from per_day),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', g.day, 'total', coalesce((select sum(n) from per_day p where p.day = g.day), 0),
                 'by', coalesce((select jsonb_object_agg(channel, n) from per_day p where p.day = g.day), '{}')) order by g.day), '[]')
              from (select generate_series(d0, today, interval '1 day')::date as day) g),
    'channels', (select coalesce(jsonb_agg(x order by (x->>'inquiries')::int desc, (x->>'orders')::int desc), '[]') from (
        select jsonb_build_object('channel', c.channel,
          'inquiries', coalesce((select sum(n) from per_day p where p.channel = c.channel), 0),
          'chats_from_ads', coalesce((select sum(n) from chats h where h.channel = c.channel), 0),
          'orders', coalesce((select sum(n) from ords o where o.channel = c.channel), 0),
          'revenue', case when money then coalesce((select sum(rev) from ords o where o.channel = c.channel), 0) end,
          'spend', (select amt from spend sp where sp.channel = c.channel),
          'clicks', (select clicks from spend sp where sp.channel = c.channel),
          'per_inquiry', (select round(sp.amt / nullif((select sum(n) from per_day p where p.channel = c.channel), 0), 2) from spend sp where sp.channel = c.channel),
          'per_order', (select round(sp.amt / nullif((select sum(n) from ords o where o.channel = c.channel), 0), 2) from spend sp where sp.channel = c.channel)) x
        from chans c) y),
    'kinds', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) n from inq group by 1) k),
    'to_call', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'phone', r.phone, 'kind', r.kind,
                   'wants', coalesce(nullif(concat_ws(' ', r.make, r.model), ''), r.wants, r.category), 'budget', r.budget_max, 'location', r.location, 'when', r.timeframe,
                   'at', r.created_at, 'seen', r.seen_at is not null,
                   'matches', (select count(*) from buyer_matches m where m.request_id = r.id)) order by r.seen_at nulls first, r.created_at desc), '[]')
                from (select * from buyer_requests where status = 'open' and created_at > now() - interval '14 days' order by seen_at nulls first, created_at desc limit 25) r),
    'followups', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'phone', l.phone, 'stage', l.stage, 'interest', l.interest, 'due', l.next_follow_up) order by l.next_follow_up), '[]')
                from (select * from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= today order by next_follow_up limit 25) l),
    'followups_count', (select count(*) from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= today),
    'posts', (select coalesce(jsonb_agg(to_jsonb(p) order by coalesce(p.views, p.reach, 0) desc), '[]')
                from (select id, platform, kind, left(caption, 140) as caption, url, posted_at, reach, views, likes, comments, shares, saves, clicks
                        from social_posts where posted_at > now() - interval '30 days' order by coalesce(views, reach, 0) desc limit 12) p),
    'social', (select jsonb_build_object('state', (select state from discovery_sources where key = 'meta'), 'ok_at', ok_at, 'tried_at', tried_at, 'page', page_name,
                 'instagram', ig_name, 'ad_account', ad_account, 'currency', currency, 'parts', parts, 'error', error) from social_sync where id = 1),
    'tracking', jsonb_build_object(
      'analytics', coalesce((select value #>> '{}' from settings where key = 'analytics_id'), '') ~* '^G-',
      'pixel', coalesce((select value #>> '{}' from settings where key = 'meta_pixel_id'), '') ~ '^\d{10,20}$',
      'usd_rate', s.usd_zmw_rate)
  ) from (select 1) one);
end $$;

create or replace function public.acq_attribute(p_days int default 120) returns jsonb
language plpgsql security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 120), 730)));
  bad text[] := array['cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'];
  r record; src jsonb; e jsonb; n int := 0; d int := 0; m int := 0;
begin
  -- orders (shop, including lunch orders)
  for r in select o.*, c.phone, ot.visitor, ot.via from orders o left join customers c on c.id = o.customer_id left join order_touches ot on ot.order_id = o.id where o.created_at >= since loop
    if r.status::text = any (bad) then delete from acq_conversions where order_id = r.id; continue; end if;
    select jsonb_build_object('engine', 'abm', 'ref', b.account_id, 'method', 'lead', 'evidence', 'Confirmed office lunch booking LP' || m.plan_number) into src
      from office_acquisition_bookings b join meal_plans m on m.id = b.plan_id where b.plan_id = r.meal_plan_id;
    if src is null then src := acq_source(r.phone, r.created_at, r.visitor, r.via, r.id); end if;
    if src is null then delete from acq_conversions where order_id = r.id; continue; end if;
    e := acq_order_earnings(r.id);
    insert into acq_conversions (kind, order_id, number, engine, ref_id, method, evidence, converted_at, paid, sales, earnings, earnings_final)
    values ('order', r.id, r.order_number, src->>'engine', (src->>'ref')::uuid, src->>'method', src->>'evidence', r.created_at,
            r.payment_status::text = 'paid', coalesce(r.subtotal, 0) - coalesce(r.discount, 0), (e->>'earnings')::numeric, (e->>'final')::boolean)
    on conflict (order_id) do update set engine = excluded.engine, ref_id = excluded.ref_id, method = excluded.method, evidence = excluded.evidence, paid = excluded.paid,
      sales = excluded.sales, earnings = excluded.earnings, earnings_final = excluded.earnings_final, updated_at = now();
    n := n + 1;
  end loop;
  -- vehicle deals closed (the sale happens off the site; the buyer's phone is on the deal)
  for r in select * from deals where status = 'closed' and coalesce(closed_at, updated_at) >= since loop
    src := acq_source(r.customer_phone, coalesce(r.closed_at, r.updated_at), null, null, null);
    if src is null then delete from acq_conversions where deal_id = r.id; continue; end if;
    insert into acq_conversions (kind, deal_id, number, engine, ref_id, method, evidence, converted_at, paid, sales, earnings, earnings_final)
    values ('deal', r.id, r.deal_number, src->>'engine', (src->>'ref')::uuid, src->>'method', src->>'evidence', coalesce(r.closed_at, r.updated_at),
            r.fee_status = 'received', coalesce(r.final_price, 0), round(coalesce(r.marketplace_amount, 0) - coalesce(r.reseller_amount, 0), 2), r.fee_status = 'received')
    on conflict (deal_id) do update set engine = excluded.engine, ref_id = excluded.ref_id, method = excluded.method, evidence = excluded.evidence, paid = excluded.paid,
      sales = excluded.sales, earnings = excluded.earnings, earnings_final = excluded.earnings_final, updated_at = now();
    d := d + 1;
  end loop;
  -- weekly lunch plans paid without a shop order (those with one are counted as orders)
  for r in select mp.* from meal_plans mp where mp.created_at >= since and mp.status <> 'cancelled' and not exists (select 1 from orders o where o.meal_plan_id = mp.id) loop
    select jsonb_build_object('engine', 'abm', 'ref', b.account_id, 'method', 'lead', 'evidence', 'Confirmed office lunch booking LP' || r.plan_number) into src
      from office_acquisition_bookings b where b.plan_id = r.id;
    if src is null then src := acq_source(r.customer_phone, r.created_at, null, null, null); end if;
    if src is null then delete from acq_conversions where meal_plan_id = r.id; continue; end if;
    insert into acq_conversions (kind, meal_plan_id, number, engine, ref_id, method, evidence, converted_at, paid, sales, earnings, earnings_final)
    values ('lunch', r.id, r.plan_number, src->>'engine', (src->>'ref')::uuid, src->>'method', src->>'evidence', r.created_at, r.status = 'paid', r.total,
            round(r.total * coalesce((select fee_pct_override from vendors where id = r.vendor_id), setting_num('marketplace_fee_pct')) / 100, 2), false)
    on conflict (meal_plan_id) do update set engine = excluded.engine, ref_id = excluded.ref_id, method = excluded.method, evidence = excluded.evidence, paid = excluded.paid,
      sales = excluded.sales, earnings = excluded.earnings, updated_at = now();
    m := m + 1;
  end loop;
  return jsonb_build_object('orders', n, 'deals', d, 'lunch', m);
end $$;


alter table public.buyer_matches add column if not exists possible boolean not null default false;
alter table public.buyer_matches drop constraint if exists buyer_matches_status_check;
alter table public.buyer_matches add constraint buyer_matches_status_check check (status in ('new','sent','dismissed','invalidated'));

create or replace function public.buyer_fit(q buyer_requests, p products)
returns jsonb language plpgsql stable set search_path = public as $$
declare v jsonb := coalesce(p.page->'vehicle', '{}'); nm text := lower(coalesce(p.name, '')); txt text;
  reasons text[] := '{}'; score int := 50; yr int; possible boolean := false; over numeric := null; ws text[]; hit int := 0; inname int := 0; w text;
  money text := 'K' || to_char(p.price, 'FM999,999,999');
begin
  -- live, sellable, from an approved seller, in stock where stock is counted
  if p.status <> 'published' or coalesce(p.lunch_only, false) then return null; end if;
  if p.vendor_id is not null and not exists (select 1 from vendors where id = p.vendor_id and status = 'approved') then return null; end if;
  if coalesce(p.tracks_stock, false) and p.fulfilment = 'in_stock' and coalesce(p.stock_available, 0) <= 0 then return null; end if;
  if p.price is null or p.price <= 0 then return null; end if;

  if q.kind = 'car' then
    if p.offering_type is distinct from 'vehicle' then return null; end if;
    if coalesce(q.make, '') <> '' then
      if not (lower(coalesce(v->>'make', '')) = lower(q.make) or nm like '%' || lower(q.make) || '%') then return null; end if;
    end if;
    if coalesce(q.model, '') <> '' then
      if not (lower(coalesce(v->>'model', '')) like '%' || lower(q.model) || '%' or nm like '%' || lower(q.model) || '%') then return null; end if;
    end if;
    if coalesce(q.make, '') <> '' or coalesce(q.model, '') <> '' then reasons := reasons || trim(coalesce(nullif(v->>'make', ''), initcap(q.make), '') || ' ' || coalesce(nullif(v->>'model', ''), initcap(coalesce(q.model, '')))); end if;
    -- a body type is required when it is all they named
    if coalesce(q.body, '') <> '' then
      if lower(coalesce(v->>'body', '')) like lower(split_part(q.body, ' ', 1)) || '%' then score := score + 10; reasons := reasons || (v->>'body');
      elsif coalesce(q.make, '') = '' and coalesce(q.model, '') = '' then return null;
      else possible := true; reasons := reasons || 'Requested body type needs checking'; end if;
    end if;
    yr := coalesce(substring(coalesce(v->>'year', '') from '^(19[0-9]{2}|20[0-9]{2})$')::int, nullif(substring(nm from '(19[89][0-9]|20[0-4][0-9])'), '')::int);
    if q.year_min is not null then
      if yr is null then possible := true; reasons := reasons || 'Year not stated, ask the seller';
      elsif yr < q.year_min then return null;
      else score := score + 10; reasons := reasons || (yr || ' (you said ' || q.year_min || ' or newer)'); end if;
    elsif yr is not null then reasons := reasons || yr::text; end if;
    if coalesce(q.fuel, '') <> '' and lower(coalesce(v->>'fuel', '')) = lower(q.fuel) then score := score + 5; reasons := reasons || (v->>'fuel'); end if;
    if coalesce(q.transmission, '') <> '' and lower(coalesce(v->>'transmission', '')) = lower(q.transmission) then score := score + 5; reasons := reasons || (v->>'transmission'); end if;
    if coalesce(q.location, '') <> '' and lower(coalesce(v->>'location', p.page->>'location_text', '')) like '%' || lower(q.location) || '%' then score := score + 5; reasons := reasons || ('In ' || q.location); end if;
  else
    if p.offering_type = 'vehicle' then return null; end if;
    ws := buyer_words(coalesce(q.wants, '') || ' ' || coalesce(q.category, ''));
    if coalesce(array_length(ws, 1), 0) = 0 then return null; end if;
    txt := nm || ' ' || lower(coalesce(p.category, '')) || ' ' || lower(coalesce(p.description, ''));
    foreach w in array ws loop
      if txt ~ ('\m' || w) then hit := hit + 1; end if;
      if (nm || ' ' || lower(coalesce(p.category, ''))) ~ ('\m' || w) then inname := inname + 1; end if;
    end loop;
    -- at least one word in its name or department, and most of what they asked for somewhere on the page
    if inname = 0 or hit * 2 < array_length(ws, 1) then return null; end if;
    score := score + least(30, hit * 10);
    reasons := reasons || ('Matches "' || left(coalesce(q.wants, q.category), 40) || '"');
  end if;

  if q.kind = 'car' and ((nullif(q.fuel, '') is not null and lower(q.fuel) is distinct from lower(v->>'fuel'))
    or (nullif(q.transmission, '') is not null and lower(q.transmission) is distinct from lower(v->>'transmission'))) then
    possible := true; reasons := reasons || 'Fuel or transmission preference needs checking';
  end if;
  if q.budget_max is not null and q.budget_max > 0 then
    if p.price > q.budget_max * 1.15 then return null; end if;
    if p.price > q.budget_max then possible := true; over := p.price - q.budget_max; score := score - 15; reasons := reasons || (money || ', K' || to_char(over, 'FM999,999,999') || ' over your budget');
    else score := score + 10 + round(10 * (1 - p.price / q.budget_max))::int; reasons := reasons || (money || ', within your K' || to_char(q.budget_max, 'FM999,999,999')); end if;
  else reasons := reasons || money; end if;
  return jsonb_build_object('score', greatest(1, score), 'reasons', to_jsonb(reasons), 'over', over, 'possible', possible);
end $$;

create or replace function public.buyer_add_match(q buyer_requests, p products, f jsonb, p_tell boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare mid uuid;
begin
  insert into buyer_matches (request_id, product_id, score, reasons, over_budget, price, shown_at_request, status, possible)
  values (q.id, p.id, (f->>'score')::int, array(select jsonb_array_elements_text(f->'reasons')), nullif(f->>'over', '')::numeric, p.price, not p_tell, case when p_tell then 'new' else 'sent' end, coalesce((f->>'possible')::boolean, false))
  on conflict (request_id, product_id) do nothing returning id into mid;
  if mid is null then return false; end if;
  if p_tell then
    if q.lead_id is not null then
      insert into lead_activities (lead_id, kind, note) values (q.lead_id, 'system', left('Match for their request: ' || p.name || ' (K' || to_char(p.price, 'FM999,999,999') || '). Tell them.', 1000));
      update leads set next_follow_up = lusaka_date(now()), updated_at = now() where id = q.lead_id and stage in ('new', 'contacted', 'engaged');
    end if;
    if q.notify and coalesce(q.email, '') <> '' and not coalesce((f->>'possible')::boolean, false) then
      perform queue_email(q.email, 'buyer_match',
        case when q.kind = 'car' then 'A car that matches your request is on ZaMarket' else 'Something you asked for is on ZaMarket' end,
        'Hi ' || coalesce(nullif(split_part(trim(coalesce(q.name, '')), ' ', 1), ''), 'there') || ',' || E'\n\n'
        || 'You asked us to tell you when ' || case when q.kind = 'car' then 'a car like this' else 'this' end || ' came in. This one was just listed:' || E'\n\n'
        || p.name || E'\n' || array_to_string(array(select jsonb_array_elements_text(f->'reasons')), E'\n') || E'\n\n'
        || 'Reply on WhatsApp or tap the button to see it.' || E'\n\n'
        || 'Don''t want these any more? Open zamarket.shop/find/stop/' || q.code || ' and we will stop.',
        '/p/' || p.slug);
      update buyer_matches set emailed_at = now() where id = mid;
    end if;
  end if;
  return true;
end $$;

create or replace function public.refresh_saved_buyer_matches() returns trigger
language plpgsql security definer set search_path = public as $$
declare entry record; fit jsonb;
begin
  for entry in select q.*, m.id as match_id, m.status as match_status from buyer_matches m
    join buyer_requests q on q.id = m.request_id
    where m.product_id = new.id and m.status <> 'dismissed' and q.status = 'open'
  loop
    select buyer_fit(q, new) into fit from buyer_requests q where q.id = entry.id;
    if fit is null then
      update buyer_matches set status = 'invalidated' where id = entry.match_id;
    else
      update buyer_matches set score = (fit->>'score')::int, price = new.price,
        reasons = array(select jsonb_array_elements_text(fit->'reasons')),
        over_budget = (fit->>'over')::numeric, possible = (fit->>'possible')::boolean,
        status = case when entry.match_status = 'invalidated' then
          case when emailed_at is null then 'new' else 'sent' end else entry.match_status end
        where id = entry.match_id;
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.refresh_saved_buyer_matches() from public, anon, authenticated;
drop trigger if exists trg_refresh_saved_buyer_matches on public.products;
create trigger trg_refresh_saved_buyer_matches after update of status, price, page, name, stock_available, tracks_stock, fulfilment, vendor_id, category, description, offering_type, lunch_only on public.products
for each row execute function public.refresh_saved_buyer_matches();

create or replace function public.save_account_draft(p_id uuid, p_draft text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if length(trim(coalesce(p_draft, ''))) < 20 then raise exception 'The message is too short'; end if;
  update business_accounts set draft = left(trim(p_draft), 2000), stage = case when stage in ('discovered', 'researched', 'outreach_approved', 'sent', 'follow_up') and draft is distinct from left(trim(p_draft), 2000) then 'message_ready' else stage end, updated_at = now() where id = p_id;
  insert into account_activities (account_id, kind, detail) values (p_id, 'draft', 'Message edited');
end $$;

create or replace function public.email_account(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; assigned uuid;
begin
  perform discovery_staff();
  select * into a from business_accounts where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if a.opted_out then raise exception 'They asked not to be contacted'; end if;
  if a.email is null then raise exception 'No public email for this business'; end if;
  if a.stage not in ('outreach_approved', 'sent', 'follow_up') then raise exception 'Approve the message first'; end if;
  if exists (select 1 from account_activities where account_id = a.id and kind = 'emailed' and created_at > now() - interval '2 days') then raise exception 'Already emailed in the last 2 days'; end if;
  perform queue_email(a.email, 'abm_outreach', case (select offer from abm_profiles where id = a.profile_id) when 'lunch' then 'Lunch for your office' else 'ZaMarket' end, a.draft, '/');
  insert into account_activities (account_id, kind, detail) values (a.id, 'emailed', 'Queued to ' || a.email);
  perform set_account_stage(a.id, case when a.stage = 'outreach_approved' then 'sent' else 'follow_up' end, 'by email');
end $$;

create or replace function public.submit_buyer_request(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_kind text := case payload->>'kind' when 'car' then 'car' else 'product' end;
  v_name text := left(trim(coalesce(payload->>'name', '')), 80);
  v_phone text := norm_phone(payload->>'phone');
  v_email text := nullif(lower(trim(coalesce(payload->>'email', ''))), '');
  v_make text := nullif(left(trim(coalesce(payload->>'make', '')), 40), '');
  v_model text := nullif(left(trim(coalesce(payload->>'model', '')), 60), '');
  v_wants text := nullif(left(trim(coalesce(payload->>'wants', '')), 400), '');
  v_budget numeric := nullif(regexp_replace(coalesce(payload->>'budget', ''), '[^0-9.]', '', 'g'), '')::numeric;
  v_year int := nullif(regexp_replace(coalesce(payload->>'year_min', ''), '[^0-9]', '', 'g'), '')::int;
  v_time text := case when payload->>'timeframe' in ('now', 'month', 'quarter', 'looking') then payload->>'timeframe' end;
  v_what text; v_lead uuid; r buyer_requests; out jsonb;
begin
  if v_name = '' then raise exception 'Please enter your name'; end if;
  if length(v_phone) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email doesn''t look right. Leave it empty if you prefer WhatsApp.'; end if;
  if v_kind = 'car' and v_make is null and v_model is null and coalesce(payload->>'body', '') = '' then raise exception 'Tell us the make, the model or the type of car'; end if;
  if v_kind = 'product' and coalesce(length(v_wants), 0) < 3 then raise exception 'Tell us what you are looking for'; end if;
  if v_year is not null and (v_year < 1980 or v_year > extract(year from now())::int + 1) then v_year := null; end if;
  if (select count(*) from buyer_requests where phone = v_phone and created_at > now() - interval '1 hour') >= 4 then
    raise exception 'We already have your requests. We will get back to you soon.';
  end if;
  v_what := case when v_kind = 'car'
    then 'Find my car: ' || concat_ws(' ', v_make, v_model, nullif(payload->>'body', ''), case when v_year is not null then v_year || '+' end, case when v_budget is not null then 'up to K' || to_char(v_budget, 'FM999,999,999') end)
    else 'Find my product: ' || v_wants || case when v_budget is not null then ' (up to K' || to_char(v_budget, 'FM999,999,999') || ')' else '' end end;
  v_lead := upsert_lead(v_name, v_phone, 'organic', left(v_what, 240), null, null, null, null, v_email, case when v_kind = 'car' then 'find_car' else 'find_product' end);
  perform lead_ref(v_lead, payload->>'ref');
  insert into lead_activities (lead_id, kind, note) values (v_lead, 'note', left(v_what || coalesce('. When: ' || v_time, '') || coalesce('. ' || nullif(payload->>'note', ''), ''), 1000));
  insert into buyer_requests (kind, lead_id, name, phone, email, wants, make, model, body, year_min, budget_max, fuel, transmission, category, location, timeframe, notify, ref, landing)
  values (v_kind, v_lead, v_name, v_phone, v_email, v_wants, v_make, v_model, nullif(left(payload->>'body', 40), ''), v_year, v_budget,
          nullif(left(payload->>'fuel', 20), ''), nullif(left(payload->>'transmission', 20), ''), nullif(left(payload->>'category', 60), ''),
          nullif(left(payload->>'location', 40), ''), v_time, coalesce((payload->>'notify')::boolean, true),
          nullif(lower(left(payload->>'ref', 40)), ''), nullif(left(payload->>'landing', 200), ''))
  returning * into r;
  perform buyer_match_request(r.id, false);
  select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'slug', p.slug, 'price', p.price, 'image', p.images[1], 'reasons', to_jsonb(m.reasons), 'over', m.over_budget, 'possible', m.possible) order by m.score desc), '[]')
    into out from (select * from buyer_matches where request_id = r.id order by possible, score desc limit 6) m join products p on p.id = m.product_id;
  return jsonb_build_object('code', r.code, 'reference', 'W' || upper(right(r.code, 5)), 'matches', out);
end $$;

create or replace function public.discovery_claim(p_campaign uuid, p_source text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; c discovery_campaigns; src discovery_sources; run uuid; spent numeric; cspent numeric; qq discovery_queries; reserve numeric := 0;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));   -- one claim at a time, so two runs can't both squeeze under the cap
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  select * into src from discovery_sources where key = p_source;
  if not found or src.state <> 'ready' then return jsonb_build_object('ok', false, 'why', 'That source is not available'); end if;
  if not src.enabled then return jsonb_build_object('ok', false, 'why', src.name || ' is switched off in Sources'); end if;
  if p_source = 'web_search' then reserve := s.reserve_usd; else reserve := s.reserve_read_usd; end if;   -- both follow what runs really cost
  if p_campaign is not null then
    select * into c from discovery_campaigns where id = p_campaign for update;
    if not found then return jsonb_build_object('ok', false, 'why', 'Campaign not found'); end if;
    if p_trigger = 'schedule' and c.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Campaign paused'); end if;
    if c.running_until > now() then return jsonb_build_object('ok', false, 'why', 'This campaign is already running. Try again in a few minutes.'); end if;
    if p_source = 'web_search' and not (p_source = any (c.sources)) then return jsonb_build_object('ok', false, 'why', 'Web search is not chosen for this campaign'); end if;
  end if;
  -- spent includes what running searches have reserved
  spent := discovery_spent(null);
  if spent + reserve > s.monthly_budget_usd then
    insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
    values (p_campaign, p_source, p_trigger, 'skipped', 'Monthly research budget reached', auth.uid(), now());
    if p_campaign is not null and p_trigger = 'schedule' then
      update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign;
    end if;
    return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached. Raise it in Settings or wait for next month.');
  end if;
  if p_campaign is not null then
    cspent := discovery_spent(p_campaign);
    if cspent + reserve > c.max_cost_month_usd then
      insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
      values (p_campaign, p_source, p_trigger, 'skipped', 'Campaign monthly research limit reached', auth.uid(), now());
      if p_trigger = 'schedule' then update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign; end if;
      return jsonb_build_object('ok', false, 'why', 'This campaign''s monthly limit is reached.');
    end if;
    if p_source = 'web_search' then
      qq := discovery_pick_query(c.id);
      if qq.id is null then return jsonb_build_object('ok', false, 'why', 'Every search phrase for this campaign has been retired. Add new phrases or bring some back.'); end if;
    end if;
    update discovery_campaigns set running_until = now() + interval '4 minutes', query_cursor = query_cursor + 1, updated_at = now() where id = c.id;
  end if;
  insert into discovery_runs (campaign_id, source, trigger, query, query_id, cost_usd, started_by)
  values (p_campaign, p_source, p_trigger, qq.query, qq.id, reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'query', qq.query, 'max_age_days', s.max_age_days,
    'campaign', case when p_campaign is null then null else (to_jsonb(c) - 'max_cost_month_usd') - 'created_by' end);
end $$;

create or replace function public.abm_claim(p_profile uuid, p_step text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; p abm_profiles; run uuid; reserve numeric; kind text; todo jsonb;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  if p_step not in ('osm', 'abm_web', 'company_site', 'abm_people') then return jsonb_build_object('ok', false, 'why', 'Unknown step'); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  if not exists (select 1 from discovery_sources where key = p_step and enabled and state = 'ready') then return jsonb_build_object('ok', false, 'why', 'That source is switched off'); end if;
  if exists (select 1 from discovery_sources where key = p_step and paused_until > now()) then
    return jsonb_build_object('ok', false, 'why', (select name || ' is paused until ' || to_char(paused_until at time zone 'Africa/Lusaka', 'HH24:MI DD Mon') || ': ' || coalesce(pause_reason, 'the provider was unavailable') || '. Import a list meanwhile, or try later.' from discovery_sources where key = p_step));
  end if;
  select * into p from abm_profiles where id = p_profile for update;
  if not found then return jsonb_build_object('ok', false, 'why', 'Profile not found'); end if;
  if p_trigger = 'schedule' and p.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Profile paused'); end if;
  if p.running_until > now() then return jsonb_build_object('ok', false, 'why', 'Already running. Try again in a few minutes.'); end if;
  if p_step = 'osm' or p_step = 'abm_web' then
    if coalesce(array_length(p.kinds, 1), 0) = 0 then return jsonb_build_object('ok', false, 'why', 'Add kinds of business to the profile'); end if;
  end if;
  if p_step = 'company_site' then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'website', website, 'area', area)), '[]') into todo from (
      select id, name, website, area from business_accounts
       where profile_id = p.id and website is not null and stage = 'discovered' and research_tries < 2 and not opted_out
       order by score desc, created_at limit 3) z;
    if jsonb_array_length(todo) = 0 then return jsonb_build_object('ok', false, 'why', 'Nothing waiting to be researched (no new businesses with a website)'); end if;
  elsif p_step = 'abm_people' then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'website', website, 'area', area)), '[]') into todo from (
      select b.id, b.name, b.website, b.area from business_accounts b
       where b.profile_id = p.id and b.tier <= 2 and b.website is not null and b.people_tries < 1 and not b.opted_out
         and b.stage in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved')
         and not exists (select 1 from account_contacts c where c.account_id = b.id and c.status in ('found', 'confirmed'))
       order by b.tier, b.score desc limit 2) z;
    if jsonb_array_length(todo) = 0 then return jsonb_build_object('ok', false, 'why', 'No Tier 1 or 2 business is waiting for a named contact'); end if;
  end if;
  reserve := case p_step when 'company_site' then s.reserve_read_usd * jsonb_array_length(todo) when 'abm_web' then s.reserve_usd when 'abm_people' then s.reserve_usd * jsonb_array_length(todo) else 0 end;
  -- one monthly limit for every engine
  if discovery_spent(null) + reserve > s.monthly_budget_usd then return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached.'); end if;
  if reserve > 0 and (select coalesce(sum(cost_usd), 0) from discovery_runs where icp_id = p.id and started_at >= date_trunc('month', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka') + reserve > p.max_cost_month_usd then
    return jsonb_build_object('ok', false, 'why', 'This profile''s monthly limit is reached.');
  end if;
  if p_step = 'osm' then
    kind := p.kinds[1 + (p.cursor % array_length(p.kinds, 1))];
    update abm_profiles set cursor = cursor + 1 where id = p.id;
  elsif p_step = 'abm_web' then
    kind := p.kinds[1 + (p.web_cursor % array_length(p.kinds, 1))];
    update abm_profiles set web_cursor = web_cursor + 1 where id = p.id;
  elsif p_step = 'company_site' then
    update business_accounts set research_tries = research_tries + 1 where id in (select (x->>'id')::uuid from jsonb_array_elements(todo) x);
  else
    update business_accounts set people_tries = people_tries + 1 where id in (select (x->>'id')::uuid from jsonb_array_elements(todo) x);
  end if;
  update abm_profiles set running_until = now() + interval '4 minutes' where id = p.id;
  insert into discovery_runs (icp_id, source, trigger, query, cost_usd, started_by) values (p.id, p_step, case when p_trigger = 'schedule' then 'schedule' else 'manual' end, coalesce(kind, case p_step when 'abm_people' then 'decision-makers' else 'research' end), reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'step', p_step, 'kind', kind, 'todo', todo, 'profile', (to_jsonb(p) - 'max_cost_month_usd' - 'last_error'));
end $$;

-- An SEO/Meta job lease may also be delivered twice by the background host.
alter table public.automation_jobs add column if not exists worker_started_at timestamptz;
create or replace function public.start_automation_worker(p_key text, p_sent_at timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update automation_jobs set worker_started_at = now() where key = p_key
    and running_until > now() and last_attempt_at <= p_sent_at + interval '1 millisecond'
    and (worker_started_at is null or worker_started_at < last_attempt_at);
  return found;
end $$;
revoke all on function public.start_automation_worker(text, timestamptz) from public, anon, authenticated;
grant execute on function public.start_automation_worker(text, timestamptz) to service_role;

create or replace function public.set_account_stage_core(p_id uuid, p_stage text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; s discovery_settings; v_lead uuid; delays int[];
begin
  perform discovery_staff();
  select * into a from business_accounts where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if p_stage not in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved', 'sent', 'follow_up', 'replied', 'meeting', 'proposal', 'won', 'lost', 'disqualified', 'opted_out') then raise exception 'Unknown stage'; end if;
  if p_stage in ('sent', 'follow_up') and a.opted_out then raise exception 'They asked not to be contacted'; end if;
  if p_stage = 'sent' and a.stage not in ('outreach_approved', 'sent', 'follow_up') then raise exception 'Approve the message first'; end if;
  select * into s from discovery_settings where id = 1; delays := coalesce(s.abm_followups, '{3,7}');
  if p_stage = 'opted_out' then
    update business_accounts set opted_out = true, stage = 'lost', follow_up_on = null, updated_at = now() where id = a.id;
  elsif p_stage = 'sent' then
    update business_accounts set stage = 'sent', sent_at = coalesce(sent_at, now()), follow_up_on = case when a.follow_ups < coalesce(array_length(delays, 1), 2) then lusaka_date(now()) + delays[a.follow_ups + 1] end, updated_at = now() where id = a.id;
  elsif p_stage = 'follow_up' then
    if a.stage not in ('sent', 'follow_up') or a.follow_up_on is null then
      raise exception 'Send an approved message before recording a follow-up';
    end if;
    update business_accounts set stage = 'follow_up', follow_ups = a.follow_ups + 1,
      follow_up_on = case when a.follow_ups + 1 < coalesce(array_length(delays, 1), 2) then lusaka_date(now()) + delays[a.follow_ups + 2] else null end, updated_at = now() where id = a.id;
  else
    update business_accounts set stage = p_stage, follow_up_on = case when p_stage in ('replied', 'meeting', 'proposal', 'won', 'lost', 'disqualified') then null else follow_up_on end,
      value_note = case when p_stage in ('won', 'lost') then coalesce(nullif(left(trim(coalesce(p_note, '')), 300), ''), value_note) else value_note end, updated_at = now() where id = a.id;
    -- a reply makes them an office lead in Customer Finder (one place to work them)
    if p_stage in ('replied', 'meeting', 'proposal', 'won') and a.lead_id is null then
      insert into leads (name, company, phone, area, list, channel, stage, interest, notes, next_follow_up)
      values (a.name, a.name, a.phone, a.area, 'office', 'cold', 'engaged', case (select offer from abm_profiles where id = a.profile_id) when 'lunch' then 'Weekly lunch' else 'Business account' end,
              left('From ABM. ' || coalesce((a.brief->>'what_they_do'), ''), 400), lusaka_date(now()) + 1)
      returning id into v_lead;
      update business_accounts set lead_id = v_lead where id = a.id;
    end if;
  end if;
  insert into account_activities (account_id, kind, detail) values (a.id, 'stage', p_stage || coalesce(': ' || nullif(trim(p_note), ''), ''));
end $$;

create or replace function public.mk_partners(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
begin
  if not (is_founder() or is_staff() or is_marketer()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'days', p_days,
    'affiliates', (select coalesce(jsonb_agg(x order by (x->>'sales')::numeric desc nulls last, x->>'joined' desc), '[]') from (
        select jsonb_build_object('id', r.id, 'name', r.full_name, 'phone', r.phone, 'email', r.email, 'location', r.location, 'experience', left(r.experience, 300),
          'code', r.code, 'status', r.status, 'joined', r.created_at, 'source', r.application_source, 'target', r.monthly_target,
          'orders', (select count(*) from orders o where o.reseller_id = r.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review')),
          'sales', (select coalesce(sum(o.subtotal), 0) from orders o where o.reseller_id = r.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review')),
          'orders_all', (select count(*) from orders o where o.reseller_id = r.id and o.status::text not in ('cancelled', 'fraud_review')),
          'last_sale', (select max(o.created_at) from orders o where o.reseller_id = r.id and o.status::text not in ('cancelled', 'fraud_review')),
          'clicks', (select count(*) from traffic_events e where e.ref_code = lower(r.code) and e.kind = 'visit' and e.created_at >= since)) x
        from resellers r) z),
    'sellers', (select coalesce(jsonb_agg(x order by x->>'joined' desc), '[]') from (
        select jsonb_build_object('id', v.id, 'name', v.business_name, 'owner', v.owner_name, 'phone', v.phone, 'email', v.email, 'location', v.location,
          'category', v.category, 'description', left(v.description, 300), 'links', v.links, 'status', v.status, 'joined', v.created_at, 'slug', v.slug,
          'trust', v.trust_level, 'live_products', (select count(*) from products p where p.vendor_id = v.id and p.status = 'published'),
          'first_paid_order', (select min(o.created_at) from orders o join order_items i on o.id = i.order_id where i.vendor_id = v.id and o.payment_status = 'paid' and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review')),
          'products_waiting', (select count(*) from products p where p.vendor_id = v.id and p.status = 'submitted'),
          'orders', (select count(distinct oi.order_id) from order_items oi join orders o on o.id = oi.order_id join products p on p.id = oi.product_id
                      where p.vendor_id = v.id and o.created_at >= since and o.payment_status = 'paid' and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review'))) x
        from vendors v) z));
end $$;

commit;
