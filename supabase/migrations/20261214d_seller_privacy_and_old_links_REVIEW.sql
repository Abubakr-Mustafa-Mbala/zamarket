-- 14 Dec 2026. Already applied to the live database; kept here as the record.
-- 1. Seller-details leak: signed-in accounts see only what visitors see.
-- 2. Old product links keep working: product_slug_target() returns a product's current link.
-- 3. zm_undo_log keeps every value changed in the 14 Dec listing clean-up.

create or replace function public.is_approved_vendor(p_vendor uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from vendors v where v.id = p_vendor and v.status = 'approved'::application_status)
$$;
create or replace function public.is_public_product(p_product uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from products p where p.id = p_product and p.status = any (array['published'::product_status,'out_of_stock'::product_status]))
$$;
revoke all on function public.is_approved_vendor(uuid), public.is_public_product(uuid) from public;
grant execute on function public.is_approved_vendor(uuid), public.is_public_product(uuid) to anon, authenticated;
alter policy anon_read_sections on public.store_sections using (public.is_approved_vendor(vendor_id));
alter policy anon_read_packages on public.product_packages using (active and public.is_public_product(product_id));
alter view public.public_vendors set (security_invoker = off);
alter view public.public_products set (security_invoker = off);
alter view public.public_lunch_dishes set (security_invoker = off);
alter view public.public_packages set (security_invoker = off);
revoke insert, update, delete, truncate, references, trigger on public.public_vendors, public.public_products, public.public_lunch_dishes, public.public_packages from anon, authenticated;
create policy marketer_vendors_read on public.vendors for select to authenticated using (public.can_market() and status = 'approved'::application_status);
alter policy anon_read_vendors on public.vendors to anon;
alter policy anon_read_products on public.products to anon;

create table if not exists public.zm_undo_log (
  id bigserial primary key, batch text not null, table_name text not null, row_id uuid not null,
  column_name text not null, old_value jsonb, new_value jsonb, created_at timestamptz not null default now()
);
alter table public.zm_undo_log enable row level security;
revoke all on public.zm_undo_log from anon, authenticated;

create table if not exists public.product_old_slugs (
  old_slug text primary key,
  product_id uuid not null references public.products(id) on delete cascade,
  changed_at timestamptz not null default now()
);
alter table public.product_old_slugs enable row level security;
revoke all on public.product_old_slugs from anon, authenticated;
create or replace function public.remember_old_product_slug() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.slug is not null and new.slug is distinct from old.slug then
    insert into product_old_slugs (old_slug, product_id) values (old.slug, new.id)
      on conflict (old_slug) do update set product_id = excluded.product_id, changed_at = now();
    delete from product_old_slugs where old_slug = new.slug;
  end if;
  return new;
end $$;
drop trigger if exists trg_remember_old_slug on public.products;
create trigger trg_remember_old_slug after update of slug on public.products
  for each row execute function public.remember_old_product_slug();
create or replace function public.product_slug_target(p_slug text) returns text
language sql stable security definer set search_path = public as $$
  select p.slug from product_old_slugs o join products p on p.id = o.product_id
  where o.old_slug = p_slug and p.status = any (array['published'::product_status,'out_of_stock'::product_status])
  limit 1
$$;
revoke all on function public.product_slug_target(text), public.remember_old_product_slug() from public;
grant execute on function public.product_slug_target(text) to anon, authenticated;

-- 15 Dec 2026 (already applied): old lunch-plan links keep working, like products.
-- Table meal_deal_old_slugs, trigger trg_remember_old_meal_deal_slug on meal_deals,
-- and meal_deal_slug_target(text) (anon + authenticated may call it). The site's
-- lunch page and link previews ask it when a lunch link is not found.
