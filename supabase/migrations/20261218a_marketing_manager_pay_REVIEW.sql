-- SQL 84: the Marketing Manager's work agreement, shares of sales and pay.
--
-- managers         one row per manager: start date, salary, data allowance,
--                  the rates agreed (a snapshot, so later setting changes never
--                  touch a signed agreement), and the signature.
-- manager_shares   the manager's share of each sale, worked out from the order's
--                  own figures: 3% of the price (before the delivery part) when no
--                  affiliate brought the buyer; 15% of the fee ZaMarket keeps when
--                  one did; 40% of a car owner's fee on a direct car sale.
-- manager_payments salary, allowance and shares paid, each with a numbered
--                  statement emailed as a PDF.
--
-- Halal: every amount is known in advance; nothing is ever taken from the
-- salary (a refunded sale comes off later shares only).

insert into settings (key, value, description) values
  ('manager_direct_goods_pct', '3', 'Marketing Manager: share of the price on sales from our own marketing (%)'),
  ('manager_affiliate_share_pct', '15', 'Marketing Manager: share of the fee ZaMarket keeps on affiliate sales (%)'),
  ('manager_car_direct_pct', '40', 'Marketing Manager: share of the car owner''s fee on direct car sales (%)'),
  ('manager_car_fund_pct', '10', 'Delivery fund: share of the car owner''s fee on direct car sales (%)')
on conflict (key) do nothing;

create sequence if not exists manager_ref_seq;
create sequence if not exists manager_pay_seq;

create table if not exists public.managers (
  user_id uuid primary key references profiles(id) on delete cascade,
  title text not null default 'Marketing Manager',
  start_date date not null,
  salary numeric not null check (salary >= 0),
  data_allowance numeric not null default 0 check (data_allowance >= 0),
  allowance_weekly boolean not null default false,
  pay_day int not null default 5,
  rates jsonb not null,
  status text not null default 'invited' check (status in ('invited', 'active', 'ended')),
  previous_role text,
  ref text unique,
  day_off text,
  typed_name text,
  ticks jsonb,
  terms jsonb,
  agreed_at timestamptz,
  view_key text not null default substr(md5(random()::text || clock_timestamp()::text), 1, 16),
  ended_at timestamptz,
  end_reason text,
  invited_by uuid,
  created_at timestamptz not null default now()
);
alter table public.managers enable row level security;
drop policy if exists managers_read on public.managers;
create policy managers_read on public.managers for select using (user_id = auth.uid() or is_founder());

create table if not exists public.manager_shares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references managers(user_id) on delete cascade,
  order_id uuid references orders(id),
  deal_id uuid references deals(id),
  reverses uuid unique references manager_shares(id),
  label text,
  sale numeric,
  via text not null check (via in ('direct', 'affiliate', 'car_direct', 'car_affiliate', 'refund')),
  pct numeric,
  amount numeric not null,
  fund_amount numeric not null default 0,
  status text not null default 'waiting' check (status in ('waiting', 'ready', 'requested', 'paid', 'cancelled')),
  ready_at timestamptz,
  requested_at timestamptz,
  paid_at timestamptz,
  payment_id uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists manager_shares_order on public.manager_shares (user_id, order_id) where order_id is not null and via <> 'refund';
create unique index if not exists manager_shares_deal on public.manager_shares (user_id, deal_id) where deal_id is not null and via <> 'refund';
alter table public.manager_shares enable row level security;
drop policy if exists manager_shares_read on public.manager_shares;
create policy manager_shares_read on public.manager_shares for select using (user_id = auth.uid() or is_founder());

create table if not exists public.manager_payments (
  id uuid primary key default gen_random_uuid(),
  number text unique not null,
  user_id uuid not null references managers(user_id) on delete cascade,
  salary_month date,
  allowance_month date,
  allowance_week int check (allowance_week between 1 and 4),
  lines jsonb not null,
  total numeric not null,
  method text not null,
  reference text,
  paid_at timestamptz not null default now(),
  paid_by uuid
);
create unique index if not exists manager_pay_salary on public.manager_payments (user_id, salary_month) where salary_month is not null;
create unique index if not exists manager_pay_allowance on public.manager_payments (user_id, allowance_month, coalesce(allowance_week, 0)) where allowance_month is not null;
alter table public.manager_payments enable row level security;
drop policy if exists manager_payments_read on public.manager_payments;
create policy manager_payments_read on public.manager_payments for select using (user_id = auth.uid() or is_founder());

create table if not exists public.manager_welcomes (
  kind text not null check (kind in ('affiliate', 'seller', 'lead')),
  partner_id uuid not null,
  welcomed_by uuid,
  welcomed_at timestamptz not null default now(),
  primary key (kind, partner_id)
);
alter table public.manager_welcomes enable row level security;
drop policy if exists manager_welcomes_read on public.manager_welcomes;
create policy manager_welcomes_read on public.manager_welcomes for select using (is_marketer() or is_staff());

