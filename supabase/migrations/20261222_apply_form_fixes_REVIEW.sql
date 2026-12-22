-- ZaMarket affiliate form: count form starts, credit Meta ad applicants, flag possible repeat applications. 22 Dec 2026.
-- Run once in Supabase (ZaMarket project) > SQL Editor. Safe to run again. Deletes nothing.

-- 1. Form starts were never saved: track_event allowed 'apply_start' and 'apply_error', but the table's own
--    rule still refused them (every start on 22 Dec failed with traffic_events_kind_check). Let the table take them.
alter table public.traffic_events drop constraint if exists traffic_events_kind_check;
alter table public.traffic_events add constraint traffic_events_kind_check
  check (kind in ('visit', 'view', 'whatsapp', 'call', 'enquiry', 'share', 'product', 'cart', 'checkout', 'order', 'apply_start', 'apply_error'));

-- 2. Which browser sent an application (the same anonymous visitor id the site already counts visits with).
alter table public.leads add column if not exists visitor text;

-- 3. Applying without an account: a Meta or Google ad counts as paid, and a possible repeat is flagged (never blocked, nothing deleted).
drop function if exists public.apply_without_account(text, text, text, text, text, text, text);
create or replace function public.apply_without_account(p_kind text, p_name text, p_phone text, p_area text,
  p_details text default null, p_source text default null, p_campaign text default null, p_visitor text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v uuid; who text; tell text; rep text;
  src text := lower(trim(coalesce(p_source, '')));
  vis text := left(regexp_replace(coalesce(p_visitor, ''), '[^a-zA-Z0-9-]', '', 'g'), 40);
begin
  if p_kind not in ('reseller', 'vendor') then return false; end if;
  if length(norm_phone(p_phone)) < 10 or length(trim(coalesce(p_name, ''))) < 2 then return false; end if;
  who := case when p_kind = 'vendor' then 'seller' else 'affiliate' end;
  if exists (select 1 from leads where phone = norm_phone(p_phone) and source = who || '_application' and created_at > now() - interval '10 minutes') then return true; end if;

  -- a possible repeat: this phone number is already on an account, or this same browser already applied under another number
  if p_kind = 'reseller' then
    select 'same phone number as the affiliate ' || coalesce(nullif(trim(full_name), ''), code) into rep from resellers where norm_phone(phone) = norm_phone(p_phone) limit 1;
  else
    select 'same phone number as the seller ' || business_name into rep from vendors where norm_phone(phone) = norm_phone(p_phone) limit 1;
  end if;
  if rep is null and length(vis) >= 8 then
    select 'sent from the same phone or browser as ' || name || '''s application' into rep
    from leads where visitor = vis and source = who || '_application' and norm_phone(phone) <> norm_phone(p_phone)
    order by created_at desc limit 1;
  end if;

  v := upsert_lead(left(trim(p_name), 80), p_phone,
    case when src in ('metaads', 'googleads', 'paid') then 'paid' else 'organic' end,
    left('Wants to become a ZaMarket ' || who || coalesce(' · ' || nullif(trim(p_area), ''), '') || coalesce(' · ' || nullif(trim(p_details), ''), '')
      || coalesce(' · Possible repeat: ' || rep, '')
      || coalesce(' · from ' || nullif(src, ''), '') || coalesce(' / ' || nullif(trim(p_campaign), ''), ''), 300),
    (select id from campaigns where code = lower(trim(p_campaign)) and status = 'active' and goal = case when p_kind = 'vendor' then 'vendors' else 'resellers' end), null, null, null, null, who || '_application');
  if v is null then return false; end if;
  update leads set area = coalesce(nullif(left(trim(p_area), 80), ''), area), visitor = coalesce(nullif(vis, ''), visitor),
    next_follow_up = current_date, updated_at = now() where id = v;

  begin
    perform notify(case when p_kind = 'vendor' then 'vendor_applied' else 'affiliate_applied' end,
      'New ' || who || ' application: ' || left(trim(p_name), 60),
      concat_ws(' · ', nullif(trim(p_area), ''), case when rep is not null then 'possible repeat: ' || rep end, 'applied on the website, no account yet: call or WhatsApp them'),
      '/admin/marketing/partners?tab=' || case when p_kind = 'vendor' then 'sellers' else 'affiliates' end || '&open=' || v,
      'web-application:' || v);
  exception when others then null;
  end;
  select nullif(trim(both '"' from value::text), '') into tell from settings where key = 'alert_email';
  if tell is not null then
    perform queue_email(tell, 'application',
      'New ' || who || ' application: ' || left(trim(p_name), 60),
      E'Name: ' || left(trim(p_name), 80) || E'\nPhone: ' || norm_phone(p_phone) || E'\nArea: ' || coalesce(nullif(trim(p_area), ''), '-')
        || coalesce(E'\nAbout: ' || nullif(left(trim(p_details), 200), ''), '') || coalesce(E'\nCame from: ' || nullif(src, ''), '')
        || coalesce(E'\nPossible repeat: ' || rep, '')
        || E'\n\nCall or WhatsApp them today. They are in Marketing > Partners, and in Leads.',
      '/admin/leads');
  end if;
  return true;
end $$;
revoke all on function public.apply_without_account(text, text, text, text, text, text, text, text) from public;
grant execute on function public.apply_without_account(text, text, text, text, text, text, text, text) to anon, authenticated;

-- 4. Approving a website application keeps where it came from (it used to write "website / organic" for everyone).
create or replace function public.approve_web_application(p_lead uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare l leads%rowtype; k text; inv partner_invites%rowtype; pid uuid; area_txt text; about text;
  me uuid := auth.uid(); saved_claims text; saved_sub text; came text; camp text;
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
  came := coalesce(substring(coalesce(l.interest, '') from ' · from ([a-z0-9_-]+)'), case when l.channel = 'paid' then 'paid' else 'website' end);
  camp := coalesce(substring(coalesce(l.interest, '') from ' / ([A-Za-z0-9_-]+)$'), 'organic');

  saved_claims := current_setting('request.jwt.claims', true);
  saved_sub := current_setting('request.jwt.claim.sub', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if k = 'reseller' then
    insert into resellers (full_name, phone, location, experience, status, reviewed_by, reviewed_at, code, application_source, application_campaign)
    values (l.name, l.phone, area_txt, about, 'approved', me, now(),
      clean_code(split_part(l.name, ' ', 1), l.name, 'resellers'), came, camp)
    returning id into pid;
  else
    insert into vendors (business_name, owner_name, phone, location, description, status, reviewed_by, reviewed_at, application_source, application_campaign)
    values (l.name, l.name, l.phone, area_txt, about, 'approved', me, now(), came, camp)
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
end $$;

notify pgrst, 'reload schema';
