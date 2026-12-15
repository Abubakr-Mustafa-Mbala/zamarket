-- Receipts, agreements and payout statements as emailed PDF documents;
-- trusted sellers only for Order ahead and We buy it for you; the seller paid
-- their share at once; ZaMarket's free guarantee. SQL 80. Needs SQL 79.
--
-- What changes:
--   1. Only sellers ZaMarket has approved for it (vendors.ahead_allowed) can
--      list items as Order ahead (salam) or We buy it for you (wakala).
--      Switching a seller off moves their such items to On request.
--   2. The seller agrees to We buy it for you too, and the agreement names the
--      person who agreed for the shop.
--   3. When the full price is received, the seller's share of those lines is
--      ready to pay at once (ZaMarket keeps its share), so they can buy the
--      stock. The usual end-of-order settlement skips lines already settled.
--   4. The agreement says what ZaMarket does: receives the payment for the
--      seller and keeps its agreed share; oversees the agreement, collects the
--      item, checks it matches the description and delivers it itself, with
--      delivery included in the price; and ZaMarket guarantees the buyer's refund
--      free of charge (a guarantee may never be paid for), recovering from the
--      seller only what it refunded.
--   5. Every paid order gets a numbered receipt. The buyer receives one email
--      with the receipt and the agreements attached as PDFs; the seller gets a
--      copy of their agreement; ZaMarket gets copies of all.
--   6. Paying a seller or an affiliate goes through pay_out(): it records the
--      method and reference, writes a numbered payout statement, and emails it
--      as a PDF. Every document is kept.
-- Safe to run more than once.

alter table public.vendors add column if not exists ahead_allowed boolean not null default false;
alter table public.settlements add column if not exists order_item_id uuid;
alter table public.settlements add column if not exists early boolean not null default false;
alter table public.sale_agreements add column if not exists seller_signer text;
alter table public.email_outbox add column if not exists attach jsonb;
insert into public.settings (key, value, description) values
  ('ahead_guarantee', 'true', 'ZaMarket guarantees the buyer''s refund on Order ahead and We-buy-it-for-you agreements, free of charge')
on conflict (key) do nothing;

-- 1. Trusted sellers only.
create or replace function public.ahead_gate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.fulfilment in ('salam', 'wakala') and new.vendor_id is not null
     and (tg_op = 'INSERT' or old.fulfilment is distinct from new.fulfilment or old.vendor_id is distinct from new.vendor_id)
     and not coalesce((select ahead_allowed from vendors where id = new.vendor_id), false) then
    raise exception 'Order ahead and We buy it for you are for sellers ZaMarket has approved for them. Ask ZaMarket to switch it on for your shop.';
  end if;
  return new;
end $$;
drop trigger if exists trg_ahead_gate on public.products;
create trigger trg_ahead_gate before insert or update of fulfilment, vendor_id on public.products
for each row execute function public.ahead_gate();

create or replace function public.ahead_revoked() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.ahead_allowed and not new.ahead_allowed then
    update products set fulfilment = 'request' where vendor_id = new.id and fulfilment in ('salam', 'wakala');
  end if;
  return new;
end $$;
-- Only a founder decides who is trusted: a seller can never switch it on for
-- themselves, and a new application always starts untrusted.
create or replace function public.ahead_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or is_founder() then return new; end if;
  if tg_op = 'INSERT' then new.ahead_allowed := false; return new; end if;
  if new.ahead_allowed is distinct from old.ahead_allowed then
    raise exception 'Only a ZaMarket founder can change who sells Order ahead and We buy it for you';
  end if;
  return new;
end $$;
drop trigger if exists trg_ahead_guard on public.vendors;
create trigger trg_ahead_guard before insert or update of ahead_allowed on public.vendors
for each row execute function public.ahead_guard();

drop trigger if exists trg_ahead_revoked on public.vendors;
create trigger trg_ahead_revoked after update of ahead_allowed on public.vendors
for each row execute function public.ahead_revoked();