-- New orders now reach the manager too: they make sure Abubakr has seen each one.
create or replace function public.notif_roles(p_kind text)
returns text[] language sql immutable as $$
  select case
    when p_kind in ('order_new') then array['founder', 'ops', 'marketing']
    when p_kind in ('enquiry_new', 'product_submitted', 'review_new', 'stock_request', 'job_failed', 'abm_ready') then array['founder', 'ops']
    when p_kind in ('payout_request') then array['founder', 'finance']
    when p_kind in ('vendor_applied', 'affiliate_applied', 'buyer_request_new', 'buyer_match', 'opportunity_strong', 'abm_contact_found', 'briefing_ready', 'followups_due') then array['founder', 'ops', 'marketing']
    when p_kind in ('abm_approved') then array['marketing', 'ops']
    else array['founder'] end;
$$;

create or replace function public.manager_pct(m managers, k text) returns numeric
language sql stable set search_path = public as $$
  select coalesce((m.rates ->> k)::numeric, setting_num('manager_' || k), 0);
$$;

-- Work out new shares, mark them ready, and cancel shares of undone sales.
-- Safe to run any number of times.
create or replace function public.manager_sync(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  m managers; since timestamptz; until timestamptz; grace int := coalesce(setting_num('commission_grace_hours'), 24)::int;
  my_vendors uuid[]; my_res uuid[]; r record; d record; s record;
  base_own numeric; base_all numeric; margin numeric; comm numeric; zm numeric; amt numeric; fee numeric; fund numeric; label text;
begin
  select * into m from managers where user_id = p_user and status in ('active', 'ended');
  if m.user_id is null then return; end if;
  since := m.start_date::timestamp at time zone 'Africa/Lusaka';
  until := coalesce(m.ended_at, 'infinity'::timestamptz);
  select coalesce(array_agg(id), '{}') into my_vendors from vendors where user_id = p_user;
  select coalesce(array_agg(id), '{}') into my_res from resellers where user_id = p_user;

  -- goods, food, Order ahead, We buy it for you
  for r in
    select o.* from orders o
     where o.created_at >= since and o.created_at < until
       and o.status::text in ('delivered', 'completed')
       and o.created_by is distinct from p_user
       and not coalesce(o.reseller_id = any(my_res), false)
       and not exists (select 1 from commissions c where c.order_id = o.id and c.reseller_id = any(my_res))
       and not exists (select 1 from manager_shares x where x.user_id = p_user and x.order_id = o.id and x.via <> 'refund')
  loop
    select coalesce(sum(coalesce(i.line_total, i.unit_price * i.quantity) - coalesce(i.delivery_fund, 0)), 0),
           coalesce(sum(coalesce(i.line_total, i.unit_price * i.quantity) - coalesce(i.delivery_fund, 0)) filter (where not coalesce(i.vendor_id = any(my_vendors), false)), 0),
           coalesce(sum(case when i.vendor_take is null
                             then (coalesce(i.line_total, i.unit_price * i.quantity) - coalesce(i.delivery_fund, 0)) * (coalesce(setting_num('marketplace_fee_pct'), 10) + coalesce(setting_num('commission_allowance_pct'), 5)) / 100
                             else coalesce(i.line_total, i.unit_price * i.quantity) - coalesce(i.delivery_fund, 0) - i.vendor_take end)
                    filter (where not coalesce(i.vendor_id = any(my_vendors), false)), 0),
           string_agg(i.quantity || ' x ' || coalesce(p.name, 'Item'), ', ') filter (where not coalesce(i.vendor_id = any(my_vendors), false))
      into base_all, base_own, margin, label
      from order_items i left join products p on p.id = i.product_id where i.order_id = r.id;
    if base_own <= 0 then continue; end if;
    select coalesce(sum(amount), 0) into comm from commissions where order_id = r.id and status::text not in ('rejected', 'reversed');
    if comm > 0 then
      zm := greatest(margin - comm * base_own / nullif(base_all, 0), 0);
      amt := round(zm * manager_pct(m, 'affiliate_share_pct') / 100, 2);
      insert into manager_shares (user_id, order_id, label, sale, via, pct, amount)
      values (p_user, r.id, '#' || r.order_number || ' ' || coalesce(label, 'Order'), round(base_own, 2), 'affiliate', manager_pct(m, 'affiliate_share_pct'), amt);
    else
      amt := round(base_own * manager_pct(m, 'direct_goods_pct') / 100, 2);
      -- paid from the unused affiliate part, which otherwise goes to the delivery fund
      insert into manager_shares (user_id, order_id, label, sale, via, pct, amount, fund_amount)
      values (p_user, r.id, '#' || r.order_number || ' ' || coalesce(label, 'Order'), round(base_own, 2), 'direct', manager_pct(m, 'direct_goods_pct'), amt, -amt);
      insert into delivery_fund_adjustments (amount, note, created_by) values (-amt, 'Marketing Manager share, order #' || r.order_number, null);
    end if;
  end loop;

  -- cars: once the sale is closed and the owner has paid ZaMarket's fee
  for d in
    select dl.*, coalesce(p.name, 'Car') as car from deals dl left join products p on p.id = dl.product_id
     where dl.status = 'closed' and dl.fee_status = 'received'
       and coalesce(dl.closed_at, dl.updated_at) >= since and coalesce(dl.closed_at, dl.updated_at) < until
       and not coalesce(dl.vendor_id = any(my_vendors), false) and not coalesce(dl.reseller_id = any(my_res), false)
       and not exists (select 1 from manager_shares x where x.user_id = p_user and x.deal_id = dl.id and x.via <> 'refund')
  loop
    fee := coalesce(d.final_price, 0) * coalesce(d.fee_pct, 0) / 100;
    if d.reseller_id is null then
      amt := round(fee * manager_pct(m, 'car_direct_pct') / 100, 2);
      fund := round(fee * coalesce(setting_num('manager_car_fund_pct'), 10) / 100, 2);
      insert into manager_shares (user_id, deal_id, label, sale, via, pct, amount, fund_amount, status, ready_at)
      values (p_user, d.id, d.car, d.final_price, 'car_direct', manager_pct(m, 'car_direct_pct'), amt, fund, 'ready', now());
      if fund > 0 then insert into delivery_fund_adjustments (amount, note, created_by) values (fund, 'Car sale ' || d.deal_number || ': delivery fund part of the owner''s fee', null); end if;
    else
      amt := round(coalesce(d.marketplace_amount, 0) * manager_pct(m, 'affiliate_share_pct') / 100, 2);
      insert into manager_shares (user_id, deal_id, label, sale, via, pct, amount, status, ready_at)
      values (p_user, d.id, d.car, d.final_price, 'car_affiliate', manager_pct(m, 'affiliate_share_pct'), amt, 'ready', now());
    end if;
  end loop;

  -- ready: the order is completed and its waiting time has passed
  update manager_shares x set status = 'ready', ready_at = now()
    from orders o
   where x.user_id = p_user and x.status = 'waiting' and o.id = x.order_id
     and o.status::text = 'completed' and coalesce(o.completed_at, o.created_at) + make_interval(hours => grace) <= now();

  -- undone sales: cancel the share, or take a paid one off later shares
  for s in
    select x.*, o.order_number from manager_shares x join orders o on o.id = x.order_id
     where x.user_id = p_user and x.via in ('direct', 'affiliate') and x.status <> 'cancelled'
       and o.status::text in ('cancelled', 'refunded', 'returned', 'fraud_review')
  loop
    if s.status = 'paid' then
      insert into manager_shares (user_id, reverses, label, sale, via, pct, amount, status, ready_at)
      values (p_user, s.id, 'Refunded: ' || s.label, s.sale, 'refund', s.pct, -s.amount, 'ready', now())
      on conflict (reverses) do nothing;
    else
      update manager_shares set status = 'cancelled' where id = s.id;
    end if;
    if s.fund_amount <> 0 and not exists (select 1 from delivery_fund_adjustments where note = 'Returned: Marketing Manager share, order #' || s.order_number) then
      insert into delivery_fund_adjustments (amount, note, created_by) values (-s.fund_amount, 'Returned: Marketing Manager share, order #' || s.order_number, null);
    end if;
  end loop;
end $$;
revoke all on function public.manager_sync(uuid) from public, anon, authenticated;

-- Abubakr makes someone the Marketing Manager. They sign when they next log in.
create or replace function public.make_manager(p_user uuid, p_start date, p_salary numeric, p_allowance numeric, p_weekly boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pr profiles; m managers;
begin
  if not is_founder() then raise exception 'Only Abubakr can do this'; end if;
  select * into pr from profiles where id = p_user;
  if pr.id is null then raise exception 'That account was not found'; end if;
  if pr.role::text in ('founder', 'ops', 'finance', 'delivery') then raise exception 'This person is already on the team'; end if;
  if p_start is null or p_salary is null or p_salary < 0 or coalesce(p_allowance, 0) < 0 then raise exception 'Fill in the start date, salary and allowance'; end if;
  if exists (select 1 from managers where user_id = p_user and status in ('invited', 'active')) then raise exception 'They are already the Marketing Manager'; end if;
  insert into managers (user_id, start_date, salary, data_allowance, allowance_weekly, rates, status, previous_role, ref, invited_by)
  values (p_user, p_start, p_salary, coalesce(p_allowance, 0), coalesce(p_weekly, false),
          jsonb_build_object('direct_goods_pct', setting_num('manager_direct_goods_pct'), 'affiliate_share_pct', setting_num('manager_affiliate_share_pct'),
                             'car_direct_pct', setting_num('manager_car_direct_pct'), 'pay_day', 5),
          'invited', case when pr.role::text = 'marketing' then 'vendor' else pr.role::text end,
          'EMP-' || to_char(lusaka_date(now()), 'YYMM') || '-' || lpad(nextval('manager_ref_seq')::text, 3, '0'), auth.uid())
  on conflict (user_id) do update set start_date = excluded.start_date, salary = excluded.salary, data_allowance = excluded.data_allowance,
    allowance_weekly = excluded.allowance_weekly, rates = excluded.rates, status = 'invited', previous_role = excluded.previous_role,
    ref = excluded.ref, day_off = null, typed_name = null, ticks = null, terms = null, agreed_at = null, ended_at = null, end_reason = null, invited_by = excluded.invited_by
  returning * into m;
  update profiles set role = 'marketing' where id = p_user;
  perform notify('manager_invited', 'Your Marketing Manager agreement is ready', 'Open your workspace to read and sign it.', '/admin', 'manager-invite-' || p_user, 'normal', array[p_user]);
  perform log_audit('manager.invited', 'managers', null, null, jsonb_build_object('user', p_user, 'salary', p_salary, 'start', p_start), null);
  return to_jsonb(m) - 'view_key';
end $$;

-- The manager signs: day off, the ticks and their full name. The signed PDF is
-- emailed to them and to hello@zamarket.shop.
create or replace function public.sign_manager_agreement(p_day_off text, p_name text, p_ticks jsonb, p_terms jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m managers; pr profiles;
begin
  select * into m from managers where user_id = auth.uid() and status = 'invited';
  if m.user_id is null then raise exception 'There is no agreement waiting for you'; end if;
  if p_day_off not in ('Sunday', 'Saturday', 'Friday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday') then raise exception 'Choose your day off'; end if;
  if length(trim(coalesce(p_name, ''))) < 5 or trim(p_name) !~ '\s' then raise exception 'Type your full name, first and last'; end if;
  if jsonb_typeof(p_ticks) <> 'array' or jsonb_array_length(p_ticks) < 6 then raise exception 'Tick every box to sign'; end if;
  if jsonb_typeof(p_terms) <> 'object' or p_terms ->> 'sections' is null then raise exception 'The agreement did not load. Refresh and try again.'; end if;
  update managers set status = 'active', day_off = p_day_off, typed_name = trim(p_name), ticks = p_ticks, terms = p_terms, agreed_at = now()
   where user_id = m.user_id returning * into m;
  select * into pr from profiles where id = m.user_id;
  perform queue_email(pr.email, 'agreement', 'Your ZaMarket work agreement ' || m.ref,
    'Assalamu alaikum ' || split_part(trim(m.typed_name), ' ', 1) || E',\n\nWelcome to ZaMarket as our Marketing Manager. Your signed work agreement is attached as a PDF. Keep it for your records; a copy stays in your workspace under "Your role and pay".\n\nWe ask Allah to put barakah in this work.\n\nAbubakr Mustafa Mbala\nManaging Director, ZaMarket',
    '/admin/marketing/role');
  update email_outbox set attach = jsonb_build_array(jsonb_build_object('type', 'employment', 'id', m.user_id))
   where id = (select max(id) from email_outbox where to_email = lower(trim(pr.email)) and kind = 'agreement');
  perform queue_email('hello@zamarket.shop', 'agreement', 'Signed: work agreement ' || m.ref || ' · ' || m.typed_name, 'The Marketing Manager signed. The agreement is attached.', '/admin/finance?tab=manager');
  update email_outbox set attach = jsonb_build_array(jsonb_build_object('type', 'employment', 'id', m.user_id))
   where id = (select max(id) from email_outbox where to_email = 'hello@zamarket.shop' and kind = 'agreement');
  perform notify('manager_signed', m.typed_name || ' signed the work agreement', 'Starts ' || to_char(m.start_date, 'FMDD FMMonth YYYY') || '. Day off: ' || m.day_off || '.', '/admin/finance?tab=manager', 'manager-signed-' || m.user_id);
  return jsonb_build_object('ref', m.ref, 'agreed_at', m.agreed_at);
end $$;

-- Ending the work: the account goes back to what it was (their seller account).
create or replace function public.end_manager(p_user uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare m managers;
begin
  if not is_founder() then raise exception 'Only Abubakr can do this'; end if;
  if length(trim(coalesce(p_reason, ''))) < 4 then raise exception 'Write a short reason. It is kept with the record.'; end if;
  select * into m from managers where user_id = p_user and status in ('invited', 'active');
  if m.user_id is null then raise exception 'No current Marketing Manager on that account'; end if;
  perform manager_sync(p_user);
  update managers set status = 'ended', ended_at = now(), end_reason = trim(p_reason) where user_id = p_user;
  update profiles set role = coalesce(nullif(m.previous_role, ''), 'vendor')::user_role where id = p_user;
  perform log_audit('manager.ended', 'managers', null, null, jsonb_build_object('user', p_user), p_reason);
end $$;

-- The manager asks for their ready shares now, instead of waiting for payday.
create or replace function public.manager_request_shares()
returns jsonb language plpgsql security definer set search_path = public as $$
declare total numeric; m managers;
begin
  select * into m from managers where user_id = auth.uid() and status = 'active';
  if m.user_id is null then raise exception 'Not allowed'; end if;
  perform manager_sync(m.user_id);
  update manager_shares set status = 'requested', requested_at = now() where user_id = m.user_id and status = 'ready';
  select coalesce(sum(amount), 0) into total from manager_shares where user_id = m.user_id and status = 'requested';
  if total <= 0 then raise exception 'Nothing is ready to ask for yet'; end if;
  perform notify('payout_request', coalesce(m.typed_name, 'The Marketing Manager') || ' asks for K' || to_char(total, 'FM999,999,990.00'), 'Their ready shares of sales. Pay from Money, Marketing Manager.', '/admin/finance?tab=manager', 'manager-request-' || m.user_id || '-' || to_char(now(), 'YYYYMMDDHH24'));
  return jsonb_build_object('total', total);
end $$;

create or replace function public.manager_mark_welcomed(p_kind text, p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (is_marketer() or is_staff()) then raise exception 'Not allowed'; end if;
  insert into manager_welcomes (kind, partner_id, welcomed_by) values (p_kind, p_id, auth.uid()) on conflict do nothing;
end $$;

-- What a month's pay comes to (salary for the days worked in that month).
create or replace function public.manager_salary_for(m managers, p_month date)
returns numeric language sql stable set search_path = public as $$
  with b as (select date_trunc('month', p_month)::date as f, (date_trunc('month', p_month) + interval '1 month - 1 day')::date as l)
  select case when greatest(b.f, m.start_date) > least(b.l, coalesce(lusaka_date(m.ended_at), b.l)) then 0
              else round(m.salary * ((least(b.l, coalesce(lusaka_date(m.ended_at), b.l)) - greatest(b.f, m.start_date)) + 1)::numeric / ((b.l - b.f) + 1), 2) end
  from b;
$$;

-- Abubakr's pay screen: every manager, what is owed and what was paid.
create or replace function public.manager_payroll(p_month date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare mon date := date_trunc('month', coalesce(p_month, (lusaka_date(now()) - interval '1 month')::date))::date; x record;
begin
  if not is_founder() then raise exception 'Only Abubakr can see this'; end if;
  for x in select user_id from managers where status in ('active', 'ended') loop perform manager_sync(x.user_id); end loop;
  return jsonb_build_object('month', mon, 'managers', coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', m.user_id, 'name', coalesce(m.typed_name, p.full_name), 'phone', p.phone, 'email', p.email, 'status', m.status, 'ref', m.ref,
      'start_date', m.start_date, 'salary', m.salary, 'data_allowance', m.data_allowance, 'allowance_weekly', m.allowance_weekly, 'day_off', m.day_off,
      'agreed_at', m.agreed_at, 'ended_at', m.ended_at, 'rates', m.rates,
      'salary_due', manager_salary_for(m, mon),
      'salary_paid', (select number from manager_payments where user_id = m.user_id and salary_month = mon),
      'allowance_month', date_trunc('month', lusaka_date(now()))::date,
      'allowance_paid', coalesce((select jsonb_agg(coalesce(allowance_week, 0) order by allowance_week) from manager_payments
                                  where user_id = m.user_id and allowance_month = date_trunc('month', lusaka_date(now()))::date), '[]'::jsonb),
      'shares_ready', (select coalesce(sum(amount), 0) from manager_shares where user_id = m.user_id and status in ('ready', 'requested')),
      'shares_requested', exists (select 1 from manager_shares where user_id = m.user_id and status = 'requested'),
      'shares_waiting', (select coalesce(sum(amount), 0) from manager_shares where user_id = m.user_id and status = 'waiting'),
      'shares', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'label', s.label, 'via', s.via, 'pct', s.pct, 'sale', s.sale, 'amount', s.amount, 'status', s.status, 'at', s.created_at) order by s.created_at desc)
                          from (select * from manager_shares where user_id = m.user_id and status <> 'cancelled' order by created_at desc limit 40) s), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', y.id, 'number', y.number, 'total', y.total, 'paid_at', y.paid_at, 'method', y.method) order by y.paid_at desc)
                            from (select * from manager_payments where user_id = m.user_id order by paid_at desc limit 12) y), '[]'::jsonb)
    ) order by m.status = 'ended', m.created_at)
    from managers m join profiles p on p.id = m.user_id), '[]'::jsonb));
