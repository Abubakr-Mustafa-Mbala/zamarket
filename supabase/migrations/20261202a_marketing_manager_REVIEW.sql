-- SQL 55: the Marketing manager role.
-- A marketing manager runs marketing day to day: inquiries, content, campaigns,
-- listings, onboarding affiliates and sellers, and sees sales and how each
-- affiliate performs. Money going OUT stays with the founder: budgets, ad
-- spend, costs, commissions, earnings, payouts and sellers' bank details.
-- Outreach to businesses is drafted by the manager and approved by the founder.
--
-- The role already exists in the database ('marketing'); this gives it what
-- the job needs and takes away what it must not see or change.

-- ------------------------------------------------------------
-- 1. Who is who
-- ------------------------------------------------------------
create or replace function public.is_marketer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text = 'marketing' from profiles where id = auth.uid()), false);
$$;
grant execute on function public.is_marketer() to authenticated;

-- Budgets, spend, costs, commissions and earnings: founder, operations, finance.
create or replace function public.can_see_budget() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'ops', 'finance') from profiles where id = auth.uid()), false);
$$;
grant execute on function public.can_see_budget() to authenticated;

-- Only the founder (or operations) approves outreach and sets commercial terms.
create or replace function public.can_approve() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'ops') from profiles where id = auth.uid()), false);
$$;
grant execute on function public.can_approve() to authenticated;

-- ------------------------------------------------------------
-- 2. Money taken out of reports for those who must not see it
-- ------------------------------------------------------------
-- Removes every money-out figure (spend, budgets, costs, cost per…, earnings,
-- commissions, rewards owed, payouts, profit, fees) at any depth. Sales,
-- orders and revenue stay: the manager is meant to see those.
create or replace function public.mk_money_key(k text) returns boolean
language sql immutable as $$
  select k ~ '^(spend|spent.*|ad_spend|budget.*|.*_budget.*|cost.*|.*_cost.*|.*_usd|per_.*|earn.*|.*_earn.*|roas|owed|reward.*|commission.*|.*_commission.*|payout.*|profit.*|.*_profit.*|margin.*|boost.*|reserve.*|fee.*|.*_fee.*|.*_fee_pct)$';
$$;

create or replace function public.mk_strip(j jsonb) returns jsonb
language plpgsql immutable as $$
declare k text; v jsonb; out jsonb;
begin
  if j is null then return null; end if;
  if jsonb_typeof(j) = 'object' then
    out := '{}';
    for k, v in select key, value from jsonb_each(j) loop
      if mk_money_key(k) then
        out := out || jsonb_build_object(k, case jsonb_typeof(v) when 'object' then '{}'::jsonb when 'array' then '[]'::jsonb else 'null'::jsonb end);
      else
        out := out || jsonb_build_object(k, mk_strip(v));
      end if;
    end loop;
    return out;
  elsif jsonb_typeof(j) = 'array' then
    return coalesce((select jsonb_agg(mk_strip(x) order by i) from jsonb_array_elements(j) with ordinality t(x, i)), '[]');
  end if;
  return j;
end $$;

-- Each report keeps working exactly as before for the founder; for anyone who
-- may not see money, the same report comes back with the money taken out.
-- (The original becomes <name>_core and can no longer be called directly.)
do $$
declare r record; args text; ident text; call text; n int; i int;
begin
  for r in select p.oid, p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' and pg_get_function_result(p.oid) = 'jsonb'
              and p.proname in ('marketing_overview', 'growth_report', 'campaign_stats', 'funnel_report', 'product_coverage', 'inquiries_report',
                                'machine_costs', 'acquisition_revenue', 'discovery_performance', 'giveaway_report', 'giveaway_referral_report', 'action_center')
  loop
    args := pg_get_function_arguments(r.oid);
    ident := pg_get_function_identity_arguments(r.oid);
    n := (select pronargs from pg_proc where oid = r.oid);
    call := '';
    for i in 1..n loop call := call || case when i > 1 then ', ' else '' end || '$' || i; end loop;
    if (select prosrc from pg_proc where oid = r.oid) like '%mk_strip(%' then continue; end if;   -- already wrapped
    -- an older file run again replaced the wrapper with the full report: that one becomes the core
    execute format('drop function if exists public.%I(%s)', r.proname || '_core', ident);
    execute format('alter function public.%I(%s) rename to %I', r.proname, ident, r.proname || '_core');
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', r.proname || '_core', ident);
    execute format('create or replace function public.%I(%s) returns jsonb language sql security definer set search_path = public as $f$ select case when can_see_budget() then %I(%s) else mk_strip(%I(%s)) end $f$',
                   r.proname, args, r.proname || '_core', call, r.proname || '_core', call);
    execute format('revoke all on function public.%I(%s) from public, anon', r.proname, ident);
    execute format('grant execute on function public.%I(%s) to authenticated', r.proname, ident);
  end loop;