-- 2. The seller agrees to We buy it for you as well.
create or replace function public.salam_seller_signs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.fulfilment = 'salam' and new.salam_commit) or new.fulfilment = 'wakala' then
    if tg_op = 'INSERT' or old.fulfilment is distinct from new.fulfilment or new.salam_signed_at is null
       or (new.fulfilment = 'salam' and (old.salam_commit is distinct from true or old.salam_spec is distinct from new.salam_spec or old.salam_days is distinct from new.salam_days))
       or (new.fulfilment = 'wakala' and (old.wakala_cost is distinct from new.wakala_cost or old.vendor_price is distinct from new.vendor_price or old.wakala_fee is distinct from new.wakala_fee)) then
      new.salam_signed_at := now();
      new.salam_signed_by := auth.uid();
    end if;
  else
    new.salam_signed_at := null;
    new.salam_signed_by := null;
  end if;
  return new;
end $$;

-- 3. Lines settled at payment are skipped at the end of the order.
do $$
declare
  d text := pg_get_functiondef('public.set_order_status(uuid, order_status, text)'::regprocedure);
  a text := 'if it.vendor_id is not null then';
  b text := 'if it.vendor_id is not null and not exists (select 1 from settlements x where x.order_item_id = it.id) then';
begin
  if strpos(d, b) > 0 then return; end if;
  if strpos(d, a) = 0 then raise exception 'set_order_status anchor not found'; end if;
  execute replace(d, a, b);
end $$;

-- 4. The clauses, version 2.
create or replace function public.agreement_terms(a sale_agreements) returns text[]
language plpgsql stable set search_path = public as $$
declare
  k text := 'K' || to_char(coalesce(a.price, 0), 'FM999,999,990.00');
  seller text := coalesce(a.seller_name, 'the seller');
  d text := to_char(a.deliver_by, 'FMDD FMMonth YYYY');
  paid text := to_char(a.paid_at at time zone 'Africa/Lusaka', 'FMDD FMMonth YYYY');
  guarantee boolean := coalesce(setting_text('ahead_guarantee'), 'true') = 'true';
  r text[];
begin
  if a.kind = 'salam' then
    r := array[
      'What is sold: ' || a.quantity || ' × ' || a.item_name || ', matching exactly this description: ' || coalesce(a.item_spec, '') || '. The seller owes an item of this description, not one particular unit.',
      'Price: ' || k || ', paid in full on ' || paid || ', when this agreement was made. ZaMarket, the marketplace, received it for ' || seller || ' and kept its agreed share for its services; the rest was passed to the seller.',
      'ZaMarket delivers the item to ' || coalesce(a.deliver_to, 'the address on the order') || ' by ' || d || ', and oversees this agreement until then: it stays in contact with ' || seller || ', collects the item from them, and checks that it matches the description before delivering it. Delivery is included in the price; nothing more is charged for it.',
      seller || ' must have an item matching the description ready for ZaMarket in time for that date, even if their supplier fails them. An item that does not match is not delivered unless the buyer accepts it.',
      'If it is not delivered by the date, the buyer chooses: to wait, or to cancel all or part of the order and receive back the full price paid for what was not delivered. There is no penalty, interest or extra charge for lateness on either side.'
    ];
    if guarantee then
      r := r || ('ZaMarket guarantees this refund to the buyer, free of charge: it takes nothing for the guarantee, and recovers from ' || seller || ' only the amount it refunded.');
    end if;
    return r || array[
      'The buyer may not resell the item before receiving it. Otherwise, the agreement can be cancelled only if both agree, and then the full price is returned.',
      'This agreement was written down as Allah instructs for a debt to a fixed term (al-Baqarah 2:282). It cannot be changed after it was made.'
    ];
  end if;
  r := array[
    'The buyer appoints ' || seller || ' as their agent to buy ' || a.quantity || ' × ' || a.item_name || ' for them.',
    'Item money: K' || to_char(coalesce(a.item_cost, 0), 'FM999,999,990.00') || ', paid on ' || paid || '. It belongs to the buyer and is used only to buy the item. ZaMarket received it with the fee for ' || seller || '.',
    'Service fee: K' || to_char(coalesce(a.service_fee, 0), 'FM999,999,990.00') || ', agreed in advance, for buying the item and bringing it to ' || coalesce(a.deliver_to, 'the buyer') || '. ' || seller || ' shares it with ZaMarket as agreed between them.',
    'The buyer is shown the supplier''s receipt. If the item costs less than the item money, the difference is returned to the buyer.',
    'If the item costs more, the agent asks the buyer first: the buyer either pays the difference or receives all their money back. Nothing more is ever charged without the buyer''s consent.',
    'ZaMarket collects the item from ' || seller || ', checks it is the item the buyer asked for, and delivers it to the buyer. Delivery is included in the fee; nothing more is charged for it.',
    'Until the item is bought, the buyer may cancel and receive all their money back.'
  ];
  if guarantee then
    r := r || ('If money is owed back to the buyer and the agent does not pay it, ZaMarket refunds the buyer itself, free of charge, and recovers from ' || seller || ' only the amount it refunded.');
  end if;
  return r || array['This agreement was written down so that both sides know their rights (al-Baqarah 2:282). It cannot be changed after it was made.'];
