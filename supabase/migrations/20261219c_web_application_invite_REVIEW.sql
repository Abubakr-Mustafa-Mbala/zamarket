create table if not exists public.partner_invites (
  code text primary key,
  kind text not null check (kind in ('reseller', 'vendor')),
  lead_id uuid references public.leads(id) on delete set null,
  partner_id uuid not null,
  name text not null,
  phone text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  claimed_by uuid,
  claimed_at timestamptz
);
alter table public.partner_invites enable row level security;
create unique index if not exists partner_invites_one_open_per_lead on public.partner_invites (lead_id) where claimed_at is null;

create or replace function public.guard_partner_fields()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if auth.uid() is null then return new; end if;
  if tg_table_name = 'profiles' then
    if new.role is distinct from old.role then
      if not is_founder() and not (
        old.role::text = 'customer' and (
          (new.role::text = 'reseller' and exists (select 1 from resellers where user_id = new.id and status = 'approved'))
          or (new.role::text = 'vendor' and exists (select 1 from vendors where user_id = new.id and status = 'approved'))
        )
      ) then raise exception 'Only a founder can change roles'; end if;
      if new.role::text = 'founder' and not ((select value from settings where key = 'founder_emails') ? lower(coalesce(new.email, ''))) then
        raise exception 'Add % to the founders list in Settings before making them a founder', coalesce(new.email, 'that address');
      end if;
      perform log_audit('team.role', 'profiles', new.id, jsonb_build_object('role', old.role), jsonb_build_object('role', new.role, 'email', new.email));
    end if;
    return new;
  end if;
  if is_staff() then return new; end if;
  if tg_table_name = 'vendors' then
    if new.status is distinct from old.status or new.fee_pct_override is distinct from old.fee_pct_override
       or new.health is distinct from old.health or new.user_id is distinct from old.user_id
       or new.reviewed_by is distinct from old.reviewed_by or new.reviewed_at is distinct from old.reviewed_at then
      raise exception 'Only the marketplace team can change approval, fees or account health';
    end if;
  elsif tg_table_name = 'products' then
    if old.vendor_id is null or old.vendor_id is distinct from my_vendor_id() then return new; end if;
    if new.vendor_id is distinct from old.vendor_id or new.owner_type is distinct from old.owner_type
       or new.commission_type is distinct from old.commission_type or new.commission_value is distinct from old.commission_value
       or new.cost_override is distinct from old.cost_override
       or new.deal_fee_pct is distinct from old.deal_fee_pct or new.featured_for_resellers is distinct from old.featured_for_resellers
       or new.landed_cost_total is distinct from old.landed_cost_total or new.landed_units is distinct from old.landed_units
       or new.stock_available is distinct from old.stock_available or new.stock_reserved is distinct from old.stock_reserved
       or new.stock_sold is distinct from old.stock_sold then
      raise exception 'Only the marketplace team can change commission, cost or stock';
    end if;
    if new.status not in ('draft', 'submitted') then raise exception 'Vendors can save drafts or send products for review'; end if;
    if old.status not in ('draft', 'submitted', 'rejected') and (new.price is distinct from old.price or new.name is distinct from old.name) then
      raise exception 'Published products can only be changed by the marketplace team';
    end if;
  end if;
  return new;
end $function$;

create or replace function public.new_invite_code()
returns text language plpgsql set search_path to 'public' as $function$
declare abc text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; c text; i int;
begin
  loop
    c := '';
    for i in 1..6 loop c := c || substr(abc, 1 + floor(random() * length(abc))::int, 1); end loop;
    exit when not exists (select 1 from partner_invites where code = c);
  end loop;
  return c;
end $function$;

