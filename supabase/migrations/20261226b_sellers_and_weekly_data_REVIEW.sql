-- 1. Sellers can really use "Mark sold out", the stock count and "Feature".
--    The rule that stops a seller changing money or stock by hand also stopped
--    these three buttons, which check ownership themselves. While one of them
--    runs, it tells the rule which product it is working on.
-- 2. The manager's weekly data: which parts are due now, and when the next one is.

create or replace function public.guard_partner_fields() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  if tg_table_name = 'profiles' then
    if new.role is distinct from old.role then
      if not is_founder() and not (
        old.role::text = 'customer' and (
          (new.role::text = 'reseller' and exists (select 1 from resellers where user_id = new.id and status = 'approved'))
          or (new.role::text = 'vendor' and exists (select 1 from vendors where user_id = new.id and status = 'approved'))
        )
      ) then raise exception 'Only a founder can change roles'; end if;
      if new.role::text = 'founder' and not ((select value from settings where key = 'founder_emails') ? lower(coalesce(new.email, ''))) then
        raise exception 'Add % to the founders list in Settings before making them a founder', coalesce(new.email, 'that address');
      end if;
      perform log_audit('team.role', 'profiles', new.id, jsonb_build_object('role', old.role), jsonb_build_object('role', new.role, 'email', new.email));
    end if;
    return new;
  end if;
  if is_staff() then return new; end if;
  if tg_table_name = 'vendors' then
    if new.status is distinct from old.status or new.fee_pct_override is distinct from old.fee_pct_override
       or new.health is distinct from old.health or new.user_id is distinct from old.user_id
       or new.reviewed_by is distinct from old.reviewed_by or new.reviewed_at is distinct from old.reviewed_at then
      raise exception 'Only the marketplace team can change approval, fees or account health';
    end if;
  elsif tg_table_name = 'products' then
    if old.vendor_id is null or old.vendor_id is distinct from my_vendor_id() then return new; end if;
    if coalesce(current_setting('app.seller_action', true), '') = old.id::text then return new; end if;
    if new.vendor_id is distinct from old.vendor_id or new.owner_type is distinct from old.owner_type
       or new.commission_type is distinct from old.commission_type or new.commission_value is distinct from old.commission_value
       or new.cost_override is distinct from old.cost_override
       or new.deal_fee_pct is distinct from old.deal_fee_pct or new.featured_for_resellers is distinct from old.featured_for_resellers
       or new.landed_cost_total is distinct from old.landed_cost_total or new.landed_units is distinct from old.landed_units
       or new.stock_available is distinct from old.stock_available or new.stock_reserved is distinct from old.stock_reserved
       or new.stock_sold is distinct from old.stock_sold then
      raise exception 'Only the marketplace team can change commission, cost or stock';
    end if;
    if new.status not in ('draft', 'submitted') then raise exception 'Vendors can save drafts or send products for review'; end if;
    if old.status not in ('draft', 'submitted', 'rejected') and (new.price is distinct from old.price or new.name is distinct from old.name) then
      raise exception 'Published products can only be changed by the marketplace team';
    end if;
  end if;
  return new;
end $$;

create or replace function public.vendor_set_availability(p_product uuid, p_available boolean) returns void
language plpgsql security definer set search_path = public as $$
declare p products%rowtype;
begin
  select * into p from products where id = p_product;
  if not found then raise exception 'Not found'; end if;
  if not (is_staff() or (p.vendor_id is not null and p.vendor_id = my_vendor_id())) then raise exception 'Not allowed'; end if;
  if p.status not in ('published', 'out_of_stock') then raise exception 'This product is not published yet'; end if;
  perform set_config('app.seller_action', p.id::text, true);
  update products set status = (case when p_available then 'published' else 'out_of_stock' end)::product_status where id = p_product;
  perform set_config('app.seller_action', '', true);
  perform log_audit('product.availability', 'products', p_product, jsonb_build_object('status', p.status),
    jsonb_build_object('status', case when p_available then 'published' else 'out_of_stock' end));
end $$;