end $$;

-- 5. Receipts.
create table if not exists public.receipts (
  id uuid primary key default gen_random_uuid(),
  number text unique not null,
  order_id uuid unique not null references orders(id) on delete cascade,
  amount numeric(12,2),
  method text, reference text,
  issued_at timestamptz not null default now()
);
alter table public.receipts enable row level security;
drop policy if exists receipts_staff on public.receipts;
create policy receipts_staff on public.receipts for all using (is_staff()) with check (is_staff());

-- Everything that happens when an order's full price arrives.
create or replace function public.salam_fix_dates() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  it record; a sale_agreements; c customers; v vendors; seller text; signer text;
  pay record; rc receipts; att jsonb := '[]'::jsonb; vend_net numeric; gross numeric; comm numeric; allowance numeric;
  first text;
begin
  if not (new.payment_status = 'paid' and old.payment_status is distinct from 'paid') then return new; end if;

  update order_items set deliver_by = lusaka_date(now()) + salam_days
   where order_id = new.id and sold_as = 'salam' and deliver_by is null and salam_days is not null;
  select * into c from customers where id = new.customer_id;
  first := nullif(split_part(trim(coalesce(c.full_name, '')), ' ', 1), '');

  for it in select oi.*, p.name as pname, p.salam_signed_at, p.salam_signed_by, p.owner_type
              from order_items oi join products p on p.id = oi.product_id
             where oi.order_id = new.id and oi.sold_as in ('salam', 'wakala') loop
    v := null;
    if it.vendor_id is not null then select * into v from vendors where id = it.vendor_id; end if;
    seller := coalesce(v.business_name, 'ZaMarket');
    signer := (select full_name from profiles where id = it.salam_signed_by);

    if not exists (select 1 from sale_agreements s where s.order_item_id = it.id) then
      a := null;
      a.ref := 'AG' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
      a.view_key := substr(md5(random()::text || clock_timestamp()::text || it.id::text), 1, 20);
      a.kind := it.sold_as; a.order_id := new.id; a.order_item_id := it.id; a.order_number := new.order_number;
      a.vendor_id := it.vendor_id; a.buyer_name := c.full_name; a.buyer_phone := c.phone; a.buyer_email := c.email;
      a.seller_name := seller; a.item_name := it.pname; a.item_spec := it.salam_spec; a.quantity := it.quantity;
      a.price := it.line_total; a.item_cost := it.wakala_cost; a.service_fee := it.wakala_fee;
      a.days := it.salam_days; a.paid_at := now();
      a.deliver_by := (select deliver_by from order_items where id = it.id);
      a.deliver_to := nullif(concat_ws(', ', nullif(new.area, ''), (select name from districts where id = new.district_id)), '');
      a.buyer_agreed_at := new.terms_agreed_at;
      a.seller_agreed_at := coalesce(it.salam_signed_at, new.terms_agreed_at);
      a.terms := agreement_terms(a);
      insert into sale_agreements (ref, view_key, kind, order_id, order_item_id, order_number, vendor_id, buyer_name, buyer_phone, buyer_email,
        seller_name, seller_signer, item_name, item_spec, quantity, price, item_cost, service_fee, days, paid_at, deliver_by, deliver_to,
        buyer_agreed_at, seller_agreed_at, terms, terms_version)
      values (a.ref, a.view_key, a.kind, a.order_id, a.order_item_id, a.order_number, a.vendor_id, a.buyer_name, a.buyer_phone, a.buyer_email,
        a.seller_name, signer, a.item_name, a.item_spec, a.quantity, a.price, a.item_cost, a.service_fee, a.days, a.paid_at, a.deliver_by, a.deliver_to,
        a.buyer_agreed_at, a.seller_agreed_at, a.terms, 'v2')
      returning * into a;
      if v.email is not null then
        perform queue_email(v.email, 'agreement', 'Agreement ' || a.ref || ' · order ' || new.order_number || ' · ' || a.item_name,
          'Hi' || coalesce(' ' || nullif(split_part(trim(coalesce(v.owner_name, '')), ' ', 1), ''), '') || E',\n\nThe buyer has paid in full, so this agreement is now in force. Your copy is attached as a PDF.'
          || case when a.kind = 'salam' then E'\n\nDeliver by: ' || to_char(a.deliver_by, 'FMDD FMMonth YYYY') || '. ZaMarket will contact you to collect the item and check it matches the description.' else E'\n\nBuy the item for the buyer, keep the supplier''s receipt and send it to ZaMarket.' end
          || E'\n\nZaMarket', '/vendor/orders');
        update email_outbox set attach = jsonb_build_array(jsonb_build_object('type', 'agreement', 'id', a.id))
         where id = (select max(id) from email_outbox where to_email = v.email and kind = 'agreement');
      end if;
    end if;
    att := att || jsonb_build_array(jsonb_build_object('type', 'agreement', 'id', (select id from sale_agreements where order_item_id = it.id)));

    -- The seller's share of these lines is ready to pay now.
    if it.vendor_id is not null and coalesce(it.vendor_take, 0) > 0
       and not exists (select 1 from settlements x where x.order_item_id = it.id) then
      gross := it.line_total;
      vend_net := round(it.vendor_take * it.quantity, 2);
      comm := 0;
      if new.reseller_id is not null then
        comm := commission_for((select p from products p where p.id = it.product_id), it.unit_price, it.quantity);
        allowance := round((case when it.sold_as = 'wakala' then coalesce(it.wakala_fee, 0) else gross end)
                     * coalesce(v.commission_allowance_override, setting_num('commission_allowance_pct')) / 100, 2);
        comm := least(comm, allowance, greatest(gross - vend_net, 0));
      end if;
      insert into settlements (vendor_id, order_id, order_number, gross, marketplace_fee, reseller_commission, net_payable, status, order_item_id, early)
      values (it.vendor_id, new.id, new.order_number, gross, round(gross - vend_net - comm, 2), comm, vend_net, 'eligible', it.id, true);
    end if;
  end loop;

  -- The receipt.
  select method, reference into pay from payments where order_id = new.id order by created_at desc limit 1;
  insert into receipts (number, order_id, amount, method, reference)
  values ('R-' || new.order_number, new.id, new.total, pay.method, pay.reference)
  on conflict (order_id) do nothing;
  select * into rc from receipts where order_id = new.id;
  att := jsonb_build_array(jsonb_build_object('type', 'receipt', 'id', rc.id)) || att;

  if nullif(trim(coalesce(c.email, '')), '') is not null then
    perform queue_email(c.email, 'receipt', 'Your ZaMarket receipt ' || rc.number || ' · order ' || new.order_number,
      'Hi' || coalesce(' ' || first, '') || E',\n\nThank you. We have received your payment of K' || to_char(coalesce(new.total, 0), 'FM999,999,990.00')
      || ' for order ' || new.order_number || '. Your receipt is attached as a PDF'
      || case when jsonb_array_length(att) > 1 then ', together with your written agreement' || case when jsonb_array_length(att) > 2 then 's' else '' end || ' for the items you ordered ahead or asked us to buy for you' else '' end
      || E'.\n\nKeep them for your records. Questions? Reply to this email or WhatsApp 096 189 0260.\n\nZaMarket',
      '/order/' || new.order_number || coalesce('?v=' || new.verify_code, ''));
    update email_outbox set attach = att where id = (select max(id) from email_outbox where to_email = c.email and kind = 'receipt');
  end if;
  perform queue_email('hello@zamarket.shop', 'receipt', 'Copy: receipt ' || rc.number || ' · order ' || new.order_number,
    'Payment received for order ' || new.order_number || '. The receipt and any agreements are attached.', '/admin/orders');
  update email_outbox set attach = att where id = (select max(id) from email_outbox where to_email = 'hello@zamarket.shop' and kind = 'receipt');
  return new;
