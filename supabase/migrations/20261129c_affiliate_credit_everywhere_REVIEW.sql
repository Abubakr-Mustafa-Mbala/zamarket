-- ============================================================
-- 41. Every affiliate is credited, wherever the buyer comes in.
-- A buyer who came through an affiliate's link is now marked with that
-- affiliate when they: ask a seller's store for something (Request), start
-- checkout and stop, or claim a free offer. (Car enquiries and orders already
-- were.) And when the team records a sale by hand, who_sent(phone) tells them
-- which affiliate brought that number, so nobody is forgotten.
-- The first affiliate to bring a person keeps them; nobody is overwritten.
-- Safe to re-run.
-- ============================================================

-- Mark a lead with the affiliate whose link brought it (first one wins).
create or replace function lead_ref(p_lead uuid, p_ref text) returns void
language plpgsql security definer set search_path = public as $$
declare r resellers%rowtype;
begin
  if p_lead is null or coalesce(p_ref, '') = '' then return; end if;
  select * into r from resellers where code = lower(p_ref) and status = 'approved';
  if not found then return; end if;
  update leads set source = 'reseller:' || r.code, channel = 'reseller', updated_at = now()
   where id = p_lead and coalesce(source, '') not like 'reseller:%';
end $$;
revoke all on function lead_ref(uuid, text) from public, anon, authenticated;

-- Store requests carry the affiliate (payload.ref).
create or replace function submit_store_request(payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v vendors%rowtype;
  v_name text := left(trim(coalesce(payload->>'name', '')), 80);
  v_phone text := norm_phone(payload->>'phone');
  v_what text := left(trim(coalesce(payload->>'what', '')), 600);
  v_when text := left(trim(coalesce(payload->>'when', '')), 80);
  v_kind text := case payload->>'kind' when 'extra_day' then 'Extra lunch day' when 'event' then 'Event or group order'
    when 'special' then 'Special order' when 'big' then 'Big or group order' when 'find' then 'Something not in the shop' else 'Request' end;
  v_reply text := case payload->>'reply' when 'call' then 'a phone call' else 'WhatsApp' end;
  v_lead uuid;
begin
  select * into v from vendors where slug = lower(coalesce(payload->>'store', '')) and status = 'approved' limit 1;
  if not found then raise exception 'This shop is not taking requests right now'; end if;
  if v_name = '' then raise exception 'Please enter your name'; end if;
  if length(v_phone) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  if length(v_what) < 5 then raise exception 'Please say what you would like'; end if;
  if (select count(*) from lead_activities a join leads l on l.id = a.lead_id
      where l.phone = v_phone and a.note like 'Request%' and a.created_at > now() - interval '1 hour') >= 3 then
    raise exception 'We already have your requests. We will get back to you soon.';
  end if;
  v_lead := upsert_lead(v_name, v_phone, 'organic', left(v_kind || ' for ' || v.business_name || ': ' || v_what, 240), null, null, v.id, null, null, 'request');
  perform lead_ref(v_lead, payload->>'ref');
  insert into lead_activities (lead_id, kind, note)
  values (v_lead, 'note', left('Request (' || v_kind || ') for ' || v.business_name || coalesce(', wanted ' || nullif(v_when, ''), '') || ': ' || v_what || '. Reply by ' || v_reply || '.', 1000));
  return jsonb_build_object('reference', 'R' || right(replace(v_lead::text, '-', ''), 6));
end $$;
revoke all on function submit_store_request(jsonb) from public;
grant execute on function submit_store_request(jsonb) to anon, authenticated;

-- Checkout started and stopped: the affiliate is kept on the lead.
drop function if exists capture_checkout_lead(text, text, text, text, text);
create or replace function capture_checkout_lead(p_name text, p_phone text, p_items text, p_campaign_code text default null, p_store text default null, p_ref text default null)
returns void language plpgsql security definer set search_path = public as $$
declare c campaigns%rowtype; v uuid; l uuid;
begin
  if length(norm_phone(p_phone)) < 10 or coalesce(p_name, '') = '' then return; end if;
  if exists (select 1 from customers cu join orders o on o.customer_id = cu.id where cu.phone = norm_phone(p_phone) and o.created_at > now() - interval '15 minutes') then return; end if;
  if coalesce(p_campaign_code, '') <> '' then select * into c from campaigns where code = lower(p_campaign_code); end if;
  if coalesce(p_store, '') <> '' then select id into v from vendors where slug = lower(p_store); end if;
  l := upsert_lead(left(p_name, 80), p_phone, case when c.id is not null then campaign_channel(c) else 'organic' end,
                   left('Started checkout: ' || coalesce(p_items, ''), 200), c.id, null, coalesce(c.vendor_id, v), null, null, 'checkout');
  perform lead_ref(l, p_ref);
end $$;
grant execute on function capture_checkout_lead(text, text, text, text, text, text) to anon, authenticated;

-- A free offer claimed through an affiliate's link.
drop function if exists claim_magnet(text, text, text, text, text);
create or replace function claim_magnet(p_slug text, p_name text, p_phone text, p_email text default null, p_campaign_code text default null, p_ref text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m lead_magnets%rowtype; c campaigns%rowtype; l uuid;
begin
  select * into m from lead_magnets where slug = lower(p_slug) and status = 'live';
  if not found then raise exception 'This offer has ended'; end if;
  if coalesce(p_name, '') = '' then raise exception 'Please enter your name'; end if;
  if length(norm_phone(p_phone)) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  if coalesce(p_campaign_code, '') <> '' then select * into c from campaigns where code = lower(p_campaign_code); end if;
  l := upsert_lead(left(p_name, 80), p_phone, case when c.id is not null then campaign_channel(c) when m.campaign_id is not null then (select campaign_channel(x) from campaigns x where x.id = m.campaign_id) else 'content' end,
                   'Claimed: ' || m.name, coalesce(c.id, m.campaign_id), m.id, m.vendor_id, m.product_id, left(p_email, 120), 'lead_magnet');
  perform lead_ref(l, p_ref);
  return jsonb_build_object('type', m.delivery_type, 'value', m.delivery_value, 'name', m.name);
end $$;
grant execute on function claim_magnet(text, text, text, text, text, text) to anon, authenticated;

-- For the team recording a sale by hand: which affiliate brought this number?
-- 1) the affiliate who brought their first order (still inside the repeat-credit days),
-- 2) otherwise an affiliate's lead for this number in the last 30 days.
create or replace function who_sent(p_phone text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v text := norm_phone(p_phone); r record;
begin
  if not is_staff() or length(v) < 10 then return null; end if;
  select rs.code, rs.full_name into r
    from customers cu join resellers rs on rs.id = cu.owner_reseller_id and rs.status = 'approved'
   where cu.phone = v and coalesce(cu.owned_since, now()) > now() - (greatest(0, setting_num('reseller_credit_days')::int) || ' days')::interval;
  if found then return jsonb_build_object('code', r.code, 'name', r.full_name, 'why', 'customer'); end if;
  select rs.code, rs.full_name, l.created_at into r
    from leads l join resellers rs on rs.code = split_part(l.source, ':', 2) and rs.status = 'approved'
   where l.phone = v and l.source like 'reseller:%' and l.created_at > now() - interval '30 days'
   order by l.created_at desc limit 1;
  if found then return jsonb_build_object('code', r.code, 'name', r.full_name, 'why', 'lead', 'since', r.created_at); end if;
  return null;
end $$;
revoke all on function who_sent(text) from public, anon;
grant execute on function who_sent(text) to authenticated;