end $$;

-- Pay the manager: a month's salary, the data allowance and/or ready shares,
-- in one payment with one numbered statement.
create or replace function public.pay_manager(p_user uuid, p_salary_month date, p_allowance_month date, p_allowance_week int, p_shares boolean, p_method text, p_reference text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m managers; pr profiles; lines jsonb := '[]'::jsonb; total numeric := 0; amt numeric; pay manager_payments; ids uuid[];
  mon date := date_trunc('month', p_salary_month)::date; amon date := date_trunc('month', p_allowance_month)::date;
begin
  if not is_founder() then raise exception 'Only Abubakr can pay'; end if;
  if nullif(trim(coalesce(p_method, '')), '') is null then raise exception 'Say how it was paid (e.g. Airtel Money)'; end if;
  select * into m from managers where user_id = p_user and status in ('active', 'ended');
  if m.user_id is null then raise exception 'They have not signed the agreement yet'; end if;
  select * into pr from profiles where id = p_user;
  perform manager_sync(p_user);
  if mon is not null then
    if exists (select 1 from manager_payments where user_id = p_user and salary_month = mon) then raise exception 'The salary for % is already paid', to_char(mon, 'FMMonth YYYY'); end if;
    amt := manager_salary_for(m, mon);
    if amt <= 0 then raise exception 'No salary is due for %', to_char(mon, 'FMMonth YYYY'); end if;
    lines := lines || jsonb_build_array(jsonb_build_object('label', 'Salary for ' || to_char(mon, 'FMMonth YYYY') || case when amt < m.salary then ' (days worked)' else '' end, 'amount', amt));
    total := total + amt;
  end if;
  if amon is not null then
    if m.data_allowance <= 0 then raise exception 'No data allowance is set'; end if;
    if p_allowance_week is not null and not m.allowance_weekly then raise exception 'This allowance is paid monthly'; end if;
    if m.allowance_weekly and p_allowance_week is null then raise exception 'Choose which week of the allowance'; end if;
    if exists (select 1 from manager_payments where user_id = p_user and allowance_month = amon and coalesce(allowance_week, 0) = coalesce(p_allowance_week, 0)) then raise exception 'That allowance is already paid'; end if;
    amt := case when m.allowance_weekly then round(m.data_allowance / 4, 2) else m.data_allowance end;
    lines := lines || jsonb_build_array(jsonb_build_object('label', 'Data allowance, ' || to_char(amon, 'FMMonth YYYY') || coalesce(', week ' || p_allowance_week, ''), 'amount', amt));
    total := total + amt;
  end if;
  if coalesce(p_shares, false) then
    select coalesce(array_agg(id), '{}') into ids from manager_shares where user_id = p_user and status in ('ready', 'requested');
    if cardinality(ids) = 0 then raise exception 'No shares are ready to pay'; end if;
    select lines || coalesce(jsonb_agg(jsonb_build_object('label', s.label || ' (' || case s.via when 'direct' then 'our marketing' when 'affiliate' then 'via affiliate' when 'car_direct' then 'car, our marketing' when 'car_affiliate' then 'car, via affiliate' else 'refund' end || ')', 'amount', s.amount) order by s.created_at), '[]'::jsonb),
           total + coalesce(sum(s.amount), 0)
      into lines, total from manager_shares s where s.id = any(ids);
  end if;
  if jsonb_array_length(lines) = 0 then raise exception 'Choose what you are paying'; end if;
  if total < 0 then raise exception 'The refunds are more than what is being paid. Pay the salary together with the shares.'; end if;
  insert into manager_payments (number, user_id, salary_month, allowance_month, allowance_week, lines, total, method, reference, paid_by)
  values ('MP-' || lpad(nextval('manager_pay_seq')::text, 4, '0'), p_user, mon, amon, p_allowance_week, lines, round(total, 2), trim(p_method), nullif(trim(coalesce(p_reference, '')), ''), auth.uid())
  returning * into pay;
  if coalesce(p_shares, false) then update manager_shares set status = 'paid', paid_at = now(), payment_id = pay.id where id = any(ids); end if;
  perform queue_email(pr.email, 'statement', 'Pay statement ' || pay.number || ' · K' || to_char(pay.total, 'FM999,999,990.00') || ' sent',
    'Assalamu alaikum ' || split_part(trim(coalesce(m.typed_name, pr.full_name, '')), ' ', 1) || E',\n\nWe have sent you K' || to_char(pay.total, 'FM999,999,990.00') || ' by ' || pay.method || coalesce(' (reference ' || pay.reference || ')', '') || E'. Your pay statement is attached as a PDF; a copy stays in your workspace.\n\nJazakAllahu khairan for your work.', '/admin/marketing/role');
  update email_outbox set attach = jsonb_build_array(jsonb_build_object('type', 'mpay', 'id', pay.id))
   where id = (select max(id) from email_outbox where to_email = lower(trim(pr.email)) and kind = 'statement');
  perform queue_email('hello@zamarket.shop', 'statement', 'Copy: pay statement ' || pay.number || ' · ' || coalesce(m.typed_name, pr.full_name, ''), 'Manager pay recorded. The statement is attached.', '/admin/finance?tab=manager');
  update email_outbox set attach = jsonb_build_array(jsonb_build_object('type', 'mpay', 'id', pay.id))
   where id = (select max(id) from email_outbox where to_email = 'hello@zamarket.shop' and kind = 'statement');
  return jsonb_build_object('id', pay.id, 'number', pay.number, 'total', pay.total, 'emailed', pr.email is not null);
end $$;

-- The data behind the two PDFs (the signed agreement and a pay statement).
create or replace function public.manager_doc_data(p_type text, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare boss boolean := coalesce(auth.role(), '') = 'service_role' or is_founder(); m managers; pr profiles; pay manager_payments;
begin
  if p_type = 'employment' then
    select * into m from managers where user_id = p_id and agreed_at is not null;
    if m.user_id is null or not (boss or m.user_id = auth.uid()) then return null; end if;
    select * into pr from profiles where id = m.user_id;
    return (m.terms - 'employee') || jsonb_build_object(
      'ref', m.ref, 'role', m.title, 'employee', jsonb_build_object('name', m.typed_name, 'phone', pr.phone, 'email', pr.email),
      'start_date', m.start_date, 'salary', m.salary, 'data_allowance', m.data_allowance, 'allowance_weekly', m.allowance_weekly,
      'day_off', m.day_off, 'typed_name', m.typed_name, 'ticks', m.ticks, 'agreed_at', m.agreed_at, 'view_key', m.view_key);
  elsif p_type = 'mpay' then
    select * into pay from manager_payments where id = p_id;
    if pay.id is null or not (boss or pay.user_id = auth.uid()) then return null; end if;
    select * into m from managers where user_id = pay.user_id;
    select * into pr from profiles where id = pay.user_id;
    return jsonb_build_object('number', pay.number, 'payee_name', coalesce(m.typed_name, pr.full_name), 'payee_phone', pr.phone, 'role', m.title,
      'ref', m.ref, 'lines', pay.lines, 'total', pay.total, 'method', pay.method, 'reference', pay.reference, 'paid_at', pay.paid_at);
  end if;
  return null;
end $$;

-- The manager's desk: only what is theirs, only from their start date.
create or replace function public.manager_today()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  m managers; today date := lusaka_date(now()); since timestamptz; mon date := date_trunc('month', lusaka_date(now()))::date;
  d0 date; goal int;
begin
  select * into m from managers where user_id = auth.uid();
  if m.user_id is null then return jsonb_build_object('status', 'none'); end if;
  if m.status <> 'active' then return jsonb_build_object('status', m.status); end if;
  perform manager_sync(m.user_id);
  since := m.start_date::timestamp at time zone 'Africa/Lusaka';
  d0 := greatest(m.start_date, today - 13);
  select coalesce(inquiries_goal_day, 5) into goal from discovery_settings where id = 1;
  return (
  with inq as (
    select distinct on (e.visitor, lusaka_date(e.created_at)) lusaka_date(e.created_at) as day, coalesce(nullif(e.channel, ''), 'direct') as ch
      from traffic_events e where e.created_at >= since and e.kind in ('whatsapp', 'call', 'enquiry')
     order by e.visitor, lusaka_date(e.created_at), e.created_at),
  ords as (select coalesce(nullif(channel, ''), 'direct') as ch, count(*) n from orders where created_at >= since and status::text not in ('cancelled', 'fraud_review') group by 1)
  select jsonb_build_object(
    'status', 'active', 'goal', coalesce(goal, 5), 'start_date', m.start_date, 'day_off', m.day_off,
    'today', (select count(*) from inq where day = today),
    'series', (select coalesce(jsonb_agg(jsonb_build_object('d', g.day, 'v', (select count(*) from inq where day = g.day)) order by g.day), '[]')
                 from (select generate_series(d0, today, interval '1 day')::date as day) g),
    'sources', (select coalesce(jsonb_agg(jsonb_build_object('ch', s.ch, 'v', s.v, 'orders', coalesce((select n from ords where ords.ch = s.ch), 0)) order by s.v desc), '[]')
                  from (select ch, count(*) as v from inq group by ch) s),
    'calls', (select coalesce(jsonb_agg(c order by c.ord, c.at desc nulls last), '[]') from (
        select 1 as ord, 'request' as kind, r.id::text as id, r.name, r.phone, coalesce(nullif(concat_ws(' ', r.make, r.model), ''), r.wants, r.category) as want, r.budget_max as budget, r.created_at as at
          from buyer_requests r where r.status = 'open' and r.created_at >= greatest(since, now() - interval '14 days')
        union all
        select 2, 'followup', l.id::text, l.name, l.phone, coalesce(l.interest, 'Follow up'), null, null
          from leads l where l.stage::text in ('new', 'contacted', 'engaged') and l.next_follow_up <= today and coalesce(l.source, '') not in ('affiliate_application', 'vendor_application')
        union all
        select 3, 'application', l.id::text, l.name, l.phone, case when l.source = 'vendor_application' then 'Wants to sell on ZaMarket' else 'Wants to be an affiliate' end || coalesce(', ' || nullif(l.area, ''), ''), null, l.created_at
          from leads l where l.source in ('affiliate_application', 'vendor_application') and l.stage::text = 'new'
        limit 30) c),
    'followups', (select count(*) from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= today and coalesce(source, '') not in ('affiliate_application', 'vendor_application')),
    'requests', (select count(*) from buyer_requests where status = 'open' and created_at >= greatest(since, now() - interval '14 days')),
    'new_orders', (select coalesce(jsonb_agg(x order by x.at desc), '[]') from (
        select o.order_number, o.total, o.created_at as at, o.status::text <> 'pending' as confirmed,
               split_part(coalesce(c.full_name, 'Customer'), ' ', 1) || coalesce(' ' || left(nullif(split_part(c.full_name, ' ', 2), ''), 1) || '.', '') as buyer,
               coalesce(nullif(o.area, ''), 'Lusaka') as area,
               (select string_agg(p.name, ', ') from order_items oi join products p on p.id = oi.product_id where oi.order_id = o.id) as items
          from orders o left join customers c on c.id = o.customer_id
         where o.created_at >= greatest(since, now() - interval '48 hours') and o.status::text not in ('cancelled', 'fraud_review')
         order by o.created_at desc limit 6) x),
    'founder_phone', coalesce((select value #>> '{}' from settings where key = 'company_whatsapp'), (select value #>> '{}' from settings where key = 'company_phone'), '0961890260'),
    'questions', (select count(*) from questions where answered_at is null and coalesce(answer, '') = '' and coalesce(status, '') not in ('closed', 'spam', 'hidden')),
    'applications', (select count(*) from leads where source in ('affiliate_application', 'vendor_application') and stage::text = 'new'),
    'unseen_requests', (select count(*) from buyer_requests where status = 'open' and seen_at is null and created_at >= greatest(since, now() - interval '14 days')),
    'welcome', (select coalesce(jsonb_agg(w order by w.joined desc), '[]') from (
        select 'affiliate' as kind, r.id, r.full_name as name, r.location as area, r.phone, r.created_at as joined,
               exists (select 1 from manager_welcomes mw where mw.kind = 'affiliate' and mw.partner_id = r.id) as welcomed,
               exists (select 1 from traffic_events t where t.ref_code = r.code limit 1) as first
          from resellers r where r.created_at >= greatest(since, now() - interval '30 days') and r.status::text in ('pending', 'approved')
        union all
        select 'seller', v.id, coalesce(v.business_name, v.owner_name), v.location, v.phone, v.created_at,
               exists (select 1 from manager_welcomes mw where mw.kind = 'seller' and mw.partner_id = v.id),
               exists (select 1 from products p where p.vendor_id = v.id)
          from vendors v where v.created_at >= greatest(since, now() - interval '30 days') and v.status::text in ('pending', 'approved') and v.user_id is distinct from m.user_id
        order by 6 desc limit 8) w),
    'pay', jsonb_build_object(
      'salary', m.salary, 'pay_day', coalesce((m.rates ->> 'pay_day')::int, 5),
      'earned', (select coalesce(sum(amount), 0) from manager_shares where user_id = m.user_id and status <> 'cancelled' and created_at >= mon::timestamp at time zone 'Africa/Lusaka'),
      'ready', (select coalesce(sum(amount), 0) from manager_shares where user_id = m.user_id and status = 'ready'),
      'requested', (select coalesce(sum(amount), 0) from manager_shares where user_id = m.user_id and status = 'requested'),
      'waiting', (select coalesce(sum(amount), 0) from manager_shares where user_id = m.user_id and status = 'waiting'),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'item', s.label, 'via', s.via, 'pct', s.pct, 'amount', s.amount, 'status', s.status) order by s.created_at desc), '[]')
                  from (select * from manager_shares where user_id = m.user_id and status <> 'cancelled' and (status <> 'paid' or created_at >= mon::timestamp at time zone 'Africa/Lusaka') order by created_at desc limit 10) s)),
    'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'platform', p.platform, 'date', lusaka_date(p.posted_at), 'text', left(coalesce(p.caption, ''), 90), 'views', coalesce(p.views, p.reach, 0), 'likes', coalesce(p.likes, 0), 'shares', coalesce(p.shares, 0), 'comments', coalesce(p.comments, 0)) order by p.posted_at desc), '[]')
                from (select * from social_posts where posted_at >= greatest(since, now() - interval '30 days') order by posted_at desc limit 6) p)
  ));