end $$;

-- 6. Payout statements.
create sequence if not exists public.payout_statement_seq;
create table if not exists public.payout_statements (
  id uuid primary key default gen_random_uuid(),
  number text unique not null,
  payee_type text not null check (payee_type in ('reseller', 'vendor')),
  reseller_id uuid references resellers(id), vendor_id uuid references vendors(id),
  payee_name text, payee_phone text, payee_email text, payee_code text,
  lines jsonb not null default '[]'::jsonb,
  total numeric(12,2) not null,
  method text, reference text,
  paid_at timestamptz not null default now(),
  paid_by uuid
);
alter table public.payout_statements enable row level security;
drop policy if exists payout_statements_staff on public.payout_statements;
create policy payout_statements_staff on public.payout_statements for all using (is_staff()) with check (is_staff());
drop policy if exists payout_statements_own on public.payout_statements;
create policy payout_statements_own on public.payout_statements for select
  using ((reseller_id is not null and reseller_id = my_reseller_id()) or (vendor_id is not null and vendor_id = my_vendor_id()));

drop function if exists public.pay_out(text, uuid[], text, text);
create or replace function public.pay_out(p_kind text, p_ids uuid[], p_method text, p_reference text default null, p_bonus_ids uuid[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  x uuid; st payout_statements; lines jsonb := '[]'::jsonb; total numeric := 0; blines jsonb := '[]'::jsonb; btotal numeric := 0;
  r resellers; v vendors; v_email text; ids uuid[] := coalesce(p_ids, '{}'); bids uuid[] := coalesce(p_bonus_ids, '{}'); payee uuid;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  if cardinality(ids) + cardinality(bids) = 0 then raise exception 'Choose what you are paying'; end if;
  if nullif(trim(coalesce(p_method, '')), '') is null then raise exception 'Say how it was paid (e.g. Airtel Money)'; end if;
  if p_kind not in ('commission', 'settlement') then raise exception 'Unknown payout'; end if;
  if p_kind = 'commission' then
    select coalesce((select reseller_id from commissions where id = any(ids) limit 1), (select reseller_id from bonus_credits where id = any(bids) limit 1)) into payee;
    if exists (select 1 from commissions where id = any(ids) and reseller_id is distinct from payee)
       or exists (select 1 from bonus_credits where id = any(bids) and reseller_id is distinct from payee) then raise exception 'Pay one affiliate at a time'; end if;
    if exists (select 1 from commissions cm left join orders o on o.id = cm.order_id where cm.id = any(ids)
               and (cm.status not in ('pending', 'verified', 'approved') or (o.id is not null and o.status <> 'completed') or cm.eligible_at > now()))
      then raise exception 'Some of these commissions are not ready to pay yet, or were already paid'; end if;
  else
    select coalesce((select vendor_id from settlements where id = any(ids) limit 1), (select vendor_id from bonus_credits where id = any(bids) limit 1)) into payee;
    if exists (select 1 from settlements where id = any(ids) and vendor_id is distinct from payee)
       or exists (select 1 from bonus_credits where id = any(bids) and vendor_id is distinct from payee) then raise exception 'Pay one seller at a time'; end if;
    if exists (select 1 from settlements s left join orders o on o.id = s.order_id where s.id = any(ids)
               and (s.status not in ('pending', 'eligible', 'approved') or (not coalesce(s.early, false) and coalesce(o.status::text, '') <> 'completed')))
      then raise exception 'Some of these payouts are not ready yet (the order is not completed), or were already paid'; end if;
  end if;
  if exists (select 1 from bonus_credits where id = any(bids) and status <> 'eligible') then raise exception 'A bonus here is not ready to pay, or was already paid'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('order_number', o.order_number, 'date', b.created_at,
           'label', 'Bonus: ' || coalesce(nullif(b.note, ''), replace(b.kind, '_', ' ')), 'sale', null, 'fee', 0, 'amount', b.amount) order by b.created_at), '[]'::jsonb),
         coalesce(sum(b.amount), 0)
    into blines, btotal
    from bonus_credits b left join orders o on o.id = b.order_id where b.id = any(bids);
  update bonus_credits set status = 'paid', paid_at = now() where id = any(bids);

  if p_kind = 'commission' then
    foreach x in array ids loop perform set_commission_status(x, 'paid', 'Paid by ' || p_method || coalesce(' · ' || p_reference, '')); end loop;
    select * into r from resellers where id = payee;
    select coalesce(jsonb_agg(jsonb_build_object('order_number', o.order_number, 'date', o.created_at, 'label', coalesce((select string_agg(oi.quantity || ' × ' || p.name, ', ') from order_items oi join products p on p.id = oi.product_id where oi.order_id = o.id), 'Order'), 'sale', o.subtotal, 'amount', cm.amount) order by o.order_number), '[]'::jsonb),
           coalesce(sum(cm.amount), 0)
      into lines, total
      from commissions cm left join orders o on o.id = cm.order_id where cm.id = any(ids);
    v_email := coalesce(nullif(r.email, ''), (select p.email from profiles p where p.id = r.user_id));
    insert into payout_statements (number, payee_type, reseller_id, payee_name, payee_phone, payee_email, payee_code, lines, total, method, reference, paid_by)
    values ('PS-' || lpad(nextval('payout_statement_seq')::text, 4, '0'), 'reseller', r.id, r.full_name, r.phone, v_email, r.code, lines || blines, total + btotal, p_method, nullif(trim(coalesce(p_reference, '')), ''), auth.uid())
    returning * into st;
  else
    foreach x in array ids loop perform set_settlement_status(x, 'paid', 'Paid by ' || p_method || coalesce(' · ' || p_reference, '')); end loop;
    select * into v from vendors where id = payee;
    select coalesce(jsonb_agg(jsonb_build_object('order_number', s.order_number, 'date', s.created_at,
             'label', coalesce((select p.name || case when oi.sold_as = 'salam' then ' (order ahead)' when oi.sold_as = 'wakala' then ' (we buy it for you)' else '' end from order_items oi join products p on p.id = oi.product_id where oi.id = s.order_item_id),
                               (select string_agg(oi.quantity || ' × ' || p.name, ', ') from order_items oi join products p on p.id = oi.product_id where oi.order_id = s.order_id and oi.vendor_id = s.vendor_id), 'Order'),
             'sale', s.gross, 'fee', s.marketplace_fee + s.reseller_commission, 'amount', s.net_payable) order by s.order_number), '[]'::jsonb),
           coalesce(sum(s.net_payable), 0)
      into lines, total
      from settlements s where s.id = any(ids);
    v_email := coalesce(nullif(v.email, ''), (select p.email from profiles p where p.id = v.user_id));
    insert into payout_statements (number, payee_type, vendor_id, payee_name, payee_phone, payee_email, lines, total, method, reference, paid_by)
    values ('PS-' || lpad(nextval('payout_statement_seq')::text, 4, '0'), 'vendor', v.id, v.business_name, v.phone, v_email, lines || blines, total + btotal, p_method, nullif(trim(coalesce(p_reference, '')), ''), auth.uid())
    returning * into st;
  end if;
  if st.payee_email is not null then
    perform queue_email(st.payee_email, 'statement', 'Payout statement ' || st.number || ' · K' || to_char(st.total, 'FM999,999,990.00') || ' sent',
      'Hi' || coalesce(' ' || nullif(split_part(trim(coalesce(st.payee_name, '')), ' ', 1), ''), '') || E',\n\nWe have sent you K' || to_char(st.total, 'FM999,999,990.00')
      || ' by ' || st.method || coalesce(' (reference ' || st.reference || ')', '') || E'. Your payout statement is attached as a PDF. Keep it for your records; a copy stays in your ZaMarket dashboard.\n\nThank you for working with ZaMarket.',
      case when st.payee_type = 'reseller' then '/sell/commissions' else '/vendor/payouts' end);
    update email_outbox set attach = jsonb_build_array(jsonb_build_object('type', 'statement', 'id', st.id))
     where id = (select max(id) from email_outbox where to_email = st.payee_email and kind = 'statement');
  end if;
  perform queue_email('hello@zamarket.shop', 'statement', 'Copy: payout statement ' || st.number || ' · ' || coalesce(st.payee_name, ''), 'Payout recorded. The statement is attached.', '/admin/finance');
  update email_outbox set attach = jsonb_build_array(jsonb_build_object('type', 'statement', 'id', st.id))
   where id = (select max(id) from email_outbox where to_email = 'hello@zamarket.shop' and kind = 'statement');
  return jsonb_build_object('id', st.id, 'number', st.number, 'total', st.total, 'emailed', st.payee_email is not null);
