create or replace function public.admin_search(p_q text)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  q text := lower(trim(coalesce(p_q, '')));
  pat text;
  digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  dpat text;
  staff boolean := is_staff();
  mk boolean := is_marketer();
begin
  if not (staff or mk) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if length(q) < 2 then return '[]'::jsonb; end if;
  pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  dpat := case when length(digits) >= 4 then '%' || right(digits, 9) || '%' else null end;
  return coalesce((select jsonb_agg(r) from (
    (select 'product' as kind, p.id::text as id,
            p.name as title,
            concat_ws(', ', case when p.status <> 'published' then initcap(replace(p.status::text, '_', ' ')) end, 'K' || to_char(p.price, 'FM999,999,990'), nullif(p.category, '')) as sub,
            case when p.offering_type = 'vehicle' then '/admin/vehicles/' || p.id else '/admin/products/' || p.id end as link,
            null::text as phone, p.slug
       from products p
      where lower(p.name) like pat or lower(coalesce(p.slug, '')) like pat
      order by (p.status = 'published') desc, (lower(p.name) like q || '%') desc, p.created_at desc limit 6)
    union all
    (select 'order', o.id::text, '#' || o.order_number || coalesce(' ' || c.full_name, ''),
            concat_ws(', ', initcap(replace(o.status::text, '_', ' ')), 'K' || to_char(o.total, 'FM999,999,990'), to_char(o.created_at at time zone 'Africa/Lusaka', 'DD Mon')),
            '/admin/orders/' || o.id, c.phone, null
       from orders o left join customers c on c.id = o.customer_id
      where staff and (o.order_number::text like '%' || q || '%' or lower(coalesce(c.full_name, '')) like pat
                       or (dpat is not null and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like dpat))
      order by o.created_at desc limit 5)
    union all
    (select 'customer', c.id::text, c.full_name, concat_ws(', ', c.phone, nullif(c.area, '')),
            '/admin/customers?q=' || coalesce(nullif(c.phone, ''), c.full_name), c.phone, null
       from customers c
      where staff and (lower(coalesce(c.full_name, '')) like pat or lower(coalesce(c.email, '')) like pat
                       or (dpat is not null and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like dpat))
      order by c.created_at desc limit 5)
    union all
    (select 'affiliate', r.id::text, r.full_name, concat_ws(', ', 'Affiliate', initcap(r.status::text), nullif(r.location, ''), 'code ' || r.code),
            case when staff then '/admin/resellers' else '/admin/marketing/partners' end, r.phone, null
       from resellers r
      where lower(coalesce(r.full_name, '')) like pat or lower(coalesce(r.code, '')) like pat or lower(coalesce(r.email, '')) like pat
         or (dpat is not null and regexp_replace(coalesce(r.phone, ''), '\D', '', 'g') like dpat)
      order by r.created_at desc limit 5)
    union all
    (select 'seller', v.id::text, coalesce(v.business_name, v.owner_name), concat_ws(', ', 'Seller', initcap(v.status::text), nullif(v.owner_name, ''), nullif(v.location, '')),
            case when staff then '/admin/vendors' else '/admin/marketing/partners' end, v.phone, null
       from vendors v
      where lower(coalesce(v.business_name, '')) like pat or lower(coalesce(v.owner_name, '')) like pat or lower(coalesce(v.email, '')) like pat
         or (dpat is not null and regexp_replace(coalesce(v.phone, ''), '\D', '', 'g') like dpat)
      order by v.created_at desc limit 5)
    union all
    (select 'lead', l.id::text, coalesce(nullif(l.name, ''), l.phone, 'Lead'), concat_ws(', ', initcap(replace(l.stage::text, '_', ' ')), nullif(l.interest, ''), nullif(l.area, '')),
            '/admin/marketing/leads?q=' || coalesce(nullif(l.phone, ''), l.name), l.phone, null
       from leads l
      where lower(coalesce(l.name, '')) like pat or lower(coalesce(l.interest, '')) like pat or lower(coalesce(l.email, '')) like pat
         or (dpat is not null and regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') like dpat)
      order by l.created_at desc limit 5)
    union all
    (select 'business', b.id::text, b.name, concat_ws(', ', nullif(b.industry, ''), nullif(b.area, ''), initcap(replace(b.stage, '_', ' '))),
            '/admin/marketing/abm?open=' || b.id, b.phone, null
       from business_accounts b
      where lower(b.name) like pat or lower(coalesce(b.industry, '')) like pat
         or (dpat is not null and regexp_replace(coalesce(b.phone, ''), '\D', '', 'g') like dpat)
      order by b.score desc nulls last limit 5)
    union all
    (select 'request', w.id::text, coalesce(nullif(w.name, ''), 'Buyer') || ' wants ' || coalesce(nullif(concat_ws(' ', w.make, w.model), ''), w.wants, w.category, 'something'),
            concat_ws(', ', 'Buyer request', initcap(w.status::text), nullif(w.location, '')),
            '/admin/marketing/wanted', w.phone, null
       from buyer_requests w
      where lower(coalesce(w.name, '')) like pat or lower(coalesce(w.wants, '')) like pat or lower(concat_ws(' ', w.make, w.model)) like pat
         or lower(coalesce(w.code, '')) like pat
         or (dpat is not null and regexp_replace(coalesce(w.phone, ''), '\D', '', 'g') like dpat)
      order by w.created_at desc limit 4)
  ) r), '[]'::jsonb);
end $$;

revoke all on function public.admin_search(text) from public, anon;
grant execute on function public.admin_search(text) to authenticated;
