-- Written agreements for "Order ahead" (salam) and "We buy it for you"
-- (wakala). SQL 79.
--
-- Built on the conditions of salam as the Hanbali scholars set them out: an
-- item described exactly in the seller's obligation (not a particular unit),
-- its quantity, a known delivery term and place, the full price received at
-- the contract, delivery even if the supplier fails, the buyer's choice to
-- wait or cancel and take the price back if it cannot be delivered, no
-- penalty for lateness, and no reselling before receipt. Written down, as
-- al-Baqarah 2:282 instructs for a debt to a fixed term.
--
--   1. The seller agrees when they switch a product to Order ahead and tick
--      the promise: the time and who agreed are kept, and changing the
--      description or the days means agreeing again.
--   2. The buyer agrees at checkout: an order with an Order-ahead or a
--      We-buy-it-for-you line cannot be placed without ticking the agreement.
--   3. The contract is made when the full price is received. At that moment
--      the agreement is written with every term, frozen, and emailed to the
--      buyer, the seller and ZaMarket.
-- Safe to run more than once.

alter table public.products add column if not exists salam_signed_at timestamptz;
alter table public.products add column if not exists salam_signed_by uuid;
alter table public.orders add column if not exists terms_agreed_at timestamptz;
alter table public.orders add column if not exists terms_version text;

create or replace function public.salam_seller_signs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.fulfilment = 'salam' and new.salam_commit then
    if tg_op = 'INSERT' or old.salam_commit is distinct from true or old.fulfilment is distinct from 'salam'
       or old.salam_spec is distinct from new.salam_spec or old.salam_days is distinct from new.salam_days
       or new.salam_signed_at is null then
      new.salam_signed_at := now();
      new.salam_signed_by := auth.uid();
    end if;
  elsif new.fulfilment <> 'salam' or not coalesce(new.salam_commit, false) then
    new.salam_signed_at := null;
    new.salam_signed_by := null;
  end if;
  return new;
end $$;
drop trigger if exists trg_salam_seller_signs on public.products;
create trigger trg_salam_seller_signs before insert or update on public.products
for each row execute function public.salam_seller_signs();
update public.products set salam_signed_at = coalesce(salam_signed_at, updated_at, now())
 where fulfilment = 'salam' and salam_commit and salam_signed_at is null;

create table if not exists public.sale_agreements (
  id uuid primary key default gen_random_uuid(),
  ref text unique not null,
  view_key text not null,
  kind text not null check (kind in ('salam', 'wakala')),
  order_id uuid not null references orders(id) on delete cascade,
  order_item_id uuid unique references order_items(id) on delete cascade,
  order_number bigint,
  vendor_id uuid references vendors(id) on delete set null,
  buyer_name text, buyer_phone text, buyer_email text,
  seller_name text,
  item_name text, item_spec text, quantity int,
  price numeric(12,2), item_cost numeric(12,2), service_fee numeric(12,2),
  days int, paid_at timestamptz, deliver_by date, deliver_to text,
  buyer_agreed_at timestamptz, seller_agreed_at timestamptz,
  terms text[] not null,
  terms_version text not null default 'v1',
  created_at timestamptz not null default now()
);
alter table public.sale_agreements enable row level security;
drop policy if exists sale_agreements_staff on public.sale_agreements;
create policy sale_agreements_staff on public.sale_agreements for all using (is_staff()) with check (is_staff());
drop policy if exists sale_agreements_vendor on public.sale_agreements;
create policy sale_agreements_vendor on public.sale_agreements for select using (vendor_id is not null and vendor_id = my_vendor_id());

-- The clauses, in plain words. Written once, when the contract is made, and
-- kept with it, so the agreement never changes afterwards.
create or replace function public.agreement_terms(a sale_agreements) returns text[]
language plpgsql stable set search_path = public as $$
declare
  k text := 'K' || to_char(coalesce(a.price, 0), 'FM999,999,990.00');
  seller text := coalesce(a.seller_name, 'the seller');
  d text := to_char(a.deliver_by, 'FMDD FMMonth YYYY');
  paid text := to_char(a.paid_at at time zone 'Africa/Lusaka', 'FMDD FMMonth YYYY');