end $$;
revoke all on function public.pay_out(text, uuid[], text, text, uuid[]) from public, anon;
grant execute on function public.pay_out(text, uuid[], text, text, uuid[]) to authenticated;

-- A payout request marked paid now goes through pay_out too, so it also
-- leaves a numbered statement (emailed to the payee) listing what it covered.
-- p_note doubles as the payment reference when marking paid.
create or replace function public.set_payout_status(p_payout uuid, p_status text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare po payouts%rowtype; ids uuid[]; bids uuid[]; remaining numeric; res jsonb;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  select * into po from payouts where id = p_payout for update;
  if not found then raise exception 'Not found'; end if;
  if po.status = 'paid' then raise exception 'That payout is already paid'; end if;
  if p_status not in ('approved', 'paid', 'rejected') then raise exception 'Unknown status'; end if;

  if p_status = 'paid' then
    remaining := po.amount;
    bids := array(select id from bonus_credits where status = 'eligible'
                  and ((po.reseller_id is not null and reseller_id = po.reseller_id) or (po.vendor_id is not null and vendor_id = po.vendor_id)));
    if po.reseller_id is not null then
      ids := array(select x.id from (
          select cm.id, sum(cm.amount) over (order by cm.created_at, cm.id rows between unbounded preceding and current row) as run
          from commissions cm left join orders o on o.id = cm.order_id
          where cm.reseller_id = po.reseller_id and cm.status in ('verified', 'approved')
            and (o.id is null or o.status = 'completed') and (cm.eligible_at is null or cm.eligible_at <= now())) x
        where x.run <= remaining + 0.01);
    else
      ids := array(select x.id from (
          select se.id, sum(se.net_payable) over (order by se.created_at, se.id rows between unbounded preceding and current row) as run
          from settlements se left join orders o on o.id = se.order_id
          where se.vendor_id = po.vendor_id and se.status in ('eligible', 'approved') and (coalesce(se.early, false) or o.status = 'completed')) x
        where x.run <= remaining + 0.01);
    end if;
    if abs(coalesce((select sum(amount) from commissions where id = any(ids)), 0) + coalesce((select sum(net_payable) from settlements where id = any(ids)), 0)
           + coalesce((select sum(amount) from bonus_credits where id = any(bids)), 0) - po.amount) > 0.01 then
      raise exception 'This request is for K% but K% is ready to pay right now. Decline it and ask them to request again.',
        to_char(po.amount, 'FM999,999,990.00'),
        to_char(coalesce((select sum(amount) from commissions where id = any(ids)), 0) + coalesce((select sum(net_payable) from settlements where id = any(ids)), 0)
                + coalesce((select sum(amount) from bonus_credits where id = any(bids)), 0), 'FM999,999,990.00');
    end if;
    if cardinality(ids) + cardinality(bids) > 0 then
      res := pay_out(case when po.reseller_id is not null then 'commission' else 'settlement' end, ids,
                     coalesce(nullif(trim(po.method), ''), 'Mobile money') || coalesce(' to ' || nullif(trim(po.details), ''), ''), p_note, bids);
    end if;
  end if;

  update payouts set status = p_status, note = coalesce(p_note, note),
    paid_at = case when p_status = 'paid' then now() else paid_at end, handled_by = auth.uid()
  where id = p_payout;
  perform log_audit('payout.' || p_status, 'payouts', p_payout, null, jsonb_build_object('amount', po.amount, 'statement', res->>'number'));
end $$;

-- Agreements now show who agreed for the shop.
create or replace function public.get_agreement(p_ref text, p_key text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ref', ref, 'kind', kind, 'order_number', order_number, 'buyer_name', buyer_name, 'buyer_phone', buyer_phone, 'buyer_email', buyer_email,
    'seller_name', seller_name, 'seller_signer', seller_signer,
    'item_name', item_name, 'item_spec', item_spec, 'quantity', quantity, 'price', price, 'item_cost', item_cost, 'service_fee', service_fee,
    'days', days, 'paid_at', paid_at, 'deliver_by', deliver_by, 'deliver_to', deliver_to, 'buyer_agreed_at', buyer_agreed_at,
    'seller_agreed_at', seller_agreed_at, 'terms', to_jsonb(terms), 'terms_version', terms_version, 'created_at', created_at, 'view_key', view_key)
    from sale_agreements where ref = upper(trim(p_ref)) and view_key = p_key;
$$;
grant execute on function public.get_agreement(text, text) to anon, authenticated;

select to_regclass('public.receipts') is not null as receipts_ready,
       to_regclass('public.payout_statements') is not null as statements_ready,
       pg_get_functiondef('public.set_order_status(uuid, order_status, text)'::regprocedure) like '%x.order_item_id = it.id%' as early_settlement_ready;

-- ---------------------------------------------------------------------------
-- The data behind each PDF. The email sender (service key) and staff can open
-- any document; a buyer opens a receipt with the order's private verify code,
-- an agreement with its private key; a payee opens their own statements only.
-- Customers never see costs or ZaMarket's share: a receipt carries only the
-- prices they paid.
create or replace function public.document_data(p_type text, p_id uuid default null, p_ref text default null, p_key text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  boss boolean := coalesce(auth.role(), '') = 'service_role' or is_staff();
  rc receipts; o orders; c customers; st payout_statements; a sale_agreements;
begin
  if p_type = 'receipt' then
    if p_id is not null and boss then
      select * into rc from receipts where id = p_id;
      select * into o from orders where id = rc.order_id;
    elsif p_ref is not null and p_key is not null then
      select * into o from orders where order_number::text = trim(p_ref) and verify_code = p_key;
      select * into rc from receipts where order_id = o.id;
    end if;
    if rc.id is null or o.id is null then return null; end if;
    select * into c from customers where id = o.customer_id;
    return jsonb_build_object(
      'number', rc.number, 'order_number', o.order_number, 'issued_at', rc.issued_at, 'method', rc.method, 'reference', rc.reference,
      'verify_code', o.verify_code,
      'buyer', jsonb_build_object('name', c.full_name, 'phone', c.phone, 'email', c.email,
        'address', nullif(concat_ws(', ', nullif(trim(coalesce(o.address, '')), ''), nullif(trim(coalesce(o.area, '')), '')), '')),
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'name', coalesce(p.name, 'Item') || coalesce(' (' || nullif(i.package_name, '') || ')', ''),
          'seller', coalesce(v.business_name, 'ZaMarket'),
          'qty', i.quantity, 'price', i.unit_price, 'amount', coalesce(i.line_total, i.unit_price * i.quantity),
          'note', case
            when i.sold_as = 'salam' then 'Order ahead: delivered by ' || coalesce(to_char(i.deliver_by, 'FMDD FMMonth YYYY'), 'the agreed date') || coalesce(' - Agreement ' || ag.ref, '')
            when i.sold_as = 'wakala' then 'We buy it for you: item money K' || to_char(coalesce(i.wakala_cost, 0) * i.quantity, 'FM999,999,990.00') || ' + service fee K' || to_char(coalesce(i.wakala_fee, 0) * i.quantity, 'FM999,999,990.00') || coalesce(' - Agreement ' || ag.ref, '')
          end) order by i.id)
        from order_items i left join products p on p.id = i.product_id left join vendors v on v.id = i.vendor_id
        left join sale_agreements ag on ag.order_item_id = i.id
        where i.order_id = o.id), '[]'::jsonb),
      'subtotal', o.subtotal, 'discount', coalesce(o.discount, 0), 'delivery_fee', coalesce(o.delivery_fee, 0), 'total', coalesce(rc.amount, o.total));
  elsif p_type = 'agreement' then
    if p_id is not null and boss then select * into a from sale_agreements where id = p_id;
    elsif p_ref is not null and p_key is not null then select * into a from sale_agreements where ref = upper(trim(p_ref)) and view_key = p_key;
    end if;
    if a.id is null then return null; end if;
    return get_agreement(a.ref, a.view_key);
  elsif p_type = 'statement' then
    select * into st from payout_statements where id = p_id;
    if st.id is null then return null; end if;
    if not boss and not exists (select 1 from resellers r where r.id = st.reseller_id and r.user_id = auth.uid())
       and not exists (select 1 from vendors v where v.id = st.vendor_id and v.user_id = auth.uid()) then return null; end if;
    return to_jsonb(st);
  end if;
  return null;
end $$;
revoke all on function public.document_data(text, uuid, text, text) from public;
grant execute on function public.document_data(text, uuid, text, text) to anon, authenticated, service_role;