create or replace function public.vendor_set_featured(p_product uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v uuid := my_vendor_id(); owner uuid;
begin
  select vendor_id into owner from products where id = p_product;
  if owner is null or (owner is distinct from v and not is_staff()) then raise exception 'Not allowed'; end if;
  if p_on and (select count(*) from products where vendor_id = owner and featured_in_store and id <> p_product) >= 6 then
    raise exception 'You can feature up to six products. Take one off first.';
  end if;
  perform set_config('app.seller_action', p_product::text, true);
  update products set featured_in_store = p_on where id = p_product;
  perform set_config('app.seller_action', '', true);
end $$;

create or replace function public.vendor_set_stock(p_product uuid, p_count integer, p_track boolean default true) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p products%rowtype; diff int;
begin
  select * into p from products where id = p_product for update;
  if not found then raise exception 'No such product'; end if;
  if not (is_staff() or (p.vendor_id is not null and p.vendor_id = my_vendor_id())) then raise exception 'Not your product'; end if;
  if p_count < 0 then raise exception 'Stock cannot be negative'; end if;
  perform set_config('app.seller_action', p.id::text, true);
  update products set tracks_stock = p_track where id = p.id;
  if p_track then
    diff := p_count - greatest(p.stock_available, 0);
    if diff <> 0 then
      perform apply_movement(p.id, 'adjustment', diff,
        case when diff > 0 then 'Seller added stock' else 'Seller corrected the count' end, 'vendor', p.vendor_id);
    end if;
  end if;
  perform set_config('app.seller_action', '', true);
  if not p_track then return jsonb_build_object('tracking', false); end if;
  select * into p from products where id = p.id;
  return jsonb_build_object('tracking', true, 'available', p.stock_available, 'status', p.status);
end $$;

-- The data allowance is paid in 4 parts a month: on the 1st, 8th, 15th and
-- 22nd. A part is due from its day until it is paid, and never before. Parts
-- that ended before the manager started are not owed.
create or replace function public.manager_allowance_state(m managers) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare today date := lusaka_date(now()); last date := least(today, coalesce(lusaka_date(m.ended_at), today));
  mon date := date_trunc('month', m.start_date)::date; due jsonb := '[]'::jsonb; started int; paid int[]; w int; missing int; nxt date;
begin
  if coalesce(m.data_allowance, 0) <= 0 or m.status not in ('active', 'ended') then return jsonb_build_object('due', due, 'next', null); end if;
  while mon <= last loop
    select coalesce(array_agg(coalesce(allowance_week, 0)), '{}') into paid from manager_payments where user_id = m.user_id and allowance_month = mon;
    if m.allowance_weekly then
      select count(*) into started from (values (1, 8), (8, 15), (15, 22), (22, 32)) x(a, b)
       where mon + (x.a - 1) <= last and mon + (x.b - 1) > m.start_date;
      missing := started - cardinality(paid);
      for w in 1..4 loop
        exit when missing <= 0;
        if not (w = any(paid)) then due := due || jsonb_build_array(jsonb_build_object('month', mon, 'week', w)); missing := missing - 1; end if;
      end loop;
    elsif cardinality(paid) = 0 then due := due || jsonb_build_array(jsonb_build_object('month', mon, 'week', null));
    end if;
    mon := (mon + interval '1 month')::date;
  end loop;
  if m.status = 'active' then
    nxt := date_trunc('month', today)::date;
    if m.allowance_weekly then
      select min(d) into nxt from (select nxt + (x.a - 1) as d from (values (1), (8), (15), (22)) x(a) union all select (nxt + interval '1 month')::date) q where d > today;
    else nxt := (nxt + interval '1 month')::date; end if;
  end if;
  return jsonb_build_object('due', due, 'next', nxt);
end $$;
revoke all on function public.manager_allowance_state(managers) from public, anon, authenticated;

create or replace function public.manager_allowance_due() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_founder() then raise exception 'Only Abubakr can see this'; end if;
  return coalesce((select jsonb_agg(manager_allowance_state(m) || jsonb_build_object('user_id', m.user_id, 'name', coalesce(m.typed_name, p.full_name),
      'weekly', m.allowance_weekly, 'amount', case when m.allowance_weekly then round(m.data_allowance / 4, 2) else m.data_allowance end))
    from managers m join profiles p on p.id = m.user_id where m.status in ('active', 'ended')), '[]'::jsonb);
end $$;
revoke all on function public.manager_allowance_due() from public, anon;
grant execute on function public.manager_allowance_due() to authenticated;
notify pgrst, 'reload schema';
