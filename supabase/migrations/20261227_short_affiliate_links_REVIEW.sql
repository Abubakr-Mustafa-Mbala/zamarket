-- An affiliate's link is just zamarket.shop/<their code>. Shops and pages live
-- at the same kind of address, so no two of them may ever share a name.
create or replace function public.reserved_slug(p text) returns boolean
language sql immutable as $$
  select p = any (array['admin','sell','vendor','vendors','login','logout','account','apply','cart','checkout','order','orders','review','reviews',
    'search','sellers','store','stores','p','r','go','free','invite','rate','about','how-it-works','protection','saved','blog','journal','categories','v','a','api','help','terms','privacy','contact','zamarket','deals','marketing','settings','assets','static',
    'questions','ask','motors','lunch','giveaways','find','cars','buy','grow','affiliates','agreement','agreements','join',
    'recover','reset-password','reseller','resellers','affiliate','academy','ops','finance','delivery','auth','fonts','home','shop','shops','support','manager','founder','undefined','null']);
$$;

-- A shop never takes a page's name, another shop's or an affiliate's.
create or replace function public.slug_vendors() returns trigger
language plpgsql security definer set search_path = public as $$
declare base text; candidate text; k int := 1;
begin
  if tg_op = 'UPDATE' and new.slug is not distinct from old.slug and new.slug is not null then return new; end if;
  if tg_op = 'UPDATE' and new.slug is distinct from old.slug and old.slug is not null and auth.uid() is not null and not is_founder() then
    raise exception 'Only a founder can change a store link';
  end if;
  base := left(coalesce(make_slug(new.slug), make_slug(new.business_name), 'store'), 40);
  if reserved_slug(base) or exists (select 1 from resellers where lower(code) = base) then base := base || '-store'; end if;
  candidate := base;
  while exists (select 1 from vendors where slug = candidate and id <> new.id) or exists (select 1 from resellers where lower(code) = candidate) loop
    k := k + 1; candidate := base || '-' || k;
  end loop;
  new.slug := candidate;
  return new;
end $$;

-- An affiliate's code never takes a page's name or a shop's (any shop, also
-- one on hold): the next free number is added instead.
create or replace function public.resellers_code_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare base text; candidate text; k int := 1;
begin
  if new.code is null then return new; end if;
  if tg_op = 'UPDATE' and new.code is not distinct from old.code then return new; end if;
  base := lower(trim(new.code)); candidate := base;
  while reserved_slug(candidate) or exists (select 1 from vendors where slug = candidate)
     or exists (select 1 from resellers where lower(code) = candidate and id <> new.id) loop
    k := k + 1; candidate := base || k;
  end loop;
  new.code := candidate;
  return new;
end $$;
revoke all on function public.resellers_code_guard() from public, anon, authenticated;
drop trigger if exists trg_resellers_code on public.resellers;
create trigger trg_resellers_code before insert or update of code on public.resellers for each row execute function public.resellers_code_guard();

-- Is this name an approved affiliate's? Says yes or no and nothing else.
create or replace function public.affiliate_link_ok(p_code text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from resellers where lower(code) = lower(trim(coalesce(p_code, ''))) and status = 'approved')
$$;
revoke all on function public.affiliate_link_ok(text) from public;
grant execute on function public.affiliate_link_ok(text) to anon, authenticated;
notify pgrst, 'reload schema';
