-- "We buy it for you" (wakala) that pays its way. SQL 75.
--
-- The agent's fee is the only earning on a wakala sale: the item money is the
-- customer's, held in trust. So ZaMarket's share, the affiliate's room and the
-- delivery all come out of the fee, never the item money:
--   · a seller types the item cost and the fee THEY keep; the service fee the
--     customer pays is grossed up like any other seller price, but with
--     ZaMarket's wakala share (30%, a setting) in place of the 10% marketplace
--     fee, plus the affiliate room and the delivery fund, rounded up. ZaMarket
--     holds the money in trust, takes payment, delivers and answers the
--     customer, so it takes a larger part of the only earning there is;
--   · ZaMarket's own wakala items: the fee is typed directly and kept whole;
--   · every service fee has a floor (a share of the item cost, and a minimum
--     in kwacha), both adjustable in settings;
--   · an affiliate's commission on a wakala item is worked out on the fee and
--     never more than the affiliate room in it;
--   · seller terms changing later can no longer overwrite a wakala price.
-- Safe to run more than once.

insert into public.settings (key, value, description) values
  ('wakala_min_fee', '20', 'Smallest service fee on a "We buy it for you" item (K)'),
  ('wakala_min_fee_pct', '10', 'Smallest service fee on a "We buy it for you" item, as a share of the item cost (%)'),
  ('wakala_share_pct', '30', 'ZaMarket''s share of the service fee on a seller''s "We buy it for you" item (%), before the affiliate room')
on conflict (key) do nothing;

alter table public.products add column if not exists wakala_cost numeric(12,2);
update public.products set wakala_cost = price - coalesce(wakala_fee, 0)
 where fulfilment = 'wakala' and wakala_cost is null and price is not null;
alter table public.order_items add column if not exists wakala_cost numeric(12,2);

alter table public.products drop constraint if exists products_ahead_check;
alter table public.products add constraint products_ahead_check check (
  (fulfilment <> 'salam' or (coalesce(salam_days, 0) between 1 and 365 and length(coalesce(salam_spec, '')) >= 20 and salam_commit and coalesce(offering_type, 'product') <> 'vehicle'))
  and (fulfilment <> 'wakala' or (coalesce(wakala_cost, 0) > 0 and coalesce(wakala_fee, -1) >= 0))
);

-- The smallest service fee allowed for an item of this cost.
create or replace function public.wakala_min_fee(p_cost numeric) returns numeric
language sql stable set search_path = public as $$
  select ceil(greatest(coalesce(setting_num('wakala_min_fee'), 0),
                       coalesce(p_cost, 0) * coalesce(setting_num('wakala_min_fee_pct'), 0) / 100)
              / greatest(coalesce(setting_num('price_rounding'), 1), 0.01))
         * greatest(coalesce(setting_num('price_rounding'), 1), 0.01);
$$;
grant execute on function public.wakala_min_fee(numeric) to anon, authenticated;

-- The service fee a customer pays when a seller keeps p_take of it.
create or replace function public.wakala_fee_for(p_cost numeric, p_take numeric, p_vendor uuid) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare t jsonb := vendor_terms(p_vendor); kept numeric; step numeric;
begin
  if coalesce(p_take, 0) <= 0 then return 0; end if;
  kept := least(greatest((coalesce(setting_num('wakala_share_pct'), (t->>'fee_pct')::numeric, setting_num('marketplace_fee_pct'))
                        + coalesce((t->>'allowance_pct')::numeric, setting_num('commission_allowance_pct'))) / 100.0, 0), 0.9);
  step := greatest(coalesce(setting_num('price_rounding'), 1), 0.01);
  return greatest(ceil((p_take / (1 - kept) + delivery_fund_for(coalesce(p_cost, 0) + p_take)) / step) * step, p_take);
end $$;
grant execute on function public.wakala_fee_for(numeric, numeric, uuid) to authenticated;

