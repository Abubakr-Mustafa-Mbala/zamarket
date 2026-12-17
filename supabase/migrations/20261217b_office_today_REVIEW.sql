-- SQL 83: everything the admin office (Today page) shows, in one call.
-- Read-only, staff only. p_days is the period for the charts and tables
-- (7, 28 or 90); the headline numbers are always today, this week, this month.
create or replace function public.office_today(p_days int default 28)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  d int := least(greatest(coalesce(p_days, 28), 7), 90);
  tz text := 'Africa/Lusaka';
  today date := (now() at time zone tz)::date;
  since date := today - (d - 1);
  r jsonb;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  with ev as (
    select (created_at at time zone tz)::date as dy, visitor, kind, coalesce(nullif(channel, ''), 'direct') as ch, path, product_id
    from traffic_events where created_at >= (today - 90)::timestamp at time zone tz
  ), daily as (
    select g::date as dy, coalesce((select count(distinct visitor) from ev where ev.dy = g::date), 0) as v
    from generate_series(today - 90, today, interval '1 day') g
  ), live_orders as (
    select * from orders where status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review')
  )
  select jsonb_build_object(
    'days', d,
    'today', (select v from daily where dy = today),
    'yesterday', (select v from daily where dy = today - 1),
    'week', (select count(distinct visitor) from ev where dy > today - 7),
    'prev_week', (select count(distinct visitor) from ev where dy > today - 14 and dy <= today - 7),
    'usual', (select coalesce(percentile_cont(0.5) within group (order by v), 0) from daily where dy >= today - 28 and dy < today),
    'series', (select jsonb_agg(jsonb_build_object('day', dy, 'v', v) order by dy) from daily where dy >= since),
    'best', (select jsonb_build_object('day', dy, 'v', v) from daily where dy >= since order by v desc, dy desc limit 1),
    'sources', (select coalesce(jsonb_agg(jsonb_build_object('ch', ch, 'v', v) order by v desc), '[]') from (select ch, count(distinct visitor) v from ev where dy >= since group by ch) s),
    'funnel', jsonb_build_object(
      'visits', (select count(*) from ev where dy >= since and kind = 'visit'),
      'products', (select count(*) from ev where dy >= since and kind in ('product', 'view')),
      'carts', (select count(*) from ev where dy >= since and kind = 'cart'),
      'orders', (select count(*) from live_orders where (created_at at time zone tz)::date >= since)),
    'top_products', (select coalesce(jsonb_agg(x order by x.n desc), '[]') from (
      select p.name, p.category, p.slug, count(*) n from ev join products p on p.id = ev.product_id
      where ev.dy >= since and ev.kind in ('product', 'view') group by p.name, p.category, p.slug order by n desc limit 5) x),
    'top_pages', (select coalesce(jsonb_agg(x order by x.v desc), '[]') from (
      select path, count(distinct visitor) v from ev where dy >= since and kind = 'visit' and path is not null group by path order by v desc limit 5) x),
    'sales_month', (select coalesce(sum(total), 0) from live_orders where created_at >= date_trunc('month', now() at time zone tz) at time zone tz),
    'orders_month', (select count(*) from live_orders where created_at >= date_trunc('month', now() at time zone tz) at time zone tz),
    'sales_last_month', (select coalesce(sum(total), 0) from live_orders where created_at >= (date_trunc('month', now() at time zone tz) - interval '1 month') at time zone tz and created_at < date_trunc('month', now() at time zone tz) at time zone tz),
    'sales_series', (select jsonb_agg(coalesce((select sum(total) from live_orders o where (o.created_at at time zone tz)::date = g::date), 0) order by g) from generate_series(today - 27, today, interval '1 day') g),
    'to_confirm', (select count(*) from orders where status::text = 'pending'),
    'questions', (select count(*) from questions where answered_at is null and coalesce(answer, '') = '' and coalesce(status, '') not in ('closed', 'spam', 'hidden')),
    'aff_ready', (select coalesce(sum(amount), 0) from commissions where status::text in ('verified', 'approved')),
    'aff_waiting', (select coalesce(sum(amount), 0) from commissions where status::text = 'pending'),
    'sellers_due', (select coalesce(sum(net_payable), 0) from settlements where status::text in ('pending', 'eligible', 'approved')),
    'sellers_paid', (select coalesce(sum(net_payable), 0) from settlements where status::text = 'paid'),
    'applications', (select coalesce(jsonb_agg(a order by a.at desc), '[]') from (
      select 'affiliate' kind, full_name as name, location as area, phone, created_at as at, id::text as id, false as web from resellers where status::text = 'pending'
      union all select 'seller', business_name, location, phone, created_at, id::text, false from vendors where status::text = 'pending'
      union all select case when source = 'vendor_application' then 'seller' else 'affiliate' end, name, area, phone, created_at, id::text, true
        from leads where source in ('affiliate_application', 'vendor_application') and stage in ('new', 'contacted')) a),
    'latest_orders', (select coalesce(jsonb_agg(x order by x.created_at desc), '[]') from (
      select o.id, o.order_number, o.status, o.total, o.created_at,
        (select string_agg(p.name, ', ') from order_items oi join products p on p.id = oi.product_id where oi.order_id = o.id) items
      from orders o order by o.created_at desc limit 5) x),
    'shop', jsonb_build_object(
      'products', (select count(*) from products where status::text = 'published'),
      'sellers', (select count(*) from vendors where status::text = 'approved'),
      'affiliates', (select count(*) from resellers where status::text = 'approved'))
  ) into r;
  return r;
end $$;
revoke all on function public.office_today(int) from public, anon;
grant execute on function public.office_today(int) to authenticated;
