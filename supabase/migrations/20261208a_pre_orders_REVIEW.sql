-- SQL 68: pre-order items (the seller orders it from their supplier for the buyer).
-- New selling type 'pre_order' plus three details the buyer must see before ordering:
-- the deposit, and the shortest and longest wait in days.
alter table public.products drop constraint if exists products_fulfilment_check;
alter table public.products add constraint products_fulfilment_check
  check (fulfilment in ('in_stock', 'made_to_order', 'service', 'pre_order'));
alter table public.products add column if not exists preorder_deposit numeric(12,2);
alter table public.products add column if not exists preorder_days_min int;
alter table public.products add column if not exists preorder_days_max int;
alter table public.products drop constraint if exists products_preorder_check;
alter table public.products add constraint products_preorder_check check (
  (preorder_deposit is null or preorder_deposit >= 0)
  and (preorder_days_min is null or preorder_days_min >= 0)
  and (preorder_days_max is null or preorder_days_max >= coalesce(preorder_days_min, 0))
);

-- Same view as before with the three pre-order columns added at the end.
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
       p.preorder_deposit, p.preorder_days_min, p.preorder_days_max
from products p left join vendors v on v.id = p.vendor_id
where p.status in ('published','out_of_stock') and (p.vendor_id is null or v.status = 'approved')
  and not coalesce(p.lunch_only, false);
alter view public_products set (security_invoker = true);
grant select (preorder_deposit, preorder_days_min, preorder_days_max) on public.products to anon, authenticated;
grant select on public_products to anon, authenticated;

-- Check: the new columns are visible in the shop's list.
select count(*) filter (where fulfilment = 'pre_order') as pre_orders, count(*) as products from public_products;
