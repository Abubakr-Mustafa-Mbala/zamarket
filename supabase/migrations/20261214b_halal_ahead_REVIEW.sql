-- SQL 74: three halal ways to sell what is not in stock yet (replaces the
-- deposit pre-order, following the Sheikh's ruling):
--   salam   - "Order ahead": full price paid up front, exact description,
--             a definite delivery date, the seller is bound to deliver.
--   wakala  - "We buy it for you": the customer appoints the seller as agent;
--             the item money is held in trust, only the service fee is earned.
--   request - "Request this item": no money, no sale; the seller buys with
--             their own money, then sells normally when it is in stock.

alter table public.products drop constraint if exists products_fulfilment_check;
update public.products set fulfilment = 'request' where fulfilment = 'pre_order';
alter table public.products add constraint products_fulfilment_check
  check (fulfilment in ('in_stock', 'made_to_order', 'service', 'salam', 'wakala', 'request'));

alter table public.products add column if not exists salam_days int;
alter table public.products add column if not exists salam_spec text;
alter table public.products add column if not exists salam_commit boolean not null default false;
alter table public.products add column if not exists wakala_fee numeric(12,2);
alter table public.products drop constraint if exists products_ahead_check;
alter table public.products add constraint products_ahead_check check (
  (fulfilment <> 'salam' or (coalesce(salam_days, 0) between 1 and 365 and length(coalesce(salam_spec, '')) >= 20 and salam_commit and coalesce(offering_type, 'product') <> 'vehicle'))
  and (fulfilment <> 'wakala' or (coalesce(wakala_fee, -1) >= 0 and wakala_fee < price))
);

-- Wakala: the item money is the customer's, held in trust. The seller is paid
-- the item money in full plus the service fee; ZaMarket's percentage comes out
-- of the service fee only.
create or replace function public.wakala_take_home() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.fulfilment = 'wakala' and new.vendor_id is not null and new.wakala_fee is not null then
    new.vendor_price := round(new.price - new.wakala_fee * coalesce(setting_num('marketplace_fee_pct'), 0) / 100, 2);
  end if;
  return new;
end $$;
drop trigger if exists trg_wakala_take_home on public.products;
create trigger trg_wakala_take_home before insert or update of fulfilment, price, wakala_fee on public.products
for each row execute function public.wakala_take_home();

-- What each order line was sold as, kept with the order.
alter table public.order_items add column if not exists sold_as text;
alter table public.order_items add column if not exists salam_days int;
alter table public.order_items add column if not exists salam_spec text;
alter table public.order_items add column if not exists deliver_by date;
alter table public.order_items add column if not exists wakala_fee numeric(12,2);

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
  if p.fulfilment = 'wakala' then new.wakala_fee := round(p.wakala_fee * new.quantity, 2); end if;
  return new;
end $$;
drop trigger if exists trg_order_item_sold_as on public.order_items;
create trigger trg_order_item_sold_as before insert on public.order_items
for each row execute function public.order_item_sold_as();

-- Salam: the contract is concluded when the full price is paid. From that day
-- the delivery date is fixed and shown on the order.
create or replace function public.salam_fix_dates() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    update order_items set deliver_by = lusaka_date(now()) + salam_days
     where order_id = new.id and sold_as = 'salam' and deliver_by is null and salam_days is not null;
  end if;
  return new;
end $$;
drop trigger if exists trg_salam_fix_dates on public.orders;
create trigger trg_salam_fix_dates after update of payment_status on public.orders
for each row execute function public.salam_fix_dates();

-- "Request this item": interest only, no money and no sale.
create table if not exists product_requests (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  vendor_id uuid references vendors(id) on delete set null,
  name text,
  phone text not null,
  quantity int not null default 1 check (quantity between 1 and 99),
  note text,
  status text not null default 'waiting' check (status in ('waiting', 'told', 'closed')),
  told_at timestamptz,
  lead_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists product_requests_product_idx on product_requests (product_id, status);
alter table product_requests enable row level security;
drop policy if exists product_requests_staff on product_requests;
create policy product_requests_staff on product_requests for all using (is_staff()) with check (is_staff());
drop policy if exists product_requests_vendor on product_requests;
create policy product_requests_vendor on product_requests for select using (vendor_id is not null and vendor_id = my_vendor_id());

create or replace function public.request_product(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_product uuid;
  v_phone text := norm_phone(coalesce(payload->>'phone', ''));
  v_name text := nullif(left(trim(coalesce(payload->>'name', '')), 80), '');
  v_qty int := greatest(1, least(99, coalesce(nullif(regexp_replace(coalesce(payload->>'quantity', ''), '[^0-9]', '', 'g'), '')::int, 1)));
  p products; v_lead uuid; n int;
begin
  begin v_product := (payload->>'product_id')::uuid; exception when others then raise exception 'Product not found'; end;
  select * into p from products where id = v_product and status in ('published', 'out_of_stock');
  if not found then raise exception 'Product not found'; end if;
  if length(v_phone) < 10 then raise exception 'Please enter a full WhatsApp number, e.g. 0977 123 456'; end if;
  if exists (select 1 from product_requests where product_id = v_product and phone = v_phone and status = 'waiting') then
    return jsonb_build_object('already', true);
  end if;
  if (select count(*) from product_requests where phone = v_phone and created_at > now() - interval '1 hour') >= 6 then
    raise exception 'We already have your requests. The sellers will tell you when they arrive.';
  end if;
  v_lead := upsert_lead(v_name, v_phone, 'organic', left('Requested: ' || p.name, 240), null, null, p.vendor_id, p.id, null, 'request');
  insert into product_requests (product_id, vendor_id, name, phone, quantity, note, lead_id)
  values (p.id, p.vendor_id, v_name, v_phone, v_qty, nullif(left(payload->>'note', 300), ''), v_lead);
  select count(*) into n from product_requests where product_id = p.id and status = 'waiting';
  return jsonb_build_object('ok', true, 'waiting', n);
end $$;
revoke all on function public.request_product(jsonb) from public;
grant execute on function public.request_product(jsonb) to anon, authenticated;

-- How many people are waiting, for the product page ("12 people asked").
create or replace function public.request_count(p_product uuid)
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from product_requests where product_id = p_product and status = 'waiting';
$$;
grant execute on function public.request_count(uuid) to anon, authenticated;

-- The seller (or the team) marks people as told once the item is in stock.
create or replace function public.mark_requests(p_ids uuid[], p_status text)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_status not in ('waiting', 'told', 'closed') then raise exception 'Bad status'; end if;
  update product_requests r set status = p_status, told_at = case when p_status = 'told' then now() else told_at end
   where r.id = any(p_ids) and (is_staff() or (r.vendor_id is not null and r.vendor_id = my_vendor_id()));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.mark_requests(uuid[], text) from public;
grant execute on function public.mark_requests(uuid[], text) to authenticated;

-- The shop's product list, with the new details at the end.
create or replace view public_products as
select p.id, p.boost_pct, p.boost_until, p.featured_in_store, p.promo_blocked, p.name, p.slug, p.category, p.description, p.benefits, p.faqs, p.images, p.price, p.normal_price,
       p.status, p.stock_available, p.owner_type, v.business_name as vendor_name,
       (select round(avg(product_rating),1) from reviews r where r.product_id = p.id and r.approved) as rating,
       (select count(*) from reviews r where r.product_id = p.id and r.approved) as review_count,
       p.vendor_id, p.fulfilment, p.lead_time_days, p.order_days, p.daily_limit, p.options, p.note_label, p.created_at,
       p.service_location, p.duration_text, p.time_slots, p.slot_capacity, v.slug as vendor_slug,
       p.offering_type, p.sales_model, p.page, p.commission_type, p.commission_value, p.featured_for_resellers,
       p.section_id,
       v.logo_url as vendor_logo, v.location as vendor_location, v.category as vendor_category,
       (select count(*) from product_packages pk where pk.product_id = p.id and pk.active) as package_count,
       p.preorder_deposit, p.preorder_days_min, p.preorder_days_max,
       p.salam_days, p.salam_spec, p.wakala_fee
from products p left join vendors v on v.id = p.vendor_id
where p.status in ('published','out_of_stock') and (p.vendor_id is null or v.status = 'approved')
  and not coalesce(p.lunch_only, false);
alter view public_products set (security_invoker = true);
grant select (salam_days, salam_spec, wakala_fee) on public.products to anon, authenticated;
grant select on public_products to anon, authenticated;

select count(*) filter (where fulfilment = 'request') as on_request, count(*) filter (where fulfilment in ('salam', 'wakala')) as ahead, count(*) as products from products;