end $$;

-- The briefing: the same, and the COSTS lines taken out of the text.
create or replace function public.get_briefing_m(p_day date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b jsonb;
begin
  b := get_briefing_core(p_day);
  if b is null or can_see_budget() then return b; end if;
  return mk_strip(b) || jsonb_build_object('body', regexp_replace(coalesce(b->>'body', ''), E'\nCOSTS\n(•[^\n]*\n)+', E'\n'));
end $$;
do $$ begin
  if (select prosrc from pg_proc where proname = 'get_briefing' and pronamespace = 'public'::regnamespace) like '%get_briefing_core(%' then
    drop function public.get_briefing_m(date);
  else
    drop function if exists public.get_briefing_core(date);
    alter function public.get_briefing(date) rename to get_briefing_core;
    alter function public.get_briefing_m(date) rename to get_briefing;
  end if;
end $$;
revoke all on function public.get_briefing_core(date) from public, anon, authenticated;
revoke all on function public.get_briefing(date) from public, anon; grant execute on function public.get_briefing(date) to authenticated;

-- ------------------------------------------------------------
-- 3. Budgets and spend: founder, operations, finance only
-- ------------------------------------------------------------
drop policy if exists staff_all on public.marketing_spend;
create policy staff_all on public.marketing_spend for all to authenticated using (can_see_budget()) with check (can_see_budget());

drop policy if exists discovery_settings_staff on public.discovery_settings;
create policy discovery_settings_staff on public.discovery_settings for select to authenticated using (can_see_budget());

-- The machine's settings (budget, weights): not for the manager.
create or replace function public.save_discovery_settings_m(payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then raise exception 'Only the founder can change the machine''s settings and budget' using errcode = '42501'; end if;
  perform save_discovery_settings_core(payload);
end $$;
create or replace function public.save_machine_goal_m(p_goal numeric, p_rate numeric default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then raise exception 'Only the founder can change the money goal' using errcode = '42501'; end if;
  perform save_machine_goal_core(p_goal, p_rate);
end $$;
-- Campaign and profile budgets keep their current amount when the manager saves.
create or replace function public.save_discovery_campaign_m(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then
    payload := payload || jsonb_build_object('max_cost_month_usd', coalesce((select max_cost_month_usd from discovery_campaigns where id = nullif(payload->>'id', '')::uuid), 2));
  end if;
  return save_discovery_campaign_core(payload);
end $$;
create or replace function public.save_abm_profile_m(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then
    payload := payload || jsonb_build_object('max_cost_month_usd', coalesce((select max_cost_month_usd from abm_profiles where id = nullif(payload->>'id', '')::uuid), 1));
  end if;
  return save_abm_profile_core(payload);
end $$;

-- Outreach to businesses: the manager drafts, the founder approves.
create or replace function public.set_account_stage_m(p_id uuid, p_stage text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_stage = 'outreach_approved' and not can_approve() then
    raise exception 'The founder approves outreach. Leave it at "Message ready" and they will approve it.' using errcode = '42501';
  end if;
  perform set_account_stage_core(p_id, p_stage, p_note);
end $$;

do $$
declare x record;
begin
  for x in select * from (values ('save_discovery_settings', 'payload jsonb', 'void'), ('save_machine_goal', 'p_goal numeric, p_rate numeric', 'void'),
                                 ('save_discovery_campaign', 'payload jsonb', 'uuid'), ('save_abm_profile', 'payload jsonb', 'uuid'),
                                 ('set_account_stage', 'p_id uuid, p_stage text, p_note text', 'void')) v(fn, ident, ret) loop
    if (select prosrc from pg_proc where proname = x.fn and pronamespace = 'public'::regnamespace) like '%' || x.fn || '_core(%' then
      execute format('drop function public.%I(%s)', x.fn || '_m', x.ident);   -- already wrapped
    else
      execute format('drop function if exists public.%I(%s)', x.fn || '_core', x.ident);
      execute format('alter function public.%I(%s) rename to %I', x.fn, x.ident, x.fn || '_core');
      execute format('alter function public.%I(%s) rename to %I', x.fn || '_m', x.ident, x.fn);
    end if;
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', x.fn || '_core', x.ident);
    execute format('revoke all on function public.%I(%s) from public, anon', x.fn, x.ident);
    execute format('grant execute on function public.%I(%s) to authenticated', x.fn, x.ident);
  end loop;
end $$;

-- ------------------------------------------------------------
-- 4. Listings: the manager adds and edits products and vehicles
-- ------------------------------------------------------------
drop policy if exists marketer_products_read on public.products;
create policy marketer_products_read on public.products for select to authenticated using (is_marketer());
drop policy if exists marketer_products_insert on public.products;
create policy marketer_products_insert on public.products for insert to authenticated with check (is_marketer() and owner_type = 'founder' and vendor_id is null);
drop policy if exists marketer_products_update on public.products;
create policy marketer_products_update on public.products for update to authenticated using (is_marketer()) with check (is_marketer());

-- What the manager may not set: commission, costs, fees, stock counts, the
-- seller agreement, boosts; and only the founder puts a new listing live
-- (after setting its commission). A live listing stays live when the manager
-- improves its photos or words.
create or replace function public.products_marketer_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not is_marketer() then return new; end if;
  if tg_op = 'INSERT' then
    if new.commission_type is not null or new.commission_value is not null or new.cost_override is not null or new.packaging_cost is not null
       or new.deal_fee_pct is not null or new.vendor_price is not null or new.boost_pct is not null
       or coalesce(new.landed_cost_total, 0) <> 0 or coalesce(new.landed_units, 0) <> 0 or coalesce(new.stock_available, 0) <> 0 then
      raise exception 'Commission, costs and stock are set by the founder' using errcode = '42501';
    end if;
    if new.status not in ('draft', 'submitted') then new.status := 'submitted'; end if;
    new.created_by := auth.uid();
    return new;
  end if;
  if new.commission_type is distinct from old.commission_type or new.commission_value is distinct from old.commission_value
     or new.cost_override is distinct from old.cost_override or new.packaging_cost is distinct from old.packaging_cost
     or new.deal_fee_pct is distinct from old.deal_fee_pct or new.vehicle_affiliate_share_pct is distinct from old.vehicle_affiliate_share_pct
     or new.vehicle_seller_agreement_note is distinct from old.vehicle_seller_agreement_note or new.third_party_owner is distinct from old.third_party_owner
     or new.vendor_price is distinct from old.vendor_price or new.boost_pct is distinct from old.boost_pct or new.boost_until is distinct from old.boost_until
     or new.landed_cost_total is distinct from old.landed_cost_total or new.landed_units is distinct from old.landed_units
     or new.stock_available is distinct from old.stock_available or new.stock_reserved is distinct from old.stock_reserved or new.stock_sold is distinct from old.stock_sold
     or new.stock_returned is distinct from old.stock_returned or new.stock_damaged is distinct from old.stock_damaged or new.stock_lost is distinct from old.stock_lost
     or new.owner_type is distinct from old.owner_type or new.vendor_id is distinct from old.vendor_id then
    raise exception 'Commission, costs, stock and the seller agreement are set by the founder' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    -- the manager may: save a draft, send for go-live, mark sold out, put a sold-out listing back, take a listing off the site
    if not (new.status in ('draft', 'submitted')
            or (new.status = 'out_of_stock' and old.status = 'published')
            or (new.status = 'published' and old.status = 'out_of_stock')) then
      raise exception 'The founder puts new listings live (after setting the commission). Use "Send to go live".' using errcode = '42501';
    end if;
  end if;
  -- vendors' own products: the manager can help with words and photos, not the price
  if old.owner_type = 'vendor' and new.price is distinct from old.price then
    raise exception 'A seller sets the price of their own product' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists trg_products_marketer on public.products;
create trigger trg_products_marketer before insert or update on public.products for each row execute function products_marketer_guard();

-- ------------------------------------------------------------
-- 5. Partners: onboarding affiliates and sellers, and how affiliates perform
-- ------------------------------------------------------------
-- Applications: the manager approves or declines (suspending and ending a
-- partner stay with the founder). Same steps as the founder's review.
create or replace function public.review_application(p_table text, p_id uuid, p_status application_status, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if not (is_founder() or (is_marketer() and p_status in ('approved', 'rejected'))) then raise exception 'Only founders review applications'; end if;
  if p_table = 'vendors' then
    update vendors set status = p_status, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id returning user_id into uid;
    if p_status = 'approved' then
      update vendors set ref_code = coalesce(ref_code, slug, clean_code(split_part(business_name, ' ', 1), business_name, 'vendors')) where id = p_id;
    end if;
    if p_status = 'approved' and uid is not null then update profiles set role = 'vendor' where id = uid and role = 'customer'; end if;
  elsif p_table = 'resellers' then
    update resellers set status = p_status, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id returning user_id into uid;
    if p_status = 'approved' then
      if (select code from resellers where id = p_id) is null then
        declare fname text; v_full text; cand text; k int := 2;
        begin
          select replace(make_slug(split_part(full_name, ' ', 1)), '-', ''), make_slug(full_name) into fname, v_full from resellers where id = p_id;
          fname := coalesce(fname, 'reseller'); v_full := coalesce(v_full, fname);
          cand := fname;
          if exists (select 1 from resellers where code = cand) then cand := v_full; end if;
          while exists (select 1 from resellers where code = cand) loop cand := fname || k; k := k + 1; end loop;
          update resellers set code = cand where id = p_id;
        end;
      end if;
      if uid is not null then update profiles set role = 'reseller' where id = uid and role = 'customer'; end if;
    end if;
  else
    raise exception 'Unknown application type';
  end if;
  if p_reason is not null and p_status = 'rejected' then
    perform log_audit('partner.declined', p_table, p_id, null, null, left(p_reason, 300));
  end if;
end $$;

-- Affiliates and sellers for the manager: contact and application details,
-- sales they brought, nothing about commissions, fees, payouts or bank details.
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
          'products_waiting', (select count(*) from products p where p.vendor_id = v.id and p.status = 'submitted'),
          'orders', (select count(distinct oi.order_id) from order_items oi join orders o on o.id = oi.order_id join products p on p.id = oi.product_id
                      where p.vendor_id = v.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review'))) x
        from vendors v) z));
end $$;
revoke all on function public.mk_partners(int) from public, anon; grant execute on function public.mk_partners(int) to authenticated;

-- ------------------------------------------------------------
-- 6. Sales the manager can see (no costs, fees or commissions)
-- ------------------------------------------------------------
create or replace function public.mk_sales(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d int := greatest(1, least(coalesce(p_days, 30), 365)); today date := lusaka_date(now()); d0 date; since timestamptz;
begin
  if not (is_staff() or is_marketer()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  d0 := today - (d - 1); since := d0::timestamp at time zone 'Africa/Lusaka';
  return (
  with o as (select * from orders where created_at >= since and status::text not in ('cancelled', 'fraud_review'))
  select jsonb_build_object(
    'days', d, 'from', d0, 'to', today,
    'orders', (select count(*) from o), 'sales', (select coalesce(sum(subtotal), 0) from o),
    'today', jsonb_build_object('orders', (select count(*) from o where lusaka_date(created_at) = today), 'sales', (select coalesce(sum(subtotal), 0) from o where lusaka_date(created_at) = today)),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', g.day, 'orders', (select count(*) from o where lusaka_date(o.created_at) = g.day),
                'sales', (select coalesce(sum(subtotal), 0) from o where lusaka_date(o.created_at) = g.day)) order by g.day), '[]')
              from (select generate_series(d0, today, interval '1 day')::date as day) g),
    'by_channel', (select coalesce(jsonb_agg(jsonb_build_object('channel', c, 'orders', n, 'sales', s) order by s desc), '[]')
                   from (select coalesce(nullif(channel, ''), 'marketplace') c, count(*) n, sum(subtotal) s from o group by 1) x),
    'top_products', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'slug', slug, 'qty', q, 'sales', s) order by s desc), '[]') from (
        select p.name, p.slug, sum(oi.quantity) q, sum(oi.line_total) s from order_items oi join o on o.id = oi.order_id join products p on p.id = oi.product_id
        group by p.name, p.slug order by 4 desc limit 10) t),
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('number', order_number, 'at', created_at, 'status', status, 'channel', channel, 'total', subtotal,
                  'affiliate', (select r.full_name from resellers r where r.id = o.reseller_id),
                  'items', (select string_agg(p.name || case when oi.quantity > 1 then ' ×' || oi.quantity else '' end, ', ') from order_items oi join products p on p.id = oi.product_id where oi.order_id = o.id))
                  order by created_at desc), '[]') from (select * from o order by created_at desc limit 30) o)
  ) from (select 1) one);
end $$;
revoke all on function public.mk_sales(int) from public, anon; grant execute on function public.mk_sales(int) to authenticated;

-- ------------------------------------------------------------
-- 7. The tools the manager uses every day
-- ------------------------------------------------------------
-- Listing photos
drop policy if exists "zm product image upload marketer" on storage.objects;
create policy "zm product image upload marketer" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_marketer());

-- Visitors & traffic and the front page: the team's check becomes "team or the manager".
-- (Neither shows money.)
do $$
declare f text; def text;
begin
  foreach f in array array['traffic_summary', 'set_front_page'] loop
    for def in select pg_get_functiondef(p.oid) from pg_proc p where p.proname = f and p.pronamespace = 'public'::regnamespace loop
      if def !~ 'is_marketer' then
        def := regexp_replace(def, 'if not (public\.)?is_staff\(\) then', 'if not (\1is_staff() or \1is_marketer()) then');
        execute def;
      end if;
    end loop;
  end loop;
end $$;
