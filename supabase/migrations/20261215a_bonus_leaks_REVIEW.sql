-- Two leaks on "We buy it for you" (wakala) orders. SQL 76.
--  1. A seller's referral bonus (2%) was worked out on the whole line,
--     including the customer's item money held in trust. It now counts only
--     the service fee on wakala lines.
--  2. The first-affiliate-sale bonus (K25) could be earned on a wakala item,
--     where it is about all ZaMarket keeps. Wakala items no longer earn it.
-- Patches the LIVE set_order_status in place (the repo copy is older), and
-- stops with an error if either line is not found, so nothing half-applies.
-- Safe to run more than once.
do $$
declare
  d text := pg_get_functiondef('public.set_order_status(uuid, order_status, text)'::regprocedure);
  a1 text := 'select coalesce(sum(i.line_total), 0) into base';
  b1 text := 'select coalesce(sum(case when i.sold_as = ''wakala'' then coalesce(i.wakala_fee, 0) else i.line_total end), 0) into base';
  a2 text := E'where oi.order_id = p_order\n           and not exists';
  b2 text := E'where oi.order_id = p_order and coalesce(oi.sold_as, '''') <> ''wakala''\n           and not exists';
begin
  if strpos(d, b1) > 0 and strpos(d, b2) > 0 then
    raise notice 'Already fixed';
    return;
  end if;
  if strpos(d, a1) = 0 then raise exception 'Referral bonus line not found'; end if;
  if strpos(d, a2) = 0 then raise exception 'First-sale bonus line not found'; end if;
  d := replace(replace(d, a1, b1), a2, b2);
  execute d;
end $$;

select strpos(pg_get_functiondef('public.set_order_status(uuid, order_status, text)'::regprocedure), 'i.sold_as = ''wakala''') > 0 as referral_fixed,
       strpos(pg_get_functiondef('public.set_order_status(uuid, order_status, text)'::regprocedure), 'oi.sold_as, '''') <> ''wakala''') > 0 as first_sale_fixed;