begin
  if a.kind = 'salam' then
    return array[
      'What is sold: ' || a.quantity || ' × ' || a.item_name || ', matching exactly this description: ' || coalesce(a.item_spec, '') || '. The seller owes an item of this description, not one particular unit.',
      'Price: ' || k || ', paid in full on ' || paid || '. ZaMarket received it on behalf of ' || seller || ', as the seller''s agent, holds it in trust and passes it to the seller after delivery.',
      'Delivery: by ' || d || ', to ' || coalesce(a.deliver_to, 'the address on the order') || '. Delivery is included in the price.',
      seller || ' must deliver an item matching the description by that date, even if their supplier fails them. Anything different from the description is delivered only if the buyer accepts it.',
      'If it is not delivered by the date, the buyer chooses: to wait, or to cancel all or part of the order and receive back the full price paid for what was not delivered. There is no penalty, interest or extra charge for lateness on either side.',
      'The buyer may not resell the item before receiving it.',
      'Otherwise, the agreement can be cancelled only if both agree, and then the full price is returned.',
      'This agreement was written down as Allah instructs for a debt to a fixed term (al-Baqarah 2:282).'
    ];
  end if;
  return array[
    'The buyer appoints ' || seller || ' as their agent to buy ' || a.quantity || ' × ' || a.item_name || ' for them.',
    'Item money: K' || to_char(coalesce(a.item_cost, 0), 'FM999,999,990.00') || ', paid on ' || paid || '. It belongs to the buyer, is held in trust and is used only to buy the item.',
    'Service fee: K' || to_char(coalesce(a.service_fee, 0), 'FM999,999,990.00') || ', agreed in advance, for buying the item and bringing it to ' || coalesce(a.deliver_to, 'the buyer') || '. ' || seller || ' shares it with ZaMarket as agreed between them.',
    'The buyer is shown the supplier''s receipt. If the item costs less than the item money, the difference is returned to the buyer.',
    'If the item costs more, the agent asks the buyer first: the buyer either pays the difference or receives all their money back. Nothing more is ever charged without the buyer''s consent.',
    'Until the item is bought, the buyer may cancel and receive all their money back.',
    'This agreement was written down so that both sides know their rights (al-Baqarah 2:282).'
  ];
end $$;

