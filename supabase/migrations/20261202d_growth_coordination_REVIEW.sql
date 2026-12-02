-- 58. Campaign plans, channel work and approval. Apply after SQL 57.
begin;

alter table public.vendors add column if not exists application_source text not null default 'direct';
alter table public.vendors add column if not exists application_campaign text not null default 'organic';

create table if not exists public.growth_plans (
  campaign_id uuid primary key references public.campaigns(id) on delete restrict,
  objective text not null check (objective in ('buyer','service','seller','affiliate','partner','reactivate','referral','category')),
  offer text not null check (length(offer) between 3 and 200),
  audience text not null check (length(audience) between 3 and 200),
  region text not null check (length(region) between 2 and 100),
  qualification text not null check (length(qualification) between 3 and 600),
  target int not null check (target between 1 and 100000),
  owner_id uuid not null references public.profiles(id),
  due_on date not null,
  state text not null default 'draft' check (state in ('draft','active','paused','completed','archived')),
  approved_budget_zmw numeric(14,2) not null default 0 check (approved_budget_zmw >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.growth_tasks (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.growth_plans(campaign_id) on delete restrict,
  channel text not null check (channel in ('abm','inbound','seo','social','ads','referrals','partners','seller','followup')),
  title text not null,
  rationale text not null,
  route text not null,
  external_action boolean not null default false,
  state text not null default 'ready' check (state in ('ready','awaiting_approval','approved','done','skipped')),
  approved_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  unique(campaign_id, channel)
);
create index if not exists growth_tasks_campaign on public.growth_tasks(campaign_id, state);

create table if not exists public.growth_events (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references public.growth_plans(campaign_id),
  task_id uuid references public.growth_tasks(id),
  actor_id uuid references public.profiles(id),
  action text not null,
  evidence text,
  created_at timestamptz not null default now()
);
create index if not exists growth_events_recent on public.growth_events(campaign_id, id desc);

alter table public.growth_plans enable row level security;
alter table public.growth_tasks enable row level security;
alter table public.growth_events enable row level security;
revoke all on public.growth_plans, public.growth_tasks, public.growth_events from public, anon, authenticated;

create or replace function public.save_growth_plan(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  plan growth_plans;
  campaign uuid := (payload->>'campaign_id')::uuid;
  objective_key text := payload->>'objective';
  operator_id uuid;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(campaign::text, 58));
  if not exists (select 1 from campaigns where id = campaign and status in ('draft','active','paused')) then
    raise exception 'Choose an existing draft, active or paused campaign';
  end if;
  select * into plan from growth_plans where campaign_id = campaign for update;
  if found and (plan.state <> 'draft' or (plan.owner_id <> auth.uid() and not can_approve())) then
    raise exception 'Only the owner or Operations can edit a draft';
  end if;
  operator_id := coalesce(plan.owner_id, auth.uid());
  if nullif(payload->>'owner_id','') is not null then
    if not can_approve() then raise exception 'Only founder or Operations can assign a plan'; end if;
    operator_id := (payload->>'owner_id')::uuid;
  end if;
  if not exists (select 1 from profiles where id = operator_id and role::text in ('founder','ops','marketing')) then
    raise exception 'Choose a member of the growth team';
  end if;
  insert into growth_plans(campaign_id, objective, offer, audience, region, qualification, target, owner_id, due_on)
  values(campaign, objective_key, trim(payload->>'offer'), trim(payload->>'audience'), trim(payload->>'region'),
    trim(payload->>'qualification'), (payload->>'target')::int, operator_id, (payload->>'due_on')::date)
  on conflict(campaign_id) do update set objective = excluded.objective, offer = excluded.offer, audience = excluded.audience,
    region = excluded.region, qualification = excluded.qualification, target = excluded.target, owner_id = excluded.owner_id,
    due_on = excluded.due_on, updated_at = now();

  -- Drafts can be regenerated. Once activated, work and approval history are retained.
  delete from growth_tasks where campaign_id = campaign;
  insert into growth_tasks(campaign_id, channel, title, rationale, route, external_action, state)
  select campaign, item.channel, item.title, item.rationale, '/admin/marketing/' || item.route, item.external_action,
    case when item.external_action then 'awaiting_approval' else 'ready' end
  from (values
    ('abm','Research suitable organizations','Record fit, public contact evidence and buying intent separately.','abm',false,array['service','seller','partner']),
    ('inbound','Work inbound requests','Start with people who have already expressed interest. Confirm fit and availability.','inquiries',false,array['buyer','service','category']),
    ('seo','Review search demand and landing pages','Use measured search performance and real inventory when choosing a page.','seo-engine',false,array['buyer','service','category']),
    ('social','Prepare a tracked social post','Use a link for this offer so inquiries and checkout can be traced. Publish through the platform after approval.','launch',true,array['buyer','service','seller','affiliate','category']),
    ('ads','Review a paid acquisition test','Confirm the audience, landing page, conversion goal and platform spending limit before running any ads.','inquiries',true,array['buyer','service','category']),
    ('referrals','Prepare referral outreach','Choose eligible customers and confirm the reward terms already approved for the offer.','launch',true,array['referral','reactivate']),
    ('partners','Review affiliate and partner opportunities','Record the partner, offer, responsibilities and how introductions will be credited.','partners',false,array['affiliate','partner']),
    ('seller','Check seller activation','Follow each approved seller through a live listing and the first paid order.','partners',false,array['seller']),
    ('followup','Qualify leads and verify outcomes','Assign an owner, set the next action, and reconcile commercial outcomes against their original records.','leads',false,array['buyer','service','seller','affiliate','partner','reactivate','referral','category'])
  ) item(channel,title,rationale,route,external_action,objectives)
  where objective_key = any(item.objectives);
  insert into growth_events(campaign_id, actor_id, action) values(campaign, auth.uid(), 'plan_saved');
  return campaign;
end $$;

create or replace function public.set_growth_plan(p_campaign uuid, p_state text, p_budget numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare plan growth_plans;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = p_campaign for update;
  if not found or (plan.owner_id <> auth.uid() and not can_approve()) then raise exception 'Plan access denied'; end if;
  if p_state = 'active' and not exists (select 1 from campaigns where id = p_campaign and status = 'active') then
    raise exception 'Activate the tracking campaign first';
  end if;
  if p_budget is not null and (not can_approve() or p_budget < 0 or p_budget = 'NaN'::numeric or p_state <> 'active') then
    raise exception 'Founder or Operations sets the plan budget at authorization';
  end if;
  if not (
    (p_state = 'active' and plan.state in ('draft','paused') and can_approve()) or
    (p_state = 'paused' and plan.state = 'active') or
    (p_state = 'completed' and plan.state in ('active','paused') and can_approve()) or
    (p_state = 'archived' and plan.state = 'completed' and can_approve())
  ) then raise exception 'That plan transition is unavailable'; end if;
  update growth_plans set state = p_state, approved_budget_zmw = coalesce(p_budget, approved_budget_zmw),
    updated_at = now() where campaign_id = p_campaign;
  insert into growth_events(campaign_id, actor_id, action) values(p_campaign, auth.uid(), 'plan_' || p_state);
end $$;

-- Internal spending records for provider work performed outside ZaMarket.
create table if not exists public.growth_spend (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.growth_plans(campaign_id),
  category text not null check (category in ('research','ads','referrals','contractors','other')),
  item text not null check (length(item) between 3 and 180),
  reserved_zmw numeric(14,2) not null check (reserved_zmw > 0 and reserved_zmw <> 'NaN'::numeric),
  actual_zmw numeric(14,2) check (actual_zmw >= 0 and actual_zmw <> 'NaN'::numeric),
  state text not null default 'reserved' check (state in ('reserved','reconciled','cancelled')),
  recorded_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists growth_spend_campaign on public.growth_spend(campaign_id);
alter table public.growth_spend enable row level security;
revoke all on public.growth_spend from public, anon, authenticated;

create or replace function public.set_growth_task(p_task uuid, p_state text, p_evidence text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  task growth_tasks;
  plan growth_plans;
  proof text := nullif(trim(left(p_evidence, 600)), '');
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = (select campaign_id from growth_tasks where id = p_task) for update;
  if not found or (plan.owner_id <> auth.uid() and not can_approve()) then raise exception 'Plan access denied'; end if;
  if plan.state <> 'active' or not exists (select 1 from campaigns where id = plan.campaign_id and status = 'active') then
    raise exception 'Activate the plan and tracking campaign before working these tasks';
  end if;
  select * into task from growth_tasks where id = p_task for update;
  if not found then raise exception 'Task not found'; end if;
  if not (
    (p_state = 'approved' and task.state = 'awaiting_approval' and can_approve() and proof is not null
      and (task.channel <> 'ads' or exists (select 1 from growth_spend s where s.campaign_id = plan.campaign_id and s.category = 'ads' and s.state = 'reserved'))) or
    (p_state = 'done' and task.state in ('ready','approved') and proof is not null) or
    (p_state = 'skipped' and task.state in ('ready','awaiting_approval','approved') and proof is not null)
  ) then raise exception 'That action needs approval, a permitted state and an evidence note'; end if;
  update growth_tasks set state = p_state, approved_by = case when p_state = 'approved' then auth.uid() else approved_by end,
    updated_at = now() where id = p_task;
  insert into growth_events(campaign_id, task_id, actor_id, action, evidence)
  values(task.campaign_id, p_task, auth.uid(), 'task_' || p_state, proof);
end $$;

create or replace function public.growth_workspace(p_campaign uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare plan growth_plans;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  if p_campaign is null then
    return jsonb_build_object(
      'campaigns', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'state', p.state)
        order by c.created_at desc), '[]') from campaigns c left join growth_plans p on p.campaign_id = c.id
        where (p.campaign_id is null and c.status in ('draft','active','paused')) or
          (p.campaign_id is not null and (can_approve() or p.owner_id = auth.uid()))),
      'team', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.full_name) order by t.full_name), '[]')
        from profiles t where can_approve() and t.role::text in ('founder','ops','marketing')));
  end if;
  select * into plan from growth_plans where campaign_id = p_campaign;
  if not found then return null; end if;
  if plan.owner_id <> auth.uid() and not can_approve() then raise exception 'Plan access denied'; end if;
  return jsonb_build_object(
    'plan', case when can_see_budget() then to_jsonb(plan) else to_jsonb(plan) - 'approved_budget_zmw' end,
    'tasks', (select coalesce(jsonb_agg(to_jsonb(t) order by t.channel), '[]') from growth_tasks t where t.campaign_id = p_campaign),
    'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.id desc), '[]')
      from (select id, action, evidence, created_at, task_id from growth_events where campaign_id = p_campaign and (can_see_budget() or action not like 'spend_%') order by id desc limit 30) e),
    'crm', (select coalesce(jsonb_object_agg(stage, amount), '{}')
      from (select stage, count(*) as amount from leads l where l.campaign_id = p_campaign
        and (can_approve() or l.owner_id = auth.uid() or l.owner_id is null) group by stage) s),
    'crm_queue', (select coalesce(jsonb_agg(to_jsonb(a) order by a.due nulls last, a.id), '[]') from (
      select l.id, l.name, l.stage, l.next_follow_up as due, p.full_name as owner
      from leads l left join profiles p on p.id = l.owner_id where l.campaign_id = p_campaign
        and l.stage::text in ('new','contacted','engaged')
        and (can_approve() or l.owner_id = auth.uid() or l.owner_id is null)
      order by l.next_follow_up nulls last, l.created_at limit 30) a),
    'attributed_orders', (select count(*) from orders o where o.campaign_id = p_campaign and o.payment_status = 'paid'
      and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review')),
    'sellers_activated', (select count(*) from vendors s join campaigns c on c.id = p_campaign
      where s.application_campaign = c.code and s.status = 'approved' and exists (
        select 1 from order_items i join orders o on o.id = i.order_id where i.vendor_id = s.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review'))),
    'affiliates_selling', (select count(*) from resellers r join campaigns c on c.id = p_campaign
      where r.application_campaign = c.code and r.status = 'approved' and exists (
        select 1 from orders o where o.reseller_id = r.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review'))),
    'paid_offices', (select count(distinct b.account_id) from office_acquisition_bookings b join meal_plans m on m.id = b.plan_id
      where b.campaign_id = p_campaign and m.status in ('first_paid','paid')
      and (not exists (select 1 from orders o where o.meal_plan_id = m.id) or exists (
        select 1 from orders o where o.meal_plan_id = m.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review')))));
end $$;

revoke all on function public.save_growth_plan(jsonb), public.set_growth_plan(uuid,text,numeric),
  public.set_growth_task(uuid,text,text), public.growth_workspace(uuid) from public, anon;
grant execute on function public.save_growth_plan(jsonb), public.set_growth_plan(uuid,text,numeric),
  public.set_growth_task(uuid,text,text), public.growth_workspace(uuid) to authenticated;
create or replace function public.apply_without_account(p_kind text, p_name text, p_phone text, p_area text,
  p_details text default null, p_source text default null, p_campaign text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v uuid; who text; tell text;
begin
  if p_kind not in ('reseller', 'vendor') then return false; end if;
  if length(norm_phone(p_phone)) < 10 or length(trim(coalesce(p_name, ''))) < 2 then return false; end if;
  who := case when p_kind = 'vendor' then 'seller' else 'affiliate' end;
  -- One application per phone every 10 minutes is plenty.
  if exists (select 1 from leads where phone = norm_phone(p_phone) and source = who || '_application' and created_at > now() - interval '10 minutes') then return true; end if;
  v := upsert_lead(left(trim(p_name), 80), p_phone,
    case when lower(coalesce(p_source, '')) ~ '(facebook|instagram|meta|fb|ig|ad)' then 'paid' else 'organic' end,
    left('Wants to become a ZaMarket ' || who || coalesce(' · ' || nullif(trim(p_area), ''), '') || coalesce(' · ' || nullif(trim(p_details), ''), '')
      || coalesce(' · from ' || nullif(trim(p_source), ''), '') || coalesce(' / ' || nullif(trim(p_campaign), ''), ''), 300),
    (select id from campaigns where code = lower(trim(p_campaign)) and status = 'active' and goal = case when p_kind = 'vendor' then 'vendors' else 'resellers' end), null, null, null, null, who || '_application');
  if v is null then return false; end if;
  update leads set area = coalesce(nullif(left(trim(p_area), 80), ''), area), next_follow_up = current_date, updated_at = now() where id = v;
  -- Tell the team at once, by email, if an alert address is set.
  select nullif(trim(both '"' from value::text), '') into tell from settings where key = 'alert_email';
  if tell is not null then
    perform queue_email(tell, 'application',
      'New ' || who || ' application: ' || left(trim(p_name), 60),
      E'Name: ' || left(trim(p_name), 80) || E'\nPhone: ' || norm_phone(p_phone) || E'\nArea: ' || coalesce(nullif(trim(p_area), ''), '-')
        || coalesce(E'\nAbout: ' || nullif(left(trim(p_details), 200), ''), '') || coalesce(E'\nCame from: ' || nullif(trim(p_source), ''), '')
        || E'\n\nCall or WhatsApp them today. They are in Leads.',
      '/admin/leads');
  end if;
  return true;
end $$;

create or replace function public.link_growth_lead(p_lead uuid, p_campaign uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  lead leads;
  plan growth_plans;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = p_campaign for share;
  if not found or (plan.owner_id <> auth.uid() and not can_approve()) then raise exception 'Plan access denied'; end if;
  if plan.state not in ('draft','active') then raise exception 'Link leads to a draft or active plan'; end if;
  select * into lead from leads where id = p_lead for update;
  if not found or (lead.owner_id is not null and lead.owner_id <> auth.uid() and not can_approve()) then
    raise exception 'Lead access denied';
  end if;
  if lead.campaign_id = p_campaign then return; end if;
  if lead.campaign_id is not null and not can_approve() then
    raise exception 'Ask Operations to reassign an already attributed lead';
  end if;
  update leads set campaign_id = p_campaign, owner_id = coalesce(owner_id, plan.owner_id), updated_at = now() where id = p_lead;
  insert into lead_activities(lead_id, user_id, kind, note) values(p_lead, auth.uid(), 'system', 'Linked to acquisition plan');
  insert into growth_events(campaign_id, actor_id, action) values(p_campaign, auth.uid(), 'lead_linked');
end $$;
revoke all on function public.link_growth_lead(uuid,uuid) from public, anon;
grant execute on function public.link_growth_lead(uuid,uuid) to authenticated;

create or replace function public.reserve_growth_spend(p_campaign uuid, p_id uuid, p_category text, p_item text, p_amount numeric) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  plan growth_plans;
  prior growth_spend;
  used numeric;
  amount numeric := round(p_amount, 2);
  description text := nullif(trim(p_item), '');
begin
  if not can_approve() then raise exception 'Founder or Operations authorizes spending' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = p_campaign for update;
  if not found or plan.state <> 'active' or not exists (select 1 from campaigns where id = p_campaign and status = 'active') then
    raise exception 'Activate the plan and tracking campaign before authorizing spend';
  end if;
  if p_id is null or amount is null or amount <= 0 or amount = 'NaN'::numeric then raise exception 'Enter a positive reservation amount'; end if;
  select * into prior from growth_spend where id = p_id;
  if found then
    if prior.campaign_id = p_campaign and prior.category = p_category and prior.item = description and prior.reserved_zmw = amount then return prior.id; end if;
    raise exception 'This reservation reference is already in use';
  end if;
  select coalesce(sum(case when state = 'reconciled' then actual_zmw else reserved_zmw end),0)
    into used from growth_spend where campaign_id = p_campaign and state <> 'cancelled';
  if used + amount > plan.approved_budget_zmw then raise exception 'This amount exceeds the remaining campaign budget'; end if;
  insert into growth_spend(id,campaign_id,category,item,reserved_zmw,recorded_by)
    values(p_id,p_campaign,p_category,description,amount,auth.uid());
  insert into growth_events(campaign_id, actor_id, action) values(p_campaign, auth.uid(), 'spend_reserved');
  return p_id;
end $$;

create or replace function public.finish_growth_spend(p_id uuid, p_actual numeric, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare
  item growth_spend;
  amount numeric := round(p_actual,2);
  proof text := nullif(trim(left(p_note,600)), '');
begin
  if not can_approve() then raise exception 'Founder or Operations reconciles spending' using errcode = '42501'; end if;
  perform 1 from growth_plans where campaign_id = (select campaign_id from growth_spend where id = p_id) for update;
  select * into item from growth_spend where id = p_id for update;
  if not found then raise exception 'Reservation not found'; end if;
  if item.state <> 'reserved' then
    if item.actual_zmw is not distinct from amount then return; end if;
    raise exception 'The reservation has already been closed';
  end if;
  if proof is null or amount < 0 or amount = 'NaN'::numeric then raise exception 'Record the receipt or cancellation evidence'; end if;
  update growth_spend set actual_zmw = amount, state = case when amount is null then 'cancelled' else 'reconciled' end where id = p_id;
  insert into growth_events(campaign_id,actor_id,action,evidence)
    values(item.campaign_id,auth.uid(),case when amount is null then 'spend_cancelled' else 'spend_reconciled' end, proof);
end $$;

create or replace function public.growth_spend_report(p_campaign uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_see_budget() then raise exception 'Budget access is required' using errcode = '42501'; end if;
  return (select jsonb_build_object(
    'budget', p.approved_budget_zmw,
    'reserved', coalesce(sum(i.reserved_zmw) filter(where i.state = 'reserved'), 0),
    'actual', coalesce(sum(i.actual_zmw) filter(where i.state = 'reconciled'), 0),
    'items', coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc) filter(where i.id is not null), '[]'))
    from growth_plans p left join growth_spend i on i.campaign_id = p.campaign_id
    where p.campaign_id = p_campaign group by p.campaign_id);
end $$;
revoke all on function public.reserve_growth_spend(uuid,uuid,text,text,numeric),
  public.finish_growth_spend(uuid,numeric,text), public.growth_spend_report(uuid) from public, anon;
grant execute on function public.reserve_growth_spend(uuid,uuid,text,text,numeric),
  public.finish_growth_spend(uuid,numeric,text), public.growth_spend_report(uuid) to authenticated;

commit;