end $$;

revoke all on function public.make_manager(uuid, date, numeric, numeric, boolean) from public, anon;
grant execute on function public.make_manager(uuid, date, numeric, numeric, boolean) to authenticated;
revoke all on function public.sign_manager_agreement(text, text, jsonb, jsonb) from public, anon;
grant execute on function public.sign_manager_agreement(text, text, jsonb, jsonb) to authenticated;
revoke all on function public.end_manager(uuid, text) from public, anon;
grant execute on function public.end_manager(uuid, text) to authenticated;
revoke all on function public.manager_request_shares() from public, anon;
grant execute on function public.manager_request_shares() to authenticated;
revoke all on function public.manager_mark_welcomed(text, uuid) from public, anon;
grant execute on function public.manager_mark_welcomed(text, uuid) to authenticated;
revoke all on function public.manager_payroll(date) from public, anon;
grant execute on function public.manager_payroll(date) to authenticated;
revoke all on function public.pay_manager(uuid, date, date, int, boolean, text, text) from public, anon;
grant execute on function public.pay_manager(uuid, date, date, int, boolean, text, text) to authenticated;
revoke all on function public.manager_doc_data(text, uuid) from public;
grant execute on function public.manager_doc_data(text, uuid) to authenticated, service_role;
revoke all on function public.manager_today() from public, anon;
grant execute on function public.manager_today() to authenticated;

-- Find the person to make Marketing Manager (by email, phone or store name).
create or replace function public.find_manager_candidate(p_q text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_founder() then raise exception 'Only Abubakr can do this'; end if;
  if length(trim(coalesce(p_q, ''))) < 3 then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(x) from (
    select p.id, p.full_name, p.email, p.phone, p.role::text as role, (select business_name from vendors v where v.user_id = p.id order by created_at limit 1) as store
      from profiles p
     where p.role::text not in ('founder', 'ops', 'finance', 'delivery')
       and (p.email ilike '%' || trim(p_q) || '%' or regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || regexp_replace(p_q, '\D', '', 'g') || '%' and regexp_replace(p_q, '\D', '', 'g') <> ''
            or p.full_name ilike '%' || trim(p_q) || '%'
            or exists (select 1 from vendors v where v.user_id = p.id and v.business_name ilike '%' || trim(p_q) || '%'))
     limit 8) x), '[]'::jsonb);
end $$;
revoke all on function public.find_manager_candidate(text) from public, anon;
grant execute on function public.find_manager_candidate(text) to authenticated;