-- The buyer's agreement travels with the order. place_order marks it from the
-- checkout's tick box; a line that needs it is refused without it.
do $$
declare
  d text := pg_get_functiondef('public.place_order(jsonb)'::regprocedure);
  a text := E'perform set_config(''zm.order_fn'', ''on'', true);';
  b text := E'perform set_config(''zm.order_fn'', ''on'', true);\n  perform set_config(''zm.terms_agreed'', case when coalesce((payload->>''terms_agreed'')::boolean, false) then ''v1'' else '''' end, true);';
begin
  if strpos(d, 'zm.terms_agreed') > 0 then return; end if;
  if strpos(d, a) = 0 then raise exception 'place_order anchor not found'; end if;
  execute replace(d, a, b);
end $$;

create or replace function public.order_item_sold_as() returns trigger
language plpgsql security definer set search_path = public as $$
declare p products; v text := coalesce(current_setting('zm.terms_agreed', true), '');
begin
  select * into p from products where id = new.product_id;
  if p.fulfilment = 'request' then
    raise exception '% is not in stock yet. Use "Request this item" on its page and the seller will tell you when it arrives.', p.name;
  end if;
  if p.fulfilment in ('salam', 'wakala') then
    if v = '' and not is_staff() then
      raise exception 'Please read and tick the agreement for % before ordering.', p.name;
    end if;
    update orders set terms_agreed_at = coalesce(terms_agreed_at, now()), terms_version = coalesce(nullif(v, ''), 'staff')
     where id = new.order_id;
  end if;
  new.sold_as := p.fulfilment;
  if p.fulfilment = 'salam' then new.salam_days := p.salam_days; new.salam_spec := p.salam_spec; end if;
  if p.fulfilment = 'wakala' then
    new.wakala_fee := round(p.wakala_fee * new.quantity, 2);
    new.wakala_cost := round(p.wakala_cost * new.quantity, 2);
  end if;
  return new;
end $$;

-- When the full price arrives: fix the delivery date, write the agreement,
-- and email it to the buyer, the seller and ZaMarket.
create or replace function public.salam_fix_dates() returns trigger
language plpgsql security definer set search_path = public as $$
declare it record; a sale_agreements; c customers; v vendors; seller text; subj text; body text; link text;
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    update order_items set deliver_by = lusaka_date(now()) + salam_days
     where order_id = new.id and sold_as = 'salam' and deliver_by is null and salam_days is not null;
    select * into c from customers where id = new.customer_id;
    for it in select oi.*, p.name as pname, p.salam_signed_at, p.owner_type
                from order_items oi join products p on p.id = oi.product_id
               where oi.order_id = new.id and oi.sold_as in ('salam', 'wakala')
                 and not exists (select 1 from sale_agreements s where s.order_item_id = oi.id) loop
      v := null;
      if it.vendor_id is not null then select * into v from vendors where id = it.vendor_id; end if;
      seller := coalesce(v.business_name, 'ZaMarket');
      a := null;
      a.ref := 'AG' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
      a.view_key := substr(md5(random()::text || clock_timestamp()::text || it.id::text), 1, 20);
      a.kind := it.sold_as; a.order_id := new.id; a.order_item_id := it.id; a.order_number := new.order_number;
      a.vendor_id := it.vendor_id; a.buyer_name := c.full_name; a.buyer_phone := c.phone; a.buyer_email := c.email;
      a.seller_name := seller; a.item_name := it.pname; a.item_spec := it.salam_spec; a.quantity := it.quantity;
      a.price := it.line_total; a.item_cost := it.wakala_cost; a.service_fee := it.wakala_fee;
      a.days := it.salam_days; a.paid_at := now(); a.deliver_by := it.deliver_by;
      a.deliver_to := nullif(concat_ws(', ', nullif(new.area, ''), (select name from districts where id = new.district_id)), '');
      a.buyer_agreed_at := new.terms_agreed_at;
      a.seller_agreed_at := case when it.sold_as = 'salam' then it.salam_signed_at else new.terms_agreed_at end;
      a.terms := agreement_terms(a);
      insert into sale_agreements (ref, view_key, kind, order_id, order_item_id, order_number, vendor_id, buyer_name, buyer_phone, buyer_email,
        seller_name, item_name, item_spec, quantity, price, item_cost, service_fee, days, paid_at, deliver_by, deliver_to,
        buyer_agreed_at, seller_agreed_at, terms, terms_version)
      values (a.ref, a.view_key, a.kind, a.order_id, a.order_item_id, a.order_number, a.vendor_id, a.buyer_name, a.buyer_phone, a.buyer_email,
        a.seller_name, a.item_name, a.item_spec, a.quantity, a.price, a.item_cost, a.service_fee, a.days, a.paid_at, a.deliver_by, a.deliver_to,
        a.buyer_agreed_at, a.seller_agreed_at, a.terms, 'v1');
      link := 'https://zamarket.shop/agreement/' || a.ref || '?k=' || a.view_key;
      subj := case when a.kind = 'salam' then 'Your Order ahead agreement ' else 'Your We-buy-it-for-you agreement ' end || a.ref || ' · ZaMarket order ' || a.order_number;
      body := 'Hi' || coalesce(' ' || split_part(trim(a.buyer_name), ' ', 1), '') || ',' || E'\n\n'
        || 'Thank you. Your payment is received, so your agreement is now in force. Here it is, in writing, for you to keep.' || E'\n\n'
        || 'Agreement ' || a.ref || E'\n' || 'Buyer: ' || coalesce(a.buyer_name, '') || E'\n' || 'Seller: ' || seller || E'\n'
        || case when a.kind = 'salam' then 'Deliver by: ' || to_char(a.deliver_by, 'FMDD FMMonth YYYY') || E'\n' else '' end || E'\n'
        || (select string_agg(n || '. ' || t, E'\n\n') from unnest(a.terms) with ordinality as x(t, n)) || E'\n\n'
        || 'Both sides agreed: ' || seller || coalesce(' on ' || to_char(a.seller_agreed_at at time zone 'Africa/Lusaka', 'FMDD FMMonth YYYY'), '')
        || ', and you at checkout' || coalesce(' on ' || to_char(a.buyer_agreed_at at time zone 'Africa/Lusaka', 'FMDD FMMonth YYYY'), '') || '.' || E'\n\n'
        || 'Questions? Reply to this email or WhatsApp 096 189 0260.' || E'\n\n' || 'ZaMarket';
      if a.buyer_email is not null then perform queue_email(a.buyer_email, 'agreement', subj, body, link); end if;
      if v.email is not null then perform queue_email(v.email, 'agreement', 'Copy: ' || subj, body, link); end if;
      perform queue_email('hello@zamarket.shop', 'agreement', 'Copy: ' || subj, body, link);
    end loop;
  end if;
  return new;
end $$;

-- Anyone with the agreement's link can read it; nothing else is exposed.
create or replace function public.get_agreement(p_ref text, p_key text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ref', ref, 'kind', kind, 'order_number', order_number, 'buyer_name', buyer_name, 'seller_name', seller_name,
    'item_name', item_name, 'item_spec', item_spec, 'quantity', quantity, 'price', price, 'item_cost', item_cost, 'service_fee', service_fee,
    'days', days, 'paid_at', paid_at, 'deliver_by', deliver_by, 'deliver_to', deliver_to, 'buyer_agreed_at', buyer_agreed_at,
    'seller_agreed_at', seller_agreed_at, 'terms', to_jsonb(terms), 'created_at', created_at)
    from sale_agreements where ref = upper(trim(p_ref)) and view_key = p_key;
$$;
grant execute on function public.get_agreement(text, text) to anon, authenticated;

create or replace function reserved_slug(p text) returns boolean
language sql immutable as $$
  select p = any (array['admin','sell','vendor','vendors','login','logout','account','apply','cart','checkout','order','orders','review','reviews',
    'search','sellers','store','stores','p','r','go','free','invite','rate','about','how-it-works','protection','saved','blog','journal','categories','v','a','api','help','about','terms','privacy','contact','zamarket','deals','marketing','settings','assets','static',
    'questions','ask','motors','lunch','giveaways','find','cars','buy','grow','affiliates','agreement','agreements']);
$$;

select (select count(*) from products where fulfilment = 'salam') as salam_products,
       to_regclass('public.sale_agreements') is not null as agreements_ready,
       pg_get_functiondef('public.place_order(jsonb)'::regprocedure) like '%zm.terms_agreed%' as checkout_agreement_ready;