create or replace function public.approve_web_application(p_lead uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare l leads%rowtype; k text; inv partner_invites%rowtype; pid uuid; area_txt text; about text;
  me uuid := auth.uid(); saved_claims text; saved_sub text;
begin
  if not (is_founder() or is_marketer()) then raise exception 'Only the founder or the marketing manager can approve applications'; end if;
  select * into l from leads where id = p_lead;
  if l.id is null or l.source not in ('affiliate_application', 'vendor_application') then raise exception 'That application was not found'; end if;
  k := case when l.source = 'vendor_application' then 'vendor' else 'reseller' end;

  select * into inv from partner_invites where lead_id = l.id and claimed_at is null;
  if inv.code is not null then
    update partner_invites set expires_at = greatest(expires_at, now() + interval '30 days') where code = inv.code;
    return jsonb_build_object('code', inv.code, 'kind', inv.kind, 'name', inv.name, 'phone', inv.phone, 'again', true);
  end if;

  if k = 'reseller' and exists (select 1 from resellers where norm_phone(phone) = norm_phone(l.phone) and user_id is not null) then
    raise exception 'This phone number already has an affiliate account. Find them under Waiting for approval or Active.';
  end if;
  if k = 'vendor' and exists (select 1 from vendors where norm_phone(phone) = norm_phone(l.phone) and user_id is not null) then
    raise exception 'This phone number already has a seller account. Find them under Waiting for approval or Active.';
  end if;

  area_txt := nullif(trim(l.area), '');
  about := nullif(regexp_replace(coalesce(l.interest, ''), '^Wants to become a ZaMarket (affiliate|seller)( · )?', ''), '');

  saved_claims := current_setting('request.jwt.claims', true);
  saved_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if k = 'reseller' then
    insert into resellers (full_name, phone, location, experience, status, reviewed_by, reviewed_at, code, application_source, application_campaign)
    values (l.name, l.phone, area_txt, about, 'approved', me, now(),
      clean_code(split_part(l.name, ' ', 1), l.name, 'resellers'),
      case when l.channel = 'paid' then 'paid' else 'website' end, 'organic')
    returning id into pid;
  else
    insert into vendors (business_name, owner_name, phone, location, description, status, reviewed_by, reviewed_at, application_source, application_campaign)
    values (l.name, l.name, l.phone, area_txt, about, 'approved', me, now(),
      case when l.channel = 'paid' then 'paid' else 'website' end, 'organic')
    returning id into pid;
    update vendors set ref_code = coalesce(ref_code, slug, clean_code(split_part(business_name, ' ', 1), business_name, 'vendors')) where id = pid;
  end if;
  perform set_config('request.jwt.claims', coalesce(saved_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(saved_sub, ''), true);

  insert into partner_invites (code, kind, lead_id, partner_id, name, phone, created_by)
  values (new_invite_code(), k, l.id, pid, l.name, l.phone, me)
  returning * into inv;

  update leads set stage = 'won', last_contact_at = now(), updated_at = now() where id = l.id;
  update notifications set read_at = coalesce(read_at, now()) where dedupe = 'web-application:' || l.id;
  perform log_audit('partner.approved_web', case when k = 'vendor' then 'vendors' else 'resellers' end, pid, null, null, 'invite ' || inv.code);

  return jsonb_build_object('code', inv.code, 'kind', inv.kind, 'name', inv.name, 'phone', inv.phone, 'again', false);
end $function$;

create or replace function public.open_partner_invites()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
begin
  if not (is_founder() or is_marketer()) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('code', code, 'kind', kind, 'name', name, 'phone', phone, 'lead_id', lead_id,
    'created_at', created_at, 'expired', expires_at < now()) order by created_at desc)
    from partner_invites where claimed_at is null), '[]'::jsonb);
end $function$;

create or replace function public.partner_invite_info(p_code text)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $function$
declare inv partner_invites%rowtype;
begin
  select * into inv from partner_invites where code = upper(trim(p_code));
  if inv.code is null then return jsonb_build_object('found', false); end if;
  return jsonb_build_object('found', true, 'kind', inv.kind, 'first_name', split_part(trim(inv.name), ' ', 1),
    'used', inv.claimed_at is not null, 'mine', inv.claimed_by is not null and inv.claimed_by = auth.uid(),
    'expired', inv.claimed_at is null and inv.expires_at < now());
end $function$;