-- What a seller sees as they type: the fee the customer pays, where it goes,
-- and the smallest fee allowed. ZaMarket's own items show the floor only.
create or replace function public.wakala_preview(p_cost numeric, p_take numeric, p_vendor uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v uuid := coalesce(p_vendor, my_vendor_id()); t jsonb; fee numeric; fund numeric; allow numeric; floor_fee numeric;
begin
  floor_fee := wakala_min_fee(p_cost);
  if v is null then return jsonb_build_object('minimum', floor_fee); end if;
  t := vendor_terms(v);
  fee := wakala_fee_for(p_cost, p_take, v);
  fund := case when coalesce(p_take, 0) > 0 then delivery_fund_for(coalesce(p_cost, 0) + p_take) else 0 end;
  allow := round(fee * coalesce((t->>'allowance_pct')::numeric, 0) / 100, 2);
  return jsonb_build_object(
    'cost', round(coalesce(p_cost, 0), 2), 'take', round(coalesce(p_take, 0), 2),
    'fee', fee, 'price', round(coalesce(p_cost, 0) + fee, 2),
    'share', round(greatest(fee - coalesce(p_take, 0) - fund, 0), 2),
    'fund', fund, 'affiliate_room', allow,
    'receives', round(coalesce(p_cost, 0) + coalesce(p_take, 0), 2),
    'minimum', floor_fee, 'below_minimum', fee < floor_fee);
end $$;
grant execute on function public.wakala_preview(numeric, numeric, uuid) to authenticated;

-- One place sets every shelf price. Wakala first, then the usual seller rule.
create or replace function public.sync_shelf_price() returns trigger
language plpgsql security definer set search_path = public as $$
declare t jsonb; floor_fee numeric;
begin
  if new.fulfilment = 'wakala' then
    if coalesce(new.wakala_cost, 0) <= 0 then raise exception 'Enter what the item costs from the supplier.'; end if;
    if new.owner_type = 'vendor' and new.vendor_id is not null then
      if coalesce(new.vendor_price, 0) - new.wakala_cost <= 0 then raise exception 'Enter the fee you keep for buying it.'; end if;
      new.wakala_fee := wakala_fee_for(new.wakala_cost, new.vendor_price - new.wakala_cost, new.vendor_id);
    end if;
    floor_fee := wakala_min_fee(new.wakala_cost);
    if coalesce(new.wakala_fee, 0) < floor_fee then
      raise exception 'The service fee is K% but must be at least K% for an item costing K%. Raise the fee.',
        coalesce(new.wakala_fee, 0), floor_fee, new.wakala_cost;
    end if;
    new.price := new.wakala_cost + new.wakala_fee;
    new.normal_price := null;
    return new;
  end if;

  if setting_text('pricing_mode') <> 'vendor_take_home' then return new; end if;
  if new.owner_type <> 'vendor' or new.vendor_id is null then return new; end if;
  if new.vendor_price is null or new.vendor_price <= 0 then return new; end if;
  t := vendor_terms(new.vendor_id);
  new.price := shelf_price(new.vendor_price, (t->>'fee_pct')::numeric, (t->>'allowance_pct')::numeric);
  if new.normal_price is not null and new.normal_price <= new.price then
    new.normal_price := null;
  end if;
  return new;
end $$;
drop trigger if exists trg_shelf_price on public.products;
create trigger trg_shelf_price before insert or update of vendor_price, vendor_id, owner_type, fulfilment, wakala_cost, wakala_fee
  on public.products for each row execute function public.sync_shelf_price();
drop trigger if exists trg_wakala_take_home on public.products;
drop function if exists public.wakala_take_home();

-- An affiliate on a wakala item is paid from the fee, up to the room in it.
create or replace function public.commission_for(p_product products, p_unit_price numeric, p_qty int) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare
  boosted boolean := p_product.boost_pct is not null and coalesce(p_product.boost_until, now()) > now();
  wak boolean := p_product.fulfilment = 'wakala';
  u numeric := case when p_product.fulfilment = 'wakala' then coalesce(p_product.wakala_fee, 0) else p_unit_price end;
  c numeric;
begin
  if boosted then c := round(u * p_qty * p_product.boost_pct / 100, 2);
  elsif p_product.commission_type = 'flat' then c := coalesce(p_product.commission_value, 0) * p_qty;
  elsif p_product.commission_type = 'pct' then c := round(u * p_qty * coalesce(p_product.commission_value, 0) / 100, 2);
  else c := round(u * p_qty * setting_num('default_commission_pct') / 100, 2);
  end if;
  if wak then
    c := least(c, round(u * p_qty * coalesce(
      (select commission_allowance_override from vendors where id = p_product.vendor_id),
      setting_num('commission_allowance_pct')) / 100, 2));
  end if;
  return c;
end $$;

create or replace function public.order_item_sold_as() returns trigger
language plpgsql security definer set search_path = public as $$
declare p products;
begin
  select * into p from products where id = new.product_id;
  if p.fulfilment = 'request' then
    raise exception '% is not in stock yet. Use "Request this item" on its page and the seller will tell you when it arrives.', p.name;
  end if;
  new.sold_as := p.fulfilment;
  if p.fulfilment = 'salam' then new.salam_days := p.salam_days; new.salam_spec := p.salam_spec; end if;
  if p.fulfilment = 'wakala' then
    new.wakala_fee := round(p.wakala_fee * new.quantity, 2);
    new.wakala_cost := round(p.wakala_cost * new.quantity, 2);
  end if;
  return new;
end $$;

create or replace function public.delivery_fund_summary(p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  d_from date := coalesce(p_from, date_trunc('month', lusaka_date(now()))::date);
  d_to date := coalesce(p_to, lusaka_date(now()));
  take_unclaimed boolean := setting_text('delivery_fund_takes_unclaimed') = 'true';
  assumed numeric := coalesce(setting_num('assumed_delivery_cost'), 0);
  period jsonb; ever jsonb;
begin
  if not is_staff() then raise exception 'Staff only'; end if;

  with done as (
    select o.id, o.collection, lusaka_date(o.completed_at) as day
      from orders o
     where o.status = 'completed' and o.completed_at is not null
  ),
  spent as (
    -- A trip that was paid for counts even if the order later fell through.
    select o.id, lusaka_date(coalesce(d.delivered_at, o.completed_at, o.created_at)) as day,
           (d.delivery_cost + d.fuel_cost) as cost
      from deliveries d join orders o on o.id = d.order_id
     where d.delivery_cost + d.fuel_cost > 0
  ),
  unpriced as (
    select dn.id, dn.day from done dn
     where not dn.collection
       and not exists (select 1 from spent s where s.id = dn.id)
  ),
  ins as (
    select dn.day,
           coalesce(sum(oi.delivery_fund), 0) as from_sales,
           coalesce(sum(case
             when take_unclaimed and coalesce(oi.vendor_take, 0) > 0
                  and not exists (select 1 from commissions c where c.order_id = dn.id and c.status not in ('rejected', 'reversed'))
             then round((case when oi.sold_as = 'wakala' then coalesce(oi.wakala_fee, 0) else oi.unit_price * oi.quantity end) * coalesce((vendor_terms(oi.vendor_id)->>'allowance_pct')::numeric, 0) / 100, 2)
             else 0 end), 0) as from_unclaimed
      from done dn join order_items oi on oi.order_id = dn.id
     group by dn.day
  ),
  agg as (
    select
      (select coalesce(sum(from_sales), 0) from ins where day between d_from and d_to) as p_sales,
      (select coalesce(sum(from_unclaimed), 0) from ins where day between d_from and d_to) as p_unclaimed,
      (select coalesce(sum(cost), 0) from spent where day between d_from and d_to) as p_trips,
      (select count(*) from spent where day between d_from and d_to) as p_trip_count,
      (select count(*) from unpriced where day between d_from and d_to) as p_unpriced,
      (select coalesce(sum(amount), 0) from delivery_fund_adjustments where lusaka_date(created_at) between d_from and d_to) as p_adjust,
      (select count(*) from done where day between d_from and d_to) as p_orders,
      (select count(*) from done where day between d_from and d_to and not collection) as p_delivered,
      (select coalesce(sum(from_sales + from_unclaimed), 0) from ins) as e_in,
      (select coalesce(sum(cost), 0) from spent) as e_out,
      (select count(*) from unpriced) as e_unpriced,
      (select coalesce(sum(amount), 0) from delivery_fund_adjustments) as e_adjust
  )
  select jsonb_build_object(
      'from', d_from, 'to', d_to,
      'in_sales', round(p_sales, 2),
      'in_unclaimed', round(p_unclaimed, 2),
      'adjustments', round(p_adjust, 2),
      'out_trips', round(p_trips, 2),
      'trips_recorded', p_trip_count,
      'trips_unrecorded', p_unpriced,
      'unrecorded_estimate', round(p_unpriced * assumed, 2),
      'orders_completed', p_orders,
      'orders_delivered', p_delivered,
      'net', round(p_sales + p_unclaimed + p_adjust - p_trips - p_unpriced * assumed, 2),
      'avg_in_per_delivery', case when p_delivered > 0 then round((p_sales + p_unclaimed) / p_delivered, 2) end,
      'avg_cost_per_trip', case when p_trip_count > 0 then round(p_trips / p_trip_count, 2) end),
    jsonb_build_object(
      'balance', round(e_in + e_adjust - e_out - e_unpriced * assumed, 2),
      'unrecorded', e_unpriced)
    into period, ever
    from agg;

  return period || jsonb_build_object('all_time', ever, 'settings', jsonb_build_object(
    'pct', setting_num('delivery_fund_pct'), 'min', setting_num('delivery_fund_min'),
    'max', setting_num('delivery_fund_max'), 'takes_unclaimed', take_unclaimed,
    'free_delivery', setting_text('delivery_included') = 'true', 'assumed_cost', assumed));
end $$;
revoke all on function public.delivery_fund_summary(date, date) from public, anon;
grant execute on function public.delivery_fund_summary(date, date) to authenticated;

update public.products set wakala_cost = wakala_cost where fulfilment = 'wakala';

select (select count(*) from products where fulfilment = 'wakala') as wakala_items,
       wakala_min_fee(500) as min_fee_on_k500,
       (select wakala_fee_for(500, 50, (select id from vendors where status = 'approved' limit 1))) as fee_if_seller_keeps_k50;