create or replace function public.claim_partner_invite(p_code text, p_agree boolean)
returns text language plpgsql security definer set search_path to 'public' as $function$
declare inv partner_invites%rowtype; me uuid := auth.uid(); mail text; old_id uuid; old_status text;
  saved_claims text; saved_sub text; done boolean;
begin
  if me is null then raise exception 'Please sign in first'; end if;
  if not coalesce(p_agree, false) then raise exception 'Please tick that you agree to the rules'; end if;
  select * into inv from partner_invites where code = upper(trim(p_code)) for update;
  if inv.code is null then raise exception 'This link is not valid. Ask ZaMarket for a new one.'; end if;
  if inv.claimed_at is not null then
    if inv.claimed_by = me then return inv.kind; end if;
    raise exception 'This link has already been used. Ask ZaMarket for a new one.';
  end if;
  if inv.expires_at < now() then raise exception 'This link has expired. Ask ZaMarket to send it again.'; end if;
  select email into mail from auth.users where id = me;

  if inv.kind = 'reseller' then
    select id, status::text into old_id, old_status from resellers where user_id = me;
    if old_id is not null and old_status = 'approved' then raise exception 'This account is already a ZaMarket affiliate. Sign in with a different account, or open your dashboard.'; end if;
    if old_id is not null then delete from resellers where id = old_id; end if;
    update resellers set user_id = me, email = coalesce(nullif(email, ''), mail), agreed_terms = true where id = inv.partner_id and user_id is null;
    if not found then raise exception 'This link has already been used. Ask ZaMarket for a new one.'; end if;
    update profiles set role = 'reseller' where id = me and role = 'customer';
  else
    select id, status::text into old_id, old_status from vendors where user_id = me;
    if old_id is not null and old_status = 'approved' then raise exception 'This account already has a shop on ZaMarket. Sign in with a different account, or open your dashboard.'; end if;
    if old_id is not null then delete from vendors where id = old_id; end if;
    saved_claims := current_setting('request.jwt.claims', true);
    saved_sub := current_setting('request.jwt.claim.sub', true);
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    update vendors set user_id = me, email = coalesce(nullif(email, ''), mail), agreed_terms = true where id = inv.partner_id and user_id is null;
    done := found;
    perform set_config('request.jwt.claims', coalesce(saved_claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(saved_sub, ''), true);
    if not done then raise exception 'This link has already been used. Ask ZaMarket for a new one.'; end if;
    update profiles set role = 'vendor' where id = me and role = 'customer';
  end if;

  update partner_invites set claimed_by = me, claimed_at = now() where code = inv.code;
  perform notify(case when inv.kind = 'vendor' then 'vendor_applied' else 'affiliate_applied' end,
    left(inv.name, 60) || ' made their login',
    case when inv.kind = 'vendor' then 'Their shop is ready for products.' else 'They can now share products and start the Academy.' end,
    '/admin/marketing/partners?tab=' || case when inv.kind = 'vendor' then 'sellers' else 'affiliates' end || '&open=' || inv.partner_id,
    'invite-claimed:' || inv.code);
  return inv.kind;
end $function$;

revoke all on function public.approve_web_application(uuid) from public, anon;
revoke all on function public.open_partner_invites() from public, anon;
revoke all on function public.claim_partner_invite(text, boolean) from public, anon;
revoke all on function public.new_invite_code() from public, anon, authenticated;
grant execute on function public.approve_web_application(uuid) to authenticated;
grant execute on function public.open_partner_invites() to authenticated;
grant execute on function public.claim_partner_invite(text, boolean) to authenticated;
grant execute on function public.partner_invite_info(text) to anon, authenticated;

CREATE OR REPLACE FUNCTION public.reserved_slug(p text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select p = any (array['admin','sell','vendor','vendors','login','logout','account','apply','cart','checkout','order','orders','review','reviews',
    'search','sellers','store','stores','p','r','go','free','invite','rate','about','how-it-works','protection','saved','blog','journal','categories','v','a','api','help','about','terms','privacy','contact','zamarket','deals','marketing','settings','assets','static',
    'questions','ask','motors','lunch','giveaways','find','cars','buy','grow','affiliates','agreement','agreements','join']);
$function$;
