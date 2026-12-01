-- ============================================================
-- 50. The acquisition machine, joined up.
--  1. Revenue attribution: every paid order, closed vehicle deal and lunch
--     plan is traced to the engine that brought it (tracked links in our
--     messages, leads, phone numbers the buyer gave us, the page they first
--     landed on from a search engine or a backlink), with sales, ZaMarket's
--     own earnings and what each engine cost.
--  2. ABM finds businesses on the web too (the same web search as lead
--     discovery, under the same monthly limit), not only OpenStreetMap.
--  3. A daily briefing at 06:00 Lusaka covering every engine: what it found,
--     follow-ups due, costs, failures and conversions (emailed and on the bell).
--  4. Internal links across the whole marketplace (products, departments,
--     landing pages, articles), in the first HTML search engines read.
--  5. Content opportunities found from Google's data and buyer demand, each
--     with a brief for the AI blog writer.
--  6. Every newly published product is checked for SEO at once.
--  7. Named decision-makers, kept only when a public page names them in the
--     role (their own website first, then the web), always with the link.
-- Nothing is sent or published without you. Unknown stays unknown. Spending
-- shares the one monthly limit. Safe to re-run.
-- ============================================================

-- ---- Shared settings ----------------------------------------------------------
alter table public.discovery_settings add column if not exists monthly_goal_zmw numeric(14,2) not null default 8860;
alter table public.discovery_settings add column if not exists usd_zmw_rate numeric(10,4);      -- only if you set it: costs are in US$, earnings in kwacha
alter table public.discovery_settings add column if not exists briefing_hour int not null default 6 check (briefing_hour between 0 and 23);

-- Who may see ZaMarket's own earnings (not marketing staff).
create or replace function public.can_see_earnings() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'finance') from profiles where id = auth.uid()), false);
$$;
revoke all on function public.can_see_earnings() from public, anon; grant execute on function public.can_see_earnings() to authenticated;

-- Which engine a run's cost belongs to.
create or replace function public.engine_of(p_source text, p_icp uuid) returns text
language sql immutable as $$
  select case when p_icp is not null or p_source in ('osm', 'company_site', 'manual_business', 'abm_web', 'abm_people') then 'abm'
              when p_source = 'backlink_search' then 'backlink'
              when p_source in ('web_search', 'paste', 'csv') then 'discovery'
              else 'other' end;
$$;

-- ============================================================
-- 1. Revenue attribution
-- ============================================================
-- A tracked link: one short code per thing we sent (a found buyer, a business).
create table if not exists public.acq_links (
  code text primary key check (code ~ '^[a-z0-9]{6,12}$'),
  engine text not null check (engine in ('discovery', 'abm', 'find', 'seo', 'backlink', 'content')),
  ref_id uuid,
  label text,
  created_at timestamptz not null default now(),
  unique (engine, ref_id)
);
-- Someone opened a tracked link (anonymous visitor id, as in traffic counting).
create table if not exists public.acq_touches (
  id bigserial primary key,
  code text not null references acq_links(code) on delete cascade,
  visitor text not null,
  path text,
  created_at timestamptz not null default now()
);
create index if not exists acq_touches_visitor on public.acq_touches (visitor, created_at desc);
-- The visitor behind an order (sent by the checkout right after ordering).
create table if not exists public.order_touches (
  order_id uuid primary key references orders(id) on delete cascade,
  visitor text not null,
  via text,
  created_at timestamptz not null default now()
);
create index if not exists order_touches_visitor on public.order_touches (visitor);
-- The result: what brought each sale, how we know, and what it was worth.
create table if not exists public.acq_conversions (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('order', 'deal', 'lunch')),
  order_id uuid unique references orders(id) on delete cascade,
  deal_id uuid unique references deals(id) on delete cascade,
  meal_plan_id uuid unique references meal_plans(id) on delete cascade,
  number int,
  engine text not null,
  ref_id uuid,
  method text not null check (method in ('link', 'lead', 'phone', 'search', 'landing', 'article', 'backlink')),
  evidence text,
  converted_at timestamptz not null,
  paid boolean not null default false,
  sales numeric(14,2) not null default 0,
  earnings numeric(14,2),
  earnings_final boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists acq_conversions_time on public.acq_conversions (converted_at desc);

alter table public.acq_links enable row level security;
alter table public.acq_touches enable row level security;
alter table public.order_touches enable row level security;
alter table public.acq_conversions enable row level security;
revoke all on public.acq_links, public.acq_touches, public.order_touches, public.acq_conversions from anon, authenticated;
-- read through acquisition_revenue() only (earnings are filtered there)

-- A stable short code for a thing we send (created once, reused).
create or replace function public.acq_code(p_engine text, p_ref uuid, p_label text default null) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  select code into c from acq_links where engine = p_engine and ref_id = p_ref;
  if c is not null then return c; end if;
  c := substr(md5(p_engine || ':' || p_ref::text), 1, 8);
  insert into acq_links (code, engine, ref_id, label) values (c, p_engine, p_ref, left(p_label, 120)) on conflict do nothing;
  return c;
end $$;
revoke all on function public.acq_code(text, uuid, text) from public, anon, authenticated;

-- Put the tracking code on every zamarket.shop link in a message (or add one).
create or replace function public.acq_tag(p_text text, p_code text, p_path text default '/') returns text
language plpgsql immutable as $$
declare t text := coalesce(p_text, ''); u text; clean text; esc text;
begin
  if p_code is null or t = '' then return p_text; end if;
  if t ~ ('via=' || p_code) then return t; end if;
  if t ~ 'https://zamarket\.shop' then
    -- every link to us gets the code (longest first, so a short link never rewrites part of a longer one)
    for u in select x from (select distinct (regexp_matches(t, 'https://zamarket\.shop[^\s]*', 'g'))[1] as x) y order by length(x) desc loop
      clean := regexp_replace(u, '[.,;:!)]+$', '');
      if clean ~ 'via=' then continue; end if;
      esc := regexp_replace(clean, '([.\\+*?\[^\]$(){}=!<>|:&-])', '\\\1', 'g');
      t := regexp_replace(t, esc || '(?=[^A-Za-z0-9/?&=_%-]|$)', clean || case when clean ~ '\?' then '&' else '?' end || 'via=' || p_code, 'g');
    end loop;
    return t;
  end if;
  -- no link yet: add one before the opt-out line if there is one
  if t ~* 'if this isn''t for you' then
    return regexp_replace(t, '(\n\n)?(If this isn''t for you)', E'\n\nSee it here: https://zamarket.shop' || coalesce(nullif(p_path, ''), '/') || '?via=' || p_code || E'\n\n\\2', 'i');
  end if;
  return t || E'\n\nhttps://zamarket.shop' || coalesce(nullif(p_path, ''), '/') || '?via=' || p_code;
end $$;

-- Found buyers: their message carries a tracked link.
create or replace function public.discovery_tag_draft() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.draft is not null and new.draft !~ 'via=[a-z0-9]' then
    new.draft := acq_tag(new.draft, acq_code('discovery', new.id, left(coalesce(new.wants, new.evidence), 100)), case when new.kind = 'car' then '/find/car' else '/find/product' end);
  end if;
  return new;
end $$;
drop trigger if exists trg_discovery_via on public.buying_opportunities;
create trigger trg_discovery_via before insert or update of draft on public.buying_opportunities for each row execute function discovery_tag_draft();

-- Businesses (ABM): the first message carries a tracked link.
create or replace function public.abm_tag_draft() returns trigger
language plpgsql security definer set search_path = public as $$
declare off text;
begin
  if new.draft is not null and new.draft !~ 'via=[a-z0-9]' then
    select offer into off from abm_profiles where id = new.profile_id;
    new.draft := acq_tag(new.draft, acq_code('abm', new.id, new.name), case off when 'lunch' then '/lunch' when 'fleet' then '/motors' when 'vendor' then '/apply/vendor' else '/' end);
  end if;
  return new;
end $$;
drop trigger if exists trg_abm_via on public.business_accounts;
create trigger trg_abm_via before insert or update of draft on public.business_accounts for each row execute function abm_tag_draft();

-- Messages already waiting get their link now (sent ones are left alone).
update public.buying_opportunities set draft = draft where draft is not null and status = 'new';
update public.business_accounts set draft = draft where draft is not null and stage in ('discovered', 'researched', 'approved', 'channel_verified', 'message_ready');

-- The site: someone opened a tracked link (anyone may call; checked and de-duplicated).
create or replace function public.acq_touch(p_code text, p_visitor text, p_path text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c text := lower(left(regexp_replace(coalesce(p_code, ''), '[^a-zA-Z0-9]', '', 'g'), 12));
  v text := left(regexp_replace(coalesce(p_visitor, ''), '[^a-zA-Z0-9-]', '', 'g'), 40);
begin
  if length(v) < 8 or not exists (select 1 from acq_links where code = c) then return; end if;
  if auth.uid() is not null and (is_staff() or can_market()) then return; end if;   -- the team testing links is not a visitor
  if exists (select 1 from acq_touches where code = c and visitor = v and created_at > now() - interval '1 day') then return; end if;
  insert into acq_touches (code, visitor, path) values (c, v, nullif(left(regexp_replace(coalesce(p_path, ''), '[?#].*$', ''), 200), ''));
end $$;
revoke all on function public.acq_touch(text, text, text) from public; grant execute on function public.acq_touch(text, text, text) to anon, authenticated;

-- The checkout: which visitor placed this order (only within 30 minutes of it, once).
create or replace function public.acq_order_touch(p_order_number int, p_visitor text, p_via text default null) returns void
language plpgsql security definer set search_path = public as $$
declare oid uuid; v text := left(regexp_replace(coalesce(p_visitor, ''), '[^a-zA-Z0-9-]', '', 'g'), 40);
  c text := lower(left(regexp_replace(coalesce(p_via, ''), '[^a-zA-Z0-9]', '', 'g'), 12));
begin
  if length(v) < 8 then return; end if;
  select id into oid from orders where order_number = p_order_number and created_at > now() - interval '30 minutes';
  if oid is null then return; end if;
  insert into order_touches (order_id, visitor, via) values (oid, v, case when exists (select 1 from acq_links where code = c) then c end)
  on conflict (order_id) do nothing;
end $$;
revoke all on function public.acq_order_touch(int, text, text) from public; grant execute on function public.acq_order_touch(int, text, text) to anon, authenticated;

-- A phone number as written somewhere in a text ("call 0977 123 456"), as its last nine digits.
create or replace function public.phone_in(p text) returns text
language sql immutable as $$
  select phone_key(substring(coalesce(p, '') from '(\+?260[\s-]?[0-9][0-9\s-]{7,12}[0-9]|0[79][0-9][\s-]?[0-9\s-]{6,9}[0-9])'));
$$;

-- What ZaMarket keeps from an order: the sale, less our cost of goods, what
-- sellers are owed and affiliate commission. Settled orders use the real
-- settlements; until then the seller's share is worked out from the fee.
create or replace function public.acq_order_earnings(p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare o orders; cost numeric; vend numeric; comm numeric; settled boolean;
begin
  select * into o from orders where id = p_order;
  if not found then return null; end if;
  select coalesce(sum(i.unit_cost_snapshot * i.quantity), 0) into cost from order_items i join products p on p.id = i.product_id where i.order_id = o.id and i.vendor_id is null and p.owner_type = 'founder';
  settled := exists (select 1 from settlements where order_id = o.id and status::text <> 'cancelled');
  if settled then
    select coalesce(sum(net_payable), 0) into vend from settlements where order_id = o.id and status::text <> 'cancelled';
  else
    select coalesce(sum(i.line_total * (1 - coalesce(v.fee_pct_override, setting_num('marketplace_fee_pct')) / 100)), 0) into vend
    from order_items i join vendors v on v.id = i.vendor_id where i.order_id = o.id;
  end if;
  select coalesce(sum(amount), 0) into comm from commissions where order_id = o.id and status::text not in ('rejected', 'reversed');
  return jsonb_build_object('earnings', round(coalesce(o.subtotal, 0) - coalesce(o.discount, 0) - cost - vend - comm, 2), 'final', settled or (vend = 0 and o.status::text = 'completed'));
end $$;
revoke all on function public.acq_order_earnings(uuid) from public, anon, authenticated;

-- Which engine brought a buyer, given who they are (phone), when they bought,
-- and (for website orders) which visitor they were. Best evidence first:
-- a tracked link, then a lead we made, then a phone number they gave us,
-- then the page they first arrived on from a search engine or a backlink.
create or replace function public.acq_source(p_phone text, p_at timestamptz, p_visitor text default null, p_via text default null, p_order uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare pk text := phone_key(p_phone); l acq_links; r record; t traffic_events;
begin
  -- 1. a tracked link (the code they carried to checkout, or one they opened in the 30 days before)
  select * into l from acq_links where code = p_via;
  if l.code is null and p_visitor is not null then
    select k.* into l from acq_touches a join acq_links k on k.code = a.code
     where a.visitor = p_visitor and a.created_at <= p_at and a.created_at > p_at - interval '30 days' order by a.created_at desc limit 1;
  end if;
  if l.code is not null then return jsonb_build_object('engine', l.engine, 'ref', l.ref_id, 'method', 'link', 'evidence', 'Opened our tracked link (' || l.code || ')' || coalesce(': ' || l.label, '')); end if;
  -- 2. a lead linked to this order
  if p_order is not null then
    for r in select le.id from leads le where le.order_id = p_order loop
      if exists (select 1 from buying_opportunities b where b.lead_id = r.id) then return jsonb_build_object('engine', 'discovery', 'ref', (select b.id from buying_opportunities b where b.lead_id = r.id limit 1), 'method', 'lead', 'evidence', 'Lead from a found buyer, linked to this order'); end if;
      if exists (select 1 from business_accounts a where a.lead_id = r.id) then return jsonb_build_object('engine', 'abm', 'ref', (select a.id from business_accounts a where a.lead_id = r.id limit 1), 'method', 'lead', 'evidence', 'Lead from an ABM business, linked to this order'); end if;
      if exists (select 1 from buyer_requests q where q.lead_id = r.id) then return jsonb_build_object('engine', 'find', 'ref', (select q.id from buyer_requests q where q.lead_id = r.id limit 1), 'method', 'lead', 'evidence', 'Lead from a Find my car / product request'); end if;
    end loop;
  end if;
  -- 3. the same phone number, given to us before the purchase (90 days)
  if pk is not null then
    select q.id, q.created_at, coalesce(q.make || ' ' || q.model, q.wants, q.kind) as what into r from buyer_requests q
     where phone_key(q.phone) = pk and q.created_at <= p_at and q.created_at > p_at - interval '90 days' order by q.created_at desc limit 1;
    if r.id is not null then return jsonb_build_object('engine', 'find', 'ref', r.id, 'method', 'phone', 'evidence', 'Same phone as a Find my request (' || coalesce(r.what, '') || ')'); end if;
    select b.id, coalesce(b.wants, left(b.evidence, 60)) as what into r from buying_opportunities b
     where phone_in(b.contact) = pk and b.discovered_at <= p_at and b.discovered_at > p_at - interval '90 days' order by b.discovered_at desc limit 1;
    if r.id is not null then return jsonb_build_object('engine', 'discovery', 'ref', r.id, 'method', 'phone', 'evidence', 'Same phone as a buyer the machine found (' || coalesce(r.what, '') || ')'); end if;
    select a.id, a.name as what into r from business_accounts a left join leads le on le.id = a.lead_id
     where (phone_key(a.phone) = pk or phone_key(le.phone) = pk) and a.created_at <= p_at and a.stage in ('sent', 'follow_up', 'replied', 'meeting', 'proposal', 'won') order by a.updated_at desc limit 1;
    if r.id is not null then return jsonb_build_object('engine', 'abm', 'ref', r.id, 'method', 'phone', 'evidence', 'Same phone as ABM business ' || r.what); end if;
  end if;
  -- 4. how the visitor first arrived in the 30 days before buying
  if p_visitor is not null then
    select * into t from traffic_events e where e.visitor = p_visitor and e.kind = 'visit' and e.created_at <= p_at and e.created_at > p_at - interval '30 days' order by e.created_at limit 1;
    if t.id is not null then
      if t.from_site is not null and exists (select 1 from backlinks bl where bl.status = 'active' and t.from_site like '%' || bl.referring_domain) then
        return jsonb_build_object('engine', 'backlink', 'ref', (select bl.id from backlinks bl where bl.status = 'active' and t.from_site like '%' || bl.referring_domain limit 1), 'method', 'backlink', 'evidence', 'Arrived from ' || t.from_site || ', a site that links to us');
      end if;
      if t.channel = 'search' or t.from_site ~ '(^|\.)(google|bing|duckduckgo|yahoo)\.' then
        return jsonb_build_object('engine', 'seo', 'ref', (select l2.id from seo_landing_pages l2 where t.path in ('/cars/' || l2.slug, '/buy/' || l2.slug) limit 1),
          'method', case when t.path ~ '^/(cars|buy)/' then 'landing' when t.path ~ '^/blog/' then 'article' else 'search' end,
          'evidence', 'First arrived from a search engine on ' || coalesce(t.path, '/'));
      end if;
    end if;
  end if;
  return null;
end $$;
revoke all on function public.acq_source(text, timestamptz, text, text, uuid) from public, anon, authenticated;

-- Rebuild attribution for recent sales (idempotent; run on a schedule and on demand).
create or replace function public.acq_attribute(p_days int default 120) returns jsonb
language plpgsql security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 120), 730)));
  bad text[] := array['cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'];
  r record; src jsonb; e jsonb; n int := 0; d int := 0; m int := 0;
begin
  -- orders (shop, including lunch orders)
  for r in select o.*, c.phone, ot.visitor, ot.via from orders o left join customers c on c.id = o.customer_id left join order_touches ot on ot.order_id = o.id where o.created_at >= since loop
    if r.status::text = any (bad) then delete from acq_conversions where order_id = r.id; continue; end if;
    src := acq_source(r.phone, r.created_at, r.visitor, r.via, r.id);
    if src is null then delete from acq_conversions where order_id = r.id; continue; end if;
    e := acq_order_earnings(r.id);
    insert into acq_conversions (kind, order_id, number, engine, ref_id, method, evidence, converted_at, paid, sales, earnings, earnings_final)
    values ('order', r.id, r.order_number, src->>'engine', (src->>'ref')::uuid, src->>'method', src->>'evidence', r.created_at,
            r.payment_status::text = 'paid' or r.status::text in ('delivered', 'completed'), coalesce(r.subtotal, 0) - coalesce(r.discount, 0), (e->>'earnings')::numeric, (e->>'final')::boolean)
    on conflict (order_id) do update set engine = excluded.engine, ref_id = excluded.ref_id, method = excluded.method, evidence = excluded.evidence, paid = excluded.paid,
      sales = excluded.sales, earnings = excluded.earnings, earnings_final = excluded.earnings_final, updated_at = now();
    n := n + 1;
  end loop;
  -- vehicle deals closed (the sale happens off the site; the buyer's phone is on the deal)
  for r in select * from deals where status = 'closed' and coalesce(closed_at, updated_at) >= since loop
    src := acq_source(r.customer_phone, coalesce(r.closed_at, r.updated_at), null, null, null);
    if src is null then delete from acq_conversions where deal_id = r.id; continue; end if;
    insert into acq_conversions (kind, deal_id, number, engine, ref_id, method, evidence, converted_at, paid, sales, earnings, earnings_final)
    values ('deal', r.id, r.deal_number, src->>'engine', (src->>'ref')::uuid, src->>'method', src->>'evidence', coalesce(r.closed_at, r.updated_at),
            r.fee_status = 'received', coalesce(r.final_price, 0), round(coalesce(r.marketplace_amount, 0) - coalesce(r.reseller_amount, 0), 2), r.fee_status = 'received')
    on conflict (deal_id) do update set engine = excluded.engine, ref_id = excluded.ref_id, method = excluded.method, evidence = excluded.evidence, paid = excluded.paid,
      sales = excluded.sales, earnings = excluded.earnings, earnings_final = excluded.earnings_final, updated_at = now();
    d := d + 1;
  end loop;
  -- weekly lunch plans paid without a shop order (those with one are counted as orders)
  for r in select mp.* from meal_plans mp where mp.created_at >= since and mp.status <> 'cancelled' and not exists (select 1 from orders o where o.meal_plan_id = mp.id) loop
    src := acq_source(r.customer_phone, r.created_at, null, null, null);
    if src is null then delete from acq_conversions where meal_plan_id = r.id; continue; end if;
    insert into acq_conversions (kind, meal_plan_id, number, engine, ref_id, method, evidence, converted_at, paid, sales, earnings, earnings_final)
    values ('lunch', r.id, r.plan_number, src->>'engine', (src->>'ref')::uuid, src->>'method', src->>'evidence', r.created_at, r.status = 'paid', r.total,
            round(r.total * coalesce((select fee_pct_override from vendors where id = r.vendor_id), setting_num('marketplace_fee_pct')) / 100, 2), false)
    on conflict (meal_plan_id) do update set engine = excluded.engine, ref_id = excluded.ref_id, method = excluded.method, evidence = excluded.evidence, paid = excluded.paid,
      sales = excluded.sales, earnings = excluded.earnings, updated_at = now();
    m := m + 1;
  end loop;
  return jsonb_build_object('orders', n, 'deals', d, 'lunch', m);
end $$;
revoke all on function public.acq_attribute(int) from public, anon, authenticated; grant execute on function public.acq_attribute(int) to service_role;

-- The team: recalculate now.
create or replace function public.acq_recalculate() returns jsonb
language plpgsql security definer set search_path = public as $$
begin perform discovery_staff(); return acq_attribute(180); end $$;
revoke all on function public.acq_recalculate() from public, anon; grant execute on function public.acq_recalculate() to authenticated;

-- The report: per engine, what it did, what it cost and what it earned.
create or replace function public.acquisition_revenue(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  month0 timestamptz := date_trunc('month', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka';
  s discovery_settings; money boolean := can_see_earnings();
  bad text[] := array['cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'];
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into s from discovery_settings where id = 1;
  return jsonb_build_object(
    'days', p_days, 'can_see_earnings', money, 'usd_zmw_rate', s.usd_zmw_rate,
    'engines', (select jsonb_agg(x order by x->>'engine') from (
      select jsonb_build_object('engine', en,
        'activity', case en
          when 'discovery' then jsonb_build_object('found', (select count(*) from buying_opportunities where discovered_at >= since), 'contacted', (select count(*) from buying_opportunities where discovered_at >= since and status in ('contacted', 'replied', 'converted')), 'leads', (select count(*) from buying_opportunities where discovered_at >= since and status = 'converted'))
          when 'abm' then jsonb_build_object('found', (select count(*) from business_accounts where created_at >= since), 'contacted', (select count(*) from business_accounts where sent_at >= since), 'leads', (select count(*) from business_accounts where updated_at >= since and stage in ('replied', 'meeting', 'proposal', 'won')))
          when 'find' then jsonb_build_object('found', (select count(*) from buyer_requests where created_at >= since), 'contacted', (select count(distinct request_id) from buyer_matches where created_at >= since), 'leads', (select count(*) from buyer_requests where created_at >= since and lead_id is not null))
          when 'seo' then jsonb_build_object('found', (select count(distinct visitor) from traffic_events where created_at >= since and kind = 'visit' and channel = 'search'), 'contacted', null, 'leads', (select count(*) from traffic_events where created_at >= since and channel = 'search' and kind in ('whatsapp', 'call', 'enquiry')))
          when 'backlink' then jsonb_build_object('found', (select count(*) from backlinks where status = 'active'), 'contacted', (select count(*) from backlink_prospects where updated_at >= since and status in ('contacted', 'replied', 'won')), 'leads', (select count(*) from traffic_events t where t.created_at >= since and t.kind = 'visit' and exists (select 1 from backlinks b where b.status = 'active' and t.from_site like '%' || b.referring_domain)))
          else null end,
        'conversions', (select count(*) from acq_conversions where engine = en and converted_at >= since),
        'paid', (select count(*) from acq_conversions where engine = en and converted_at >= since and paid),
        'sales', (select coalesce(sum(sales), 0) from acq_conversions where engine = en and converted_at >= since and paid),
        'earnings', case when money then (select coalesce(sum(earnings), 0) from acq_conversions where engine = en and converted_at >= since and paid) end,
        'earnings_month', case when money then (select coalesce(sum(earnings), 0) from acq_conversions where engine = en and converted_at >= month0 and paid) end,
        'cost_usd', (select coalesce(sum(cost_usd), 0) from discovery_runs r where engine_of(r.source, r.icp_id) = en and r.started_at >= since),
        'cost_month_usd', (select coalesce(sum(cost_usd), 0) from discovery_runs r where engine_of(r.source, r.icp_id) = en and r.started_at >= month0)) x
      from unnest(array['discovery', 'abm', 'find', 'seo', 'backlink']) en) z),
    'totals', jsonb_build_object(
      'paid_orders', (select count(*) from orders where created_at >= since and status::text <> all (bad) and (payment_status::text = 'paid' or status::text in ('delivered', 'completed'))),
      'attributed_paid', (select count(*) from acq_conversions where converted_at >= since and paid),
      'attributed_paid_orders', (select count(*) from acq_conversions where converted_at >= since and paid and kind = 'order'),
      'earnings_attributed_month', case when money then (select coalesce(sum(earnings), 0) from acq_conversions where converted_at >= month0 and paid) end,
      'cost_month_usd', (select coalesce(sum(cost_usd), 0) from discovery_runs where started_at >= month0),
      'goal_zmw', s.monthly_goal_zmw),
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'number', number, 'engine', engine, 'method', method, 'evidence', evidence, 'at', converted_at, 'paid', paid, 'sales', sales,
                 'earnings', case when money then earnings end, 'final', earnings_final) order by converted_at desc), '[]')
               from (select * from acq_conversions where converted_at >= since order by converted_at desc limit 30) c),
    'last_run', (select max(ran_at) from automation_runs where job = 'acq_attribute')
  );
end $$;
revoke all on function public.acquisition_revenue(int) from public, anon; grant execute on function public.acquisition_revenue(int) to authenticated;

create or replace function public.save_machine_goal(p_goal numeric, p_rate numeric default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_founder() then raise exception 'Only a founder can change the goal' using errcode = '42501'; end if;
  update discovery_settings set monthly_goal_zmw = greatest(0, coalesce(p_goal, monthly_goal_zmw)), usd_zmw_rate = case when p_rate is null or p_rate <= 0 then null else p_rate end, updated_at = now() where id = 1;
end $$;
revoke all on function public.save_machine_goal(numeric, numeric) from public, anon; grant execute on function public.save_machine_goal(numeric, numeric) to authenticated;

-- ============================================================
-- 2 and 7. ABM: businesses from the web, and the people who decide
-- ============================================================
insert into public.discovery_sources (key, name, state, enabled, cost_note, notes) values
  ('abm_web', 'Web search (businesses)', 'ready', true, 'About US$0.02–0.05 per search (estimate)', 'The same web search as lead discovery, looking for real businesses of each kind in the profile''s area. A business is kept only if its own website loads and names it; facts keep their link.'),
  ('abm_people', 'Decision-makers (public pages)', 'ready', true, 'About US$0.02–0.05 per business (estimate)', 'Names the people in the roles you ask for, only when a public page (their own website first) names them in that role. The page is opened and checked; the link is kept. No personal numbers are stored.')
on conflict (key) do update set name = excluded.name, notes = excluded.notes, cost_note = excluded.cost_note;

alter table public.abm_profiles add column if not exists web_cursor int not null default 0;
alter table public.abm_profiles add column if not exists last_step text;
alter table public.business_accounts add column if not exists people_tries int not null default 0;

create table if not exists public.account_contacts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references business_accounts(id) on delete cascade,
  name text not null,
  role text not null,
  source_url text not null,
  quote text not null,                               -- the page's own words naming them in the role
  found_by text not null check (found_by in ('website', 'web_search', 'manual')),
  status text not null default 'found' check (status in ('found', 'confirmed', 'wrong', 'left')),
  created_at timestamptz not null default now(),
  unique (account_id, name)
);
alter table public.account_contacts enable row level security;
revoke all on public.account_contacts from anon;
grant select on public.account_contacts to authenticated;
drop policy if exists account_contacts_staff on public.account_contacts;
create policy account_contacts_staff on public.account_contacts for select to authenticated using (is_staff() or can_market());

-- Keep a named person (server): a name and a role, with the page that says so.
create or replace function public.abm_add_contacts(p_account uuid, p_people jsonb, p_by text) returns int
language plpgsql security definer set search_path = public as $$
declare x jsonb; n int := 0; a business_accounts; p abm_profiles; best account_contacts; first text;
begin
  if jsonb_typeof(p_people) is distinct from 'array' then return 0; end if;
  for x in select * from jsonb_array_elements(p_people) loop
    if length(trim(coalesce(x->>'name', ''))) < 4 or length(trim(coalesce(x->>'role', ''))) < 2 or coalesce(x->>'url', '') !~ '^https?://' or length(coalesce(x->>'quote', '')) < 8 then continue; end if;
    insert into account_contacts (account_id, name, role, source_url, quote, found_by)
    values (p_account, left(trim(x->>'name'), 80), left(trim(x->>'role'), 80), left(x->>'url', 400), left(x->>'quote', 300), p_by)
    on conflict (account_id, name) do nothing;
    if found then n := n + 1; end if;
  end loop;
  if n > 0 then
    insert into account_activities (account_id, kind, detail) values (p_account, 'contacts', n || ' named person(s) found (' || p_by || ')');
    -- greet the right person by first name, if the message has not gone out yet
    select * into a from business_accounts where id = p_account;
    select * into p from abm_profiles where id = a.profile_id;
    select c.* into best from account_contacts c where c.account_id = p_account and c.status in ('found', 'confirmed')
     order by (exists (select 1 from unnest(coalesce(p.roles, '{}')) r where c.role ilike '%' || split_part(r, ' ', 1) || '%')) desc, c.created_at limit 1;
    first := split_part(regexp_replace(best.name, '^(mr|mrs|ms|dr|prof|eng)\.?\s+', '', 'i'), ' ', 1);
    if best.id is not null and length(first) >= 2 and a.stage in ('discovered', 'researched', 'approved', 'channel_verified', 'message_ready') and a.draft like 'Hi ' || a.name || ' team,%' then
      update business_accounts set draft = 'Hi ' || first || ',' || substr(draft, length('Hi ' || a.name || ' team,') + 1),
        brief = coalesce(brief, '{}') || jsonb_build_object('ask_for', jsonb_build_array(best.name || ' (' || best.role || ')') || coalesce(brief->'ask_for', '[]'))
      where id = a.id;
    end if;
  end if;
  return n;
end $$;
revoke all on function public.abm_add_contacts(uuid, jsonb, text) from public, anon, authenticated;

-- The team: add, confirm or remove a person.
create or replace function public.set_account_contact(p_account uuid, p_id uuid, payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_id is null then
    if length(trim(coalesce(payload->>'name', ''))) < 3 or length(trim(coalesce(payload->>'role', ''))) < 2 then raise exception 'Enter the name and the role'; end if;
    insert into account_contacts (account_id, name, role, source_url, quote, found_by, status)
    values (p_account, left(trim(payload->>'name'), 80), left(trim(payload->>'role'), 80), coalesce(nullif(left(payload->>'url', 400), ''), 'manual'), coalesce(nullif(left(payload->>'note', 300), ''), 'Added by the team'), 'manual', 'confirmed')
    on conflict (account_id, name) do update set role = excluded.role, status = 'confirmed';
  elsif payload->>'status' = 'delete' then
    delete from account_contacts where id = p_id and account_id = p_account;
  else
    if payload->>'status' not in ('found', 'confirmed', 'wrong', 'left') then raise exception 'Unknown status'; end if;
    update account_contacts set status = payload->>'status' where id = p_id and account_id = p_account;
  end if;
  insert into account_activities (account_id, kind, detail) values (p_account, 'contacts', 'Person ' || coalesce(payload->>'status', 'added'));
end $$;
revoke all on function public.set_account_contact(uuid, uuid, jsonb) from public, anon; grant execute on function public.set_account_contact(uuid, uuid, jsonb) to authenticated;

-- Save businesses found (or researched) by a run: as before, plus people named on their site, plus the next step.
create or replace function public.abm_save(p_run uuid, p_items jsonb, p_cost numeric, p_error text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r discovery_runs; p abm_profiles; it jsonb; a business_accounts; sc jsonb; pr jsonb; nk text; dom text; is_research boolean; n_new int := 0; n_dup int := 0; n_skip int := 0; n_upd int := 0; n_people int := 0;
  web_on boolean := exists (select 1 from discovery_sources where key = 'abm_web' and enabled and state = 'ready');
begin
  select * into r from discovery_runs where id = p_run for update;
  if not found then raise exception 'Unknown run'; end if;
  if r.status <> 'running' then return jsonb_build_object('already', true); end if;
  select * into p from abm_profiles where id = r.icp_id;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    is_research := false;
    if coalesce(trim(it->>'name'), '') = '' then n_skip := n_skip + 1; continue; end if;
    if exists (select 1 from unnest(coalesce(p.disqualify, '{}')) d where length(d) > 2 and lower((it->>'name') || ' ' || coalesce(it->>'industry', '')) like '%' || lower(d) || '%') then n_skip := n_skip + 1; continue; end if;
    nk := regexp_replace(lower(it->>'name'), '[^a-z0-9]+', '', 'g');
    dom := nullif(lower(regexp_replace(regexp_replace(coalesce(it->>'website', ''), '^https?://(www\.)?', ''), '/.*$', '')), '');
    select * into a from business_accounts
     where (it->>'osm_ref' is not null and osm_ref = it->>'osm_ref') or (dom is not null and domain = dom) or (name_key = nk and coalesce(lower(area), '') = coalesce(lower(nullif(it->>'area', '')), ''))
     limit 1;
    if found then
      if it ? 'facts' and a.id = nullif(it->>'id', '')::uuid then
        update business_accounts set
          facts = (select coalesce(jsonb_agg(distinct f), '[]') from jsonb_array_elements(a.facts || coalesce(it->'facts', '[]')) f),
          phone = coalesce(a.phone, nullif(it->>'phone', '')), email = coalesce(a.email, nullif(it->>'email', '')), size_note = coalesce(a.size_note, nullif(it->>'size_note', '')),
          researched_at = now(), research_tries = a.research_tries + 1,
          stage = case when a.stage = 'discovered' then 'researched' else a.stage end, updated_at = now()
        where id = a.id returning * into a;
        n_upd := n_upd + 1; is_research := true;
      else n_dup := n_dup + 1; continue; end if;
    else
      insert into business_accounts (profile_id, name, name_key, osm_ref, domain, website, industry, address, area, phone, email, facts)
      values (p.id, left(it->>'name', 120), nk, nullif(it->>'osm_ref', ''), dom, nullif(left(it->>'website', 300), ''), nullif(left(it->>'industry', 60), ''),
              nullif(left(it->>'address', 200), ''), coalesce(nullif(left(it->>'area', 60), ''), p.area), nullif(left(it->>'phone', 40), ''), nullif(left(it->>'email', 120), ''), coalesce(it->'facts', '[]'))
      on conflict do nothing returning * into a;
      if a.id is null then n_dup := n_dup + 1; continue; end if;
      n_new := n_new + 1;
    end if;
    sc := abm_score(a, p); pr := abm_prepare(a, p);
    update business_accounts set score = (sc->>'score')::int, breakdown = sc->'breakdown', tier = (sc->>'tier')::int, brief = pr->'brief',
      draft = case when stage in ('discovered', 'researched', 'approved', 'channel_verified', 'message_ready') then pr->>'draft' else draft end,
      stage = case when stage = 'researched' then 'message_ready' else stage end,
      unverified = coalesce(p.checks, '{}')
    where id = a.id;
    if jsonb_typeof(it->'people') = 'array' then n_people := n_people + abm_add_contacts(a.id, it->'people', 'website'); end if;
    insert into account_activities (account_id, user_id, kind, detail) values (a.id, null, case when is_research then 'researched' else 'discovered' end, left(coalesce(r.source, '') || ': ' || coalesce(it->>'how', ''), 300));
  end loop;
  update discovery_runs set status = case when p_error is not null and n_new + n_upd = 0 then 'failed' else 'ok' end, found = jsonb_array_length(coalesce(p_items, '[]')),
    saved = n_new + n_upd, duplicates = n_dup, rejected = n_skip, cost_usd = greatest(0, coalesce(p_cost, 0)), error = left(p_error, 500), finished_at = now()
  where id = r.id;
  if p.id is not null and r.source <> 'manual_business' then
    update abm_profiles set running_until = null, last_step = r.source,
      fail_count = case when p_error is not null and n_new + n_upd = 0 then fail_count + 1 else 0 end,
      next_run_at = case when p_error is not null and n_new + n_upd = 0 then now() + least(interval '12 hours', interval '15 minutes' * power(2, least(fail_count, 6)))
                         -- keep going (every 20 minutes) through the kinds, the web search and the research queue; rest once a round is done
                         when r.source = 'osm' and web_on then now() + interval '20 minutes'
                         when r.source in ('osm', 'abm_web') and (p.cursor % greatest(coalesce(array_length(p.kinds, 1), 1), 1)) <> 0 then now() + interval '20 minutes'
                         when exists (select 1 from business_accounts b where b.profile_id = p.id and b.website is not null and b.stage = 'discovered' and b.research_tries < 2) then now() + interval '20 minutes'
                         when abm_people_waiting(p.id) then now() + interval '20 minutes'
                         else now() + make_interval(hours => every_hours) end
    where id = p.id;
  end if;
  update discovery_sources set last_ok_at = case when p_error is null then now() else last_ok_at end,
    last_error = case when p_error is not null then left(p_error, 300) else last_error end, last_error_at = case when p_error is not null then now() else last_error_at end
  where key = r.source;
  return jsonb_build_object('new', n_new, 'researched', n_upd, 'duplicates', n_dup, 'skipped', n_skip, 'people', n_people);
end $$;

-- Businesses worth naming the decision-maker for: researched, Tier 1 or 2, with a website, nobody named yet, not tried.
create or replace function public.abm_people_waiting(p_profile uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from discovery_sources where key = 'abm_people' and enabled and state = 'ready')
     and exists (select 1 from business_accounts b where b.profile_id = p_profile and b.tier <= 2 and b.website is not null and b.people_tries < 1 and not b.opted_out
                   and b.stage in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved')
                   and not exists (select 1 from account_contacts c where c.account_id = b.id and c.status in ('found', 'confirmed')));
$$;
revoke all on function public.abm_people_waiting(uuid) from public, anon, authenticated;

-- Start an ABM step. Steps: 'osm' (map), 'abm_web' (web search for the next kind), 'company_site' (read up to 3 websites), 'abm_people' (name decision-makers for up to 2).
create or replace function public.abm_claim(p_profile uuid, p_step text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; p abm_profiles; run uuid; reserve numeric; kind text; todo jsonb;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  if p_step not in ('osm', 'abm_web', 'company_site', 'abm_people') then return jsonb_build_object('ok', false, 'why', 'Unknown step'); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  if not exists (select 1 from discovery_sources where key = p_step and enabled and state = 'ready') then return jsonb_build_object('ok', false, 'why', 'That source is switched off'); end if;
  select * into p from abm_profiles where id = p_profile for update;
  if not found then return jsonb_build_object('ok', false, 'why', 'Profile not found'); end if;
  if p_trigger = 'schedule' and p.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Profile paused'); end if;
  if p.running_until > now() then return jsonb_build_object('ok', false, 'why', 'Already running. Try again in a few minutes.'); end if;
  if p_step = 'osm' or p_step = 'abm_web' then
    if coalesce(array_length(p.kinds, 1), 0) = 0 then return jsonb_build_object('ok', false, 'why', 'Add kinds of business to the profile'); end if;
  end if;
  if p_step = 'company_site' then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'website', website, 'area', area)), '[]') into todo from (
      select id, name, website, area from business_accounts
       where profile_id = p.id and website is not null and stage = 'discovered' and research_tries < 2 and not opted_out
       order by score desc, created_at limit 3) z;
    if jsonb_array_length(todo) = 0 then return jsonb_build_object('ok', false, 'why', 'Nothing waiting to be researched (no new businesses with a website)'); end if;
  elsif p_step = 'abm_people' then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'website', website, 'area', area)), '[]') into todo from (
      select b.id, b.name, b.website, b.area from business_accounts b
       where b.profile_id = p.id and b.tier <= 2 and b.website is not null and b.people_tries < 1 and not b.opted_out
         and b.stage in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved')
         and not exists (select 1 from account_contacts c where c.account_id = b.id and c.status in ('found', 'confirmed'))
       order by b.tier, b.score desc limit 2) z;
    if jsonb_array_length(todo) = 0 then return jsonb_build_object('ok', false, 'why', 'No Tier 1 or 2 business is waiting for a named contact'); end if;
  end if;
  reserve := case p_step when 'company_site' then 0.01 when 'abm_web' then s.reserve_usd when 'abm_people' then s.reserve_usd * jsonb_array_length(todo) else 0 end;
  -- one monthly limit for every engine
  if discovery_spent(null) + reserve > s.monthly_budget_usd then return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached.'); end if;
  if reserve > 0 and (select coalesce(sum(cost_usd), 0) from discovery_runs where icp_id = p.id and started_at >= date_trunc('month', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka') + reserve > p.max_cost_month_usd then
    return jsonb_build_object('ok', false, 'why', 'This profile''s monthly limit is reached.');
  end if;
  if p_step = 'osm' then
    kind := p.kinds[1 + (p.cursor % array_length(p.kinds, 1))];
    update abm_profiles set cursor = cursor + 1 where id = p.id;
  elsif p_step = 'abm_web' then
    kind := p.kinds[1 + (p.web_cursor % array_length(p.kinds, 1))];
    update abm_profiles set web_cursor = web_cursor + 1 where id = p.id;
  elsif p_step = 'company_site' then
    update business_accounts set research_tries = research_tries + 1 where id in (select (x->>'id')::uuid from jsonb_array_elements(todo) x);
  else
    update business_accounts set people_tries = people_tries + 1 where id in (select (x->>'id')::uuid from jsonb_array_elements(todo) x);
  end if;
  update abm_profiles set running_until = now() + interval '4 minutes' where id = p.id;
  insert into discovery_runs (icp_id, source, trigger, query, cost_usd, started_by) values (p.id, p_step, case when p_trigger = 'schedule' then 'schedule' else 'manual' end, coalesce(kind, case p_step when 'abm_people' then 'decision-makers' else 'research' end), reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'step', p_step, 'kind', kind, 'todo', todo, 'profile', to_jsonb(p));
end $$;

-- Profiles due, and their next step: research waiting, then names, then the map and the web in turn.
create or replace function public.abm_due() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'step',
           case when exists (select 1 from business_accounts a where a.profile_id = p.id and a.website is not null and a.stage = 'discovered' and a.research_tries < 2)
                 and exists (select 1 from discovery_sources where key = 'company_site' and enabled) then 'company_site'
                when abm_people_waiting(p.id) then 'abm_people'
                when exists (select 1 from discovery_sources where key = 'abm_web' and enabled and state = 'ready')
                 and (p.last_step = 'osm' or not exists (select 1 from discovery_sources where key = 'osm' and enabled)) then 'abm_web'
                else 'osm' end)), '[]')
  from (select * from abm_profiles where status = 'active' and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now()
          and exists (select 1 from discovery_settings where id = 1 and enabled) order by next_run_at limit 2) p;
$$;

-- Names found by a decision-maker search (server).
create or replace function public.abm_save_people(p_run uuid, p_items jsonb, p_cost numeric, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r discovery_runs; it jsonb; n int := 0;
begin
  select * into r from discovery_runs where id = p_run for update;
  if not found then raise exception 'Unknown run'; end if;
  if r.status <> 'running' then return jsonb_build_object('already', true); end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    if exists (select 1 from business_accounts where id = (it->>'id')::uuid and profile_id = r.icp_id) then
      n := n + abm_add_contacts((it->>'id')::uuid, it->'people', 'web_search');
    end if;
  end loop;
  update discovery_runs set status = case when p_error is not null and n = 0 then 'failed' else 'ok' end, found = n, saved = n, cost_usd = greatest(0, coalesce(p_cost, 0)), error = left(p_error, 500), finished_at = now() where id = r.id;
  update abm_profiles set running_until = null, last_step = 'abm_people',
    fail_count = case when p_error is not null and n = 0 then fail_count + 1 else 0 end,
    next_run_at = case when p_error is not null and n = 0 then now() + least(interval '12 hours', interval '15 minutes' * power(2, least(fail_count, 6)))
                       when abm_people_waiting(id) then now() + interval '20 minutes' else now() + interval '30 minutes' end
  where id = r.icp_id;
  update discovery_sources set last_ok_at = case when p_error is null then now() else last_ok_at end,
    last_error = case when p_error is not null then left(p_error, 300) else last_error end, last_error_at = case when p_error is not null then now() else last_error_at end
  where key = 'abm_people';
  return jsonb_build_object('people', n);
end $$;

revoke all on function public.abm_save(uuid, jsonb, numeric, text) from public, anon, authenticated; grant execute on function public.abm_save(uuid, jsonb, numeric, text) to service_role;
revoke all on function public.abm_save_people(uuid, jsonb, numeric, text) from public, anon, authenticated; grant execute on function public.abm_save_people(uuid, jsonb, numeric, text) to service_role;
revoke all on function public.abm_claim(uuid, text, text) from public, anon; grant execute on function public.abm_claim(uuid, text, text) to authenticated, service_role;
revoke all on function public.abm_due() from public, anon, authenticated; grant execute on function public.abm_due() to service_role;

-- ============================================================
-- 6. Every newly published product is checked at once
-- ============================================================
insert into public.automation_jobs (key, name, every_minutes) values
  ('seo_new_pages', 'Check newly published listings as Google sees them', 60),
  ('content_discover', 'Find content opportunities and write briefs', 1440),
  ('acq_attribute', 'Trace sales to the engine that brought them', 360),
  ('daily_briefing', 'Daily briefing', 1440)
on conflict (key) do update set name = excluded.name;
-- the briefing is due at the next 06:00 in Lusaka
update public.automation_jobs set next_run_at = ((lusaka_date(now()) + case when extract(hour from now() at time zone 'Africa/Lusaka') >= 6 then 1 else 0 end)::timestamp + interval '6 hours') at time zone 'Africa/Lusaka'
where key = 'daily_briefing' and last_ok_at is null;

-- The address search engines use for a product (as the site's canonical).
create or replace function public.product_url(p products) returns text
language sql stable security definer set search_path = public as $$
  select 'https://zamarket.shop/' || coalesce((select v.slug || '/' from vendors v where v.id = p.vendor_id and v.status = 'approved' and v.slug is not null), 'p/') || p.slug;
$$;

-- Pages the server will fetch and check like Google (new listings go first).
create table if not exists public.seo_check_queue (
  url text primary key,
  product_id uuid references products(id) on delete cascade,
  queued_at timestamptz not null default now(),
  checked_at timestamptz
);
alter table public.seo_check_queue enable row level security;
revoke all on public.seo_check_queue from anon, authenticated;

-- What can be checked from the listing itself, the moment it goes live.
create or replace function public.seo_check_product(p_id uuid) returns int
language plpgsql security definer set search_path = public as $$
declare p products; v_url text; iss jsonb := '[]'; v jsonb; desc_len int; n int;
begin
  select * into p from products where id = p_id;
  if not found then return 0; end if;
  v_url := product_url(p);
  if p.status <> 'published' then
    update seo_issues set status = 'fixed', fixed_at = now() where seo_issues.url = product_url(p) and status = 'open' and kind like 'listing_%';
    return 0;
  end if;
  v := p.page->'vehicle';
  desc_len := length(coalesce(nullif(p.page->'seo'->>'description', ''), p.description, ''));
  if length(coalesce(p.name, '')) < 8 then iss := iss || jsonb_build_object('kind', 'listing_short_name', 'severity', 'high', 'detail', 'The name is too short to rank: say what it is (brand, model, size)'); end if;
  if length(coalesce(p.page->'seo'->>'title', p.name)) > 70 then iss := iss || jsonb_build_object('kind', 'listing_long_title', 'severity', 'low', 'detail', 'The search title is over 70 characters; Google cuts it'); end if;
  if p.offering_type is distinct from 'vehicle' and desc_len < 70 then iss := iss || jsonb_build_object('kind', 'listing_no_description', 'severity', case when desc_len = 0 then 'high' else 'medium' end, 'detail', case when desc_len = 0 then 'No description: Google has nothing to show under the title' else 'The description is only ' || desc_len || ' characters (aim for 70–160)' end); end if;
  if not exists (select 1 from unnest(coalesce(p.images, '{}')) i where i ~ '^https://') then iss := iss || jsonb_build_object('kind', 'listing_no_image', 'severity', 'high', 'detail', 'No photo: product results in Google need an image'); end if;
  if p.price is null or p.price <= 0 then iss := iss || jsonb_build_object('kind', 'listing_no_price', 'severity', 'high', 'detail', 'No price: the product data has no offer'); end if;
  if p.offering_type is distinct from 'vehicle' and nullif(trim(coalesce(p.category, '')), '') is null then iss := iss || jsonb_build_object('kind', 'listing_no_category', 'severity', 'medium', 'detail', 'No department: it cannot appear on department pages or be linked from them'); end if;
  if p.offering_type = 'vehicle' and (nullif(v->>'make', '') is null or nullif(v->>'model', '') is null or nullif(v->>'year', '') is null) then
    iss := iss || jsonb_build_object('kind', 'listing_vehicle_details', 'severity', 'medium', 'detail', 'Make, model or year missing: the car cannot match searches, landing pages or buyer requests');
  end if;
  if p.slug ~ '[0-9a-f]{8}-[0-9a-f]{4}-' then iss := iss || jsonb_build_object('kind', 'listing_bad_address', 'severity', 'medium', 'detail', 'The web address contains an internal code; use words'); end if;
  if exists (select 1 from products o where o.id <> p.id and o.status = 'published' and lower(o.name) = lower(p.name)) then iss := iss || jsonb_build_object('kind', 'listing_duplicate_name', 'severity', 'low', 'detail', 'Another live listing has exactly the same name; make each one distinct'); end if;
  for v in select * from jsonb_array_elements(iss) loop
    insert into seo_issues (url, kind, severity, detail) values (v_url, v->>'kind', v->>'severity', v->>'detail')
    on conflict (url, kind) do update set last_seen = now(), detail = excluded.detail, severity = excluded.severity, status = 'open', fixed_at = null;
  end loop;
  update seo_issues set status = 'fixed', fixed_at = now() where seo_issues.url = v_url and status = 'open' and kind like 'listing_%'
    and kind not in (select x->>'kind' from jsonb_array_elements(iss) x);
  -- and the real page, fetched the way Google does, within the hour
  insert into seo_check_queue (url, product_id) values (v_url, p.id) on conflict (url) do update set queued_at = now(), checked_at = null;
  n := jsonb_array_length(iss);
  return n;
end $$;
revoke all on function public.seo_check_product(uuid) from public, anon, authenticated;

create or replace function public.seo_on_publish() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'published' and (tg_op = 'INSERT' or old.status is distinct from 'published'
      or old.name is distinct from new.name or old.description is distinct from new.description or old.images is distinct from new.images
      or old.price is distinct from new.price or old.category is distinct from new.category or old.page is distinct from new.page or old.slug is distinct from new.slug) then
    perform seo_check_product(new.id);
  elsif tg_op = 'UPDATE' and old.status = 'published' and new.status <> 'published' then
    perform seo_check_product(new.id);
  end if;
  return null;
exception when others then return null;   -- a check must never stop a product being saved
end $$;
drop trigger if exists trg_seo_on_publish on public.products;
create trigger trg_seo_on_publish after insert or update on public.products for each row execute function seo_on_publish();

-- The server takes the queue (pages to fetch), oldest first.
create or replace function public.seo_queue_take(p_limit int default 15) returns jsonb
language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(url), '[]') from (select url from seo_check_queue where checked_at is null order by queued_at limit greatest(1, least(p_limit, 30))) q;
$$;
create or replace function public.seo_queue_done(p_urls jsonb) returns void
language sql security definer set search_path = public as $$
  update seo_check_queue set checked_at = now() where url in (select jsonb_array_elements_text(coalesce(p_urls, '[]')));
  delete from seo_check_queue where checked_at < now() - interval '30 days';
$$;
revoke all on function public.seo_queue_take(int) from public, anon, authenticated; grant execute on function public.seo_queue_take(int) to service_role;
revoke all on function public.seo_queue_done(jsonb) from public, anon, authenticated; grant execute on function public.seo_queue_done(jsonb) to service_role;

-- ============================================================
-- 4. Internal links across the marketplace
-- ============================================================
-- For any product page: the landing pages it appears on, its department page,
-- its seller's shop, and related live listings. Public facts only.
create or replace function public.page_links(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p products; vend text; out jsonb := '[]'; l record; dept text;
begin
  select * into p from products where slug = lower(p_slug) and status in ('published', 'out_of_stock');
  if not found then return '[]'; end if;
  if p.vendor_id is not null and not exists (select 1 from vendors where id = p.vendor_id and status = 'approved') then return '[]'; end if;
  -- landing pages that list it (cars: make, model, body, price band; products: department)
  for l in select lp.slug, lp.kind, lp.h1 from seo_landing_pages lp where lp.status = 'published'
           and lp.kind = case when p.offering_type = 'vehicle' then 'cars' else 'products' end
           and exists (select 1 from jsonb_array_elements(seo_items(lp.filter, lp.kind, 200)) x where x->>'slug' = p.slug)
           and jsonb_array_length(seo_items(lp.filter, lp.kind, lp.min_items)) >= lp.min_items
           order by length(lp.h1) limit 6 loop
    out := out || jsonb_build_object('url', '/' || case when l.kind = 'cars' then 'cars' else 'buy' end || '/' || l.slug, 'label', l.h1, 'type', 'landing');
  end loop;
  if p.offering_type = 'vehicle' then
    out := out || jsonb_build_object('url', '/motors', 'label', 'All vehicles on ZaMarket Motors', 'type', 'department');
  elsif nullif(p.category, '') is not null then
    dept := p.category;
    out := out || jsonb_build_object('url', '/search?cat=' || replace(replace(dept, '&', '%26'), ' ', '%20'), 'label', 'More ' || lower(dept), 'type', 'department');
  end if;
  select v.business_name || '|' || v.slug into vend from vendors v where v.id = p.vendor_id and v.status = 'approved' and v.slug is not null;
  if vend is not null then out := out || jsonb_build_object('url', '/' || split_part(vend, '|', 2), 'label', 'Shop: ' || split_part(vend, '|', 1), 'type', 'store'); end if;
  -- related live listings: same make (cars) or department (products), nearest price first
  out := out || coalesce((select jsonb_agg(jsonb_build_object('url', '/p/' || r.slug, 'label', r.name, 'type', 'product')) from (
      select o.slug, o.name from products o
      where o.id <> p.id and o.status = 'published' and not coalesce(o.lunch_only, false)
        and (o.vendor_id is null or exists (select 1 from vendors v where v.id = o.vendor_id and v.status = 'approved'))
        and case when p.offering_type = 'vehicle' then o.offering_type = 'vehicle' and lower(coalesce(o.page->'vehicle'->>'make', '')) = lower(coalesce(p.page->'vehicle'->>'make', '~'))
                 else o.offering_type is distinct from 'vehicle' and lower(coalesce(o.category, '')) = lower(coalesce(p.category, '~')) end
      order by abs(coalesce(o.price, 0) - coalesce(p.price, 0)) limit 6) r), '[]');
  return out;
end $$;
revoke all on function public.page_links(text) from public; grant execute on function public.page_links(text) to anon, authenticated;

-- For an article: live landing pages and departments whose subject it mentions.
create or replace function public.article_links(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  with post as (select lower(coalesce(title, '') || ' ' || coalesce(keyword, '') || ' ' || left(coalesce(body, ''), 4000)) t from posts where slug = p_slug and status = 'published')
  select coalesce(jsonb_agg(x), '[]') from (
    select jsonb_build_object('url', '/' || case when l.kind = 'cars' then 'cars' else 'buy' end || '/' || l.slug, 'label', l.h1, 'type', 'landing') x
    from seo_landing_pages l, post
    where l.status = 'published'
      and ((l.filter->>'make' is not null and post.t like '%' || lower(l.filter->>'make') || '%' and (l.filter->>'model' is null or post.t like '%' || lower(l.filter->>'model') || '%'))
        or (l.filter->>'category' is not null and post.t like '%' || lower(l.filter->>'category') || '%')
        or (l.filter->>'body' is not null and post.t like '%' || lower(split_part(l.filter->>'body', ' ', 1)) || '%'))
      and jsonb_array_length(seo_items(l.filter, l.kind, l.min_items)) >= l.min_items
    limit 6) z;
$$;
revoke all on function public.article_links(text) from public; grant execute on function public.article_links(text) to anon, authenticated;

-- Landing pages link to each other across the site (same kind first, then the rest).
create or replace function public.landing_page(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('slug', l.slug, 'kind', l.kind, 'title', l.title, 'h1', l.h1, 'description', l.description, 'intro', l.intro, 'faq', l.faq, 'filter', l.filter,
    'items', seo_items(l.filter, l.kind), 'updated_at', l.updated_at,
    'related', (select coalesce(jsonb_agg(jsonb_build_object('slug', r.slug, 'h1', r.h1, 'kind', r.kind) order by (r.kind <> l.kind), r.h1), '[]') from (
        select * from seo_landing_pages r where r.status = 'published' and r.slug <> l.slug
          and jsonb_array_length(seo_items(r.filter, r.kind, r.min_items)) >= r.min_items
        order by (r.kind <> l.kind), (r.filter->>'make' is not distinct from l.filter->>'make') desc, r.h1 limit 12) r))
  from seo_landing_pages l where l.slug = lower(p_slug) and l.status = 'published';
$$;
revoke all on function public.landing_page(text) from public; grant execute on function public.landing_page(text) to anon, authenticated;

-- How well the site links to itself (for the SEO screen and the briefing).
create or replace function public.seo_links_report() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare live int; covered int; out jsonb;
begin
  if not (is_staff() or can_market()) then return null; end if;
  select count(*) into live from products where status = 'published' and not coalesce(lunch_only, false);
  select count(distinct x->>'slug') into covered from seo_landing_pages l, jsonb_array_elements(seo_items(l.filter, l.kind, 200)) x where l.status = 'published';
  out := jsonb_build_object('live_products', live, 'on_landing_pages', covered,
    'no_department', (select count(*) from products where status = 'published' and offering_type is distinct from 'vehicle' and not coalesce(lunch_only, false) and nullif(trim(coalesce(category, '')), '') is null),
    'departments_without_page', (select coalesce(jsonb_agg(jsonb_build_object('department', category, 'live', c) order by c desc), '[]') from (
        select * from (select category, count(*) c from products where status = 'published' and offering_type is distinct from 'vehicle' and not coalesce(lunch_only, false) and nullif(category, '') is not null
        group by category) g where not exists (select 1 from seo_landing_pages l where l.status = 'published' and lower(l.filter->>'category') = lower(g.category))) d),
    'makes_without_page', (select coalesce(jsonb_agg(jsonb_build_object('make', mk, 'live', c) order by c desc), '[]') from (
        select mk, c from (select page->'vehicle'->>'make' mk, count(*) c from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'make', '') is not null group by 1) g
        where not exists (select 1 from seo_landing_pages l where l.status = 'published' and lower(l.filter->>'make') = lower(g.mk))) m));
  return out;
end $$;
revoke all on function public.seo_links_report() from public, anon; grant execute on function public.seo_links_report() to authenticated;

-- ============================================================
-- 5. Content opportunities and SEO briefs
-- ============================================================
create table if not exists public.content_opportunities (
  id uuid primary key default gen_random_uuid(),
  topic_key text not null unique,
  topic text not null,
  keyword text not null,
  intent text,
  kind text not null check (kind in ('answer', 'guide', 'buyer_guide', 'comparison')),
  source text not null check (source in ('search_console', 'demand', 'discovery', 'stock')),
  why text not null,
  evidence jsonb not null default '{}',
  score int not null default 0,
  brief jsonb,
  status text not null default 'new' check (status in ('new', 'planned', 'written', 'ignored')),
  post_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.content_opportunities enable row level security;
revoke all on public.content_opportunities from anon;
grant select on public.content_opportunities to authenticated;
drop policy if exists content_opportunities_staff on public.content_opportunities;
create policy content_opportunities_staff on public.content_opportunities for select to authenticated using (is_staff() or can_market());

-- A brief for the writer: the phrase, the questions people really search, an
-- outline, the pages to link to, what our live stock shows, and what must
-- not be invented. Built from our own data only.
create or replace function public.content_brief(p_topic text, p_keyword text, p_kind text, p_make text default null, p_model text default null, p_area text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare main text := lower(coalesce(p_model, p_make, split_part(regexp_replace(p_keyword, '^(how|what|which|where|best|buy|buying|cheap|price of|prices of)\s+', '', 'i'), ' ', 1)));
  thing text := coalesce(nullif(trim(concat_ws(' ', p_make, p_model)), ''), p_topic);
  related jsonb; questions jsonb; links jsonb; stock jsonb; outline jsonb; titles jsonb; cars boolean := p_make is not null;
begin
  select coalesce(jsonb_agg(q order by imp desc), '[]') into related from (
    select query q, sum(impressions) imp from search_performance where day > current_date - 90 and lower(query) like '%' || main || '%' and lower(query) <> lower(p_keyword) group by query order by 2 desc limit 8) x;
  select coalesce(jsonb_agg(q), '[]') into questions from (
    select distinct query q from search_performance where day > current_date - 90 and lower(query) like '%' || main || '%' and query ~* '^(how|what|which|where|why|is|are|can|does|should|when)\s' limit 8) x;
  select coalesce(jsonb_agg(l), '[]') into links from (
    (select jsonb_build_object('url', 'https://zamarket.shop/' || case when kind = 'cars' then 'cars' else 'buy' end || '/' || slug, 'anchor', h1) l
    from seo_landing_pages where status = 'published' and (lower(h1) like '%' || main || '%' or lower(coalesce(filter->>'make', '')) = lower(coalesce(p_make, '~')))
      and jsonb_array_length(seo_items(filter, kind, min_items)) >= min_items limit 4)
    union all
    (select jsonb_build_object('url', 'https://zamarket.shop/p/' || slug, 'anchor', name) from products
    where status = 'published' and not coalesce(lunch_only, false) and lower(name) like '%' || main || '%'
      and (vendor_id is null or exists (select 1 from vendors v where v.id = vendor_id and v.status = 'approved')) limit 4)) z(l);
  links := links || jsonb_build_array(jsonb_build_object('url', 'https://zamarket.shop/find/' || case when cars then 'car' else 'product' end, 'anchor', case when cars then 'Tell us the car you want (Find my car)' else 'Tell us what you are looking for' end));
  select jsonb_build_object('live_listings', count(*), 'lowest', min(price), 'highest', max(price)) into stock from products
   where status = 'published' and not coalesce(lunch_only, false) and lower(name || ' ' || coalesce(page->'vehicle'->>'make', '') || ' ' || coalesce(page->'vehicle'->>'model', '')) like '%' || main || '%';
  titles := case p_kind
    when 'buyer_guide' then jsonb_build_array('Buying a ' || thing || ' in Zambia: what to check before you pay', thing || ' in Zambia: prices, versions and what to look for', 'Looking for a ' || thing || '? A buyer''s checklist for Zambia')
    when 'comparison' then jsonb_build_array(initcap(p_keyword) || ': how to choose', initcap(p_keyword) || ' compared, for buyers in Zambia')
    when 'answer' then jsonb_build_array(initcap(p_keyword), initcap(p_keyword) || ' (answered for Zambia)')
    else jsonb_build_array(initcap(p_keyword) || ': a practical guide for ' || coalesce(p_area, 'Lusaka'), 'Where to buy ' || p_topic || ' in ' || coalesce(p_area, 'Lusaka')) end;
  outline := case p_kind
    when 'buyer_guide' then jsonb_build_array(
        'Who the ' || thing || ' suits (use, seats, running costs: state only what you can source)',
        'Versions you will see in Zambia (check each one against the maker or a trusted source)',
        'What to check before paying: papers, service history, a test drive, an independent inspection',
        'Prices on ZaMarket right now (only from our live listings, with the date)',
        'How buying through ZaMarket works: viewing before paying',
        'Not listed yet? Find my car')
    when 'comparison' then jsonb_build_array('What matters when choosing', 'The options side by side (facts with sources)', 'Which one fits which buyer', 'What is on ZaMarket now', 'How to order')
    when 'answer' then jsonb_build_array('The short answer (first paragraph)', 'The details, step by step', 'Common mistakes', 'Where ZaMarket fits in (only if it genuinely helps)')
    else jsonb_build_array('What to look for', 'Where to buy in ' || coalesce(p_area, 'Lusaka') || ' (including ZaMarket)', 'Prices you can expect (only from live listings or a cited source)', 'Delivery, payment and returns on ZaMarket', 'Still looking? Tell us what you want') end;
  return jsonb_build_object(
    'keyword', p_keyword, 'title_options', titles, 'secondary', related, 'questions', questions, 'outline', outline, 'internal_links', links,
    'our_stock', stock, 'audience', 'Buyers in ' || coalesce(p_area, 'Zambia'), 'length', case when p_kind = 'answer' then '600–900 words' else '900–1,400 words' end,
    'cta', case when cars then 'Link the live listings, then Find my car' else 'Link the live products, then Find my product' end,
    'rules', jsonb_build_array('Every price, specification or rule must come from our live listings (with the date) or a source you link to', 'No invented reviews, discounts, scarcity or results', 'Do not promise that something is in stock', 'Answer the questions people search, in plain words, before selling anything'));
end $$;
revoke all on function public.content_brief(text, text, text, text, text, text) from public, anon, authenticated;

-- Find what is worth writing (free: Google's data and our own demand).
create or replace function public.content_discover() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; key text;
begin
  -- 1. Google shows us for a question or comparison, but we are not on page 1 (or nobody clicks)
  for r in select query, sum(impressions) imp, sum(clicks) clk, round(sum(position * impressions) / nullif(sum(impressions), 0), 1) pos
           from search_performance where day > current_date - 28 group by query having sum(impressions) >= 10 loop
    if keyword_intent(r.query) not in ('informational', 'commercial') then continue; end if;
    if r.pos <= 5 and r.clk > 0 then continue; end if;
    key := 'q:' || regexp_replace(lower(r.query), '[^a-z0-9]+', '', 'g');
    insert into content_opportunities (topic_key, topic, keyword, intent, kind, source, why, evidence, score, brief)
    values (key, r.query, lower(r.query), keyword_intent(r.query), case when keyword_intent(r.query) = 'commercial' then 'comparison' else 'answer' end, 'search_console',
      'Google showed us ' || r.imp || ' times in 28 days for this (average position ' || r.pos || ', ' || r.clk || ' clicks): a page that answers it can win those clicks',
      jsonb_build_object('impressions', r.imp, 'clicks', r.clk, 'position', r.pos), least(100, 20 + (r.imp / 5)::int),
      content_brief(r.query, lower(r.query), case when keyword_intent(r.query) = 'commercial' then 'comparison' else 'answer' end))
    on conflict (topic_key) do update set evidence = excluded.evidence, why = excluded.why, score = excluded.score, brief = excluded.brief, updated_at = now()
      where content_opportunities.status in ('new', 'planned');
    n := n + 1;
  end loop;
  -- 2. Buyers ask for a car we do not have: a buyer's guide brings the next ones to us
  for r in select initcap(make) mk, initcap(model) md, count(*) c from buyer_requests where kind = 'car' and status = 'open' and nullif(make, '') is not null group by 1, 2 loop
    key := 'car:' || regexp_replace(lower(concat_ws(' ', r.mk, r.md)), '[^a-z0-9]+', '', 'g');
    insert into content_opportunities (topic_key, topic, keyword, intent, kind, source, why, evidence, score, brief)
    values (key, concat_ws(' ', r.mk, r.md), lower(concat_ws(' ', r.mk, r.md)) || ' for sale in zambia', 'commercial', 'buyer_guide', 'demand',
      r.c || ' open Find my car request' || case when r.c > 1 then 's' else '' end || ' for this: people are looking for it now',
      jsonb_build_object('requests', r.c), least(100, 30 + 15 * r.c), content_brief(concat_ws(' ', r.mk, r.md), lower(concat_ws(' ', r.mk, r.md)) || ' for sale in zambia', 'buyer_guide', r.mk, r.md))
    on conflict (topic_key) do update set evidence = excluded.evidence, why = excluded.why, score = greatest(content_opportunities.score, excluded.score), brief = excluded.brief, updated_at = now()
      where content_opportunities.status in ('new', 'planned');
    n := n + 1;
  end loop;
  -- 3. The machine keeps finding people asking for the same thing on the web
  for r in select kind, initcap(coalesce(make, '')) mk, initcap(coalesce(model, '')) md, lower(left(coalesce(nullif(make || ' ' || model, ' '), wants), 60)) w, count(*) c
           from buying_opportunities where discovered_at > now() - interval '60 days' and status <> 'not_buyer' and coalesce(nullif(make, ''), nullif(wants, '')) is not null
           group by 1, 2, 3, 4 having count(*) >= 2 loop
    key := case when r.kind = 'car' and r.mk <> '' then 'car:' || regexp_replace(lower(trim(r.mk || ' ' || r.md)), '[^a-z0-9]+', '', 'g') else 'want:' || regexp_replace(r.w, '[^a-z0-9]+', '', 'g') end;
    insert into content_opportunities (topic_key, topic, keyword, intent, kind, source, why, evidence, score, brief)
    values (key, coalesce(nullif(trim(r.mk || ' ' || r.md), ''), r.w), case when r.kind = 'car' then lower(trim(r.mk || ' ' || r.md)) || ' for sale in zambia' else 'where to buy ' || r.w || ' in lusaka' end,
      'commercial', case when r.kind = 'car' then 'buyer_guide' else 'guide' end, 'discovery',
      r.c || ' people posted on the web in 60 days that they want this', jsonb_build_object('posts', r.c), least(100, 25 + 10 * r.c),
      content_brief(coalesce(nullif(trim(r.mk || ' ' || r.md), ''), r.w), case when r.kind = 'car' then lower(trim(r.mk || ' ' || r.md)) || ' for sale in zambia' else 'where to buy ' || r.w || ' in lusaka' end,
        case when r.kind = 'car' then 'buyer_guide' else 'guide' end, nullif(r.mk, ''), nullif(r.md, '')))
    on conflict (topic_key) do update set evidence = content_opportunities.evidence || excluded.evidence, why = content_opportunities.why || '; ' || excluded.why,
      score = least(100, content_opportunities.score + 10), updated_at = now()
      where content_opportunities.status in ('new', 'planned') and content_opportunities.source <> 'discovery';
    n := n + 1;
  end loop;
  -- 4. Makes we stock well but have never written about
  for r in select initcap(page->'vehicle'->>'make') mk, count(*) c from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'make', '') is not null group by 1 having count(*) >= 3 loop
    key := 'make:' || regexp_replace(lower(r.mk), '[^a-z0-9]+', '', 'g');
    if exists (select 1 from posts where status = 'published' and lower(title || ' ' || coalesce(keyword, '')) like '%' || lower(r.mk) || '%') then continue; end if;
    insert into content_opportunities (topic_key, topic, keyword, intent, kind, source, why, evidence, score, brief)
    values (key, r.mk || ' cars', 'buying a ' || lower(r.mk) || ' in zambia', 'commercial', 'buyer_guide', 'stock', r.c || ' live ' || r.mk || ' listings and no article about them yet',
      jsonb_build_object('live', r.c), least(60, 15 + 3 * r.c), content_brief(r.mk || ' cars', 'buying a ' || lower(r.mk) || ' in zambia', 'buyer_guide', r.mk, null))
    on conflict (topic_key) do nothing;
    n := n + 1;
  end loop;
  -- written already? (a published article for the same phrase)
  update content_opportunities c set status = 'written', post_id = p.id, updated_at = now()
  from posts p where c.status in ('new', 'planned') and p.status = 'published' and lower(coalesce(p.keyword, '')) <> ''
    and (lower(p.keyword) = c.keyword or lower(p.keyword) like '%' || lower(c.topic) || '%');
  return jsonb_build_object('opportunities', n, 'open', (select count(*) from content_opportunities where status = 'new'));
end $$;
revoke all on function public.content_discover() from public, anon, authenticated; grant execute on function public.content_discover() to service_role;

create or replace function public.set_content_opportunity(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status not in ('new', 'planned', 'written', 'ignored') then raise exception 'Unknown status'; end if;
  update content_opportunities set status = p_status, updated_at = now() where id = p_id;
end $$;
revoke all on function public.set_content_opportunity(uuid, text) from public, anon; grant execute on function public.set_content_opportunity(uuid, text) to authenticated;

-- The team: refresh now.
create or replace function public.content_discover_now() returns jsonb
language plpgsql security definer set search_path = public as $$
begin perform discovery_staff(); return content_discover(); end $$;
revoke all on function public.content_discover_now() from public, anon; grant execute on function public.content_discover_now() to authenticated;

-- ============================================================
-- 3. The daily briefing
-- ============================================================
create table if not exists public.daily_briefings (
  day date primary key,
  data jsonb not null,
  body text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  emailed int not null default 0
);
alter table public.daily_briefings enable row level security;
revoke all on public.daily_briefings from anon, authenticated;

-- Everything the machine did in the last 24 hours, what needs you today, and
-- whether it is still running on its own.
create or replace function public.build_briefing() returns jsonb
language plpgsql security definer set search_path = public as $$
declare since timestamptz := now() - interval '24 hours';
  month0 timestamptz := date_trunc('month', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka';
  today date := lusaka_date(now()); s discovery_settings; spent numeric; leads_m int; paid_m int;
begin
  select * into s from discovery_settings where id = 1;
  spent := discovery_spent(null);
  leads_m := (select count(*) from buying_opportunities where discovered_at >= month0 and status = 'converted') + (select count(*) from business_accounts where updated_at >= month0 and stage in ('replied', 'meeting', 'proposal', 'won')) + (select count(*) from buyer_requests where created_at >= month0);
  paid_m := (select count(*) from acq_conversions where converted_at >= month0 and paid);
  return jsonb_build_object(
    'day', today, 'made_at', now(),
    'headline', jsonb_build_object(
      'paid_24h', (select count(*) from acq_conversions where converted_at >= since and paid),
      'sales_24h', (select coalesce(sum(sales), 0) from acq_conversions where converted_at >= since and paid),
      'earnings_24h', (select coalesce(sum(earnings), 0) from acq_conversions where converted_at >= since and paid),
      'earnings_month', (select coalesce(sum(earnings), 0) from acq_conversions where converted_at >= month0 and paid),
      'goal', s.monthly_goal_zmw, 'spent_month_usd', round(spent, 2), 'budget_usd', s.monthly_budget_usd, 'machine_on', s.enabled),
    'engines', jsonb_build_object(
      'discovery', jsonb_build_object('runs', (select count(*) from discovery_runs where started_at >= since and engine_of(source, icp_id) = 'discovery'),
        'failed', (select count(*) from discovery_runs where started_at >= since and engine_of(source, icp_id) = 'discovery' and status = 'failed'),
        'found', (select count(*) from buying_opportunities where discovered_at >= since),
        'strong', (select count(*) from buying_opportunities where discovered_at >= since and priority = 'high'),
        'cost_usd', (select round(coalesce(sum(cost_usd), 0), 3) from discovery_runs where started_at >= since and engine_of(source, icp_id) = 'discovery')),
      'abm', jsonb_build_object('runs', (select count(*) from discovery_runs where started_at >= since and engine_of(source, icp_id) = 'abm'),
        'failed', (select count(*) from discovery_runs where started_at >= since and engine_of(source, icp_id) = 'abm' and status = 'failed'),
        'found', (select count(*) from business_accounts where created_at >= since),
        'from_web', (select count(*) from account_activities where created_at >= since and kind = 'discovered' and detail like 'abm_web%'),
        'researched', (select count(*) from business_accounts where researched_at >= since),
        'people_named', (select count(*) from account_contacts where created_at >= since and found_by <> 'manual'),
        'sent', (select count(*) from business_accounts where sent_at >= since),
        'replies', (select count(*) from account_activities where created_at >= since and kind = 'stage' and detail like 'replied%'),
        'cost_usd', (select round(coalesce(sum(cost_usd), 0), 3) from discovery_runs where started_at >= since and engine_of(source, icp_id) = 'abm')),
      'find', jsonb_build_object('requests', (select count(*) from buyer_requests where created_at >= since), 'matches', (select count(*) from buyer_matches where created_at >= since)),
      'seo', jsonb_build_object('visits_from_search', (select count(*) from traffic_events where created_at >= since and kind = 'visit' and channel = 'search'),
        'pages_checked', (select count(*) from seo_pages where checked_at >= since),
        'open_high', (select count(*) from seo_issues where status = 'open' and severity = 'high'),
        'new_listing_problems', (select count(*) from seo_issues where status = 'open' and kind like 'listing_%' and first_seen >= since),
        'pages_suggested', (select count(*) from seo_landing_pages where created_at >= since),
        'pages_live', (select count(*) from seo_landing_pages where status = 'published'),
        'gsc_last_day', (select max(day) from search_performance),
        'gsc_clicks_7d', (select coalesce(sum(clicks), 0) from search_performance where day > current_date - 9)),
      'backlinks', jsonb_build_object('prospects_new', (select count(*) from backlink_prospects where discovered_at >= since),
        'active', (select count(*) from backlinks where status = 'active'), 'lost', (select count(*) from backlinks where status = 'lost'),
        'cost_usd', (select round(coalesce(sum(cost_usd), 0), 3) from discovery_runs where started_at >= since and source = 'backlink_search')),
      'content', jsonb_build_object('new', (select count(*) from content_opportunities where created_at >= since),
        'open', (select count(*) from content_opportunities where status = 'new'),
        'top', (select coalesce(jsonb_agg(jsonb_build_object('topic', topic, 'why', why) order by score desc), '[]') from (select * from content_opportunities where status = 'new' order by score desc limit 3) c))),
    'today', jsonb_build_object(
      'strong_buyers', (select coalesce(jsonb_agg(jsonb_build_object('wants', coalesce(wants, left(evidence, 80)), 'score', score, 'reach', reach) order by score desc), '[]') from (select * from buying_opportunities where status = 'new' and priority = 'high' order by score desc limit 5) b),
      'strong_buyers_count', (select count(*) from buying_opportunities where status = 'new' and priority = 'high'),
      'tier1_ready', (select coalesce(jsonb_agg(name order by score desc), '[]') from (select name, score from business_accounts where tier = 1 and stage = 'message_ready' and not opted_out order by score desc limit 5) a),
      'tier1_ready_count', (select count(*) from business_accounts where tier = 1 and stage = 'message_ready' and not opted_out),
      'followups', jsonb_build_object(
        'buyers', (select count(*) from buying_opportunities where status = 'contacted' and follow_up_on <= today),
        'businesses', (select count(*) from business_accounts where stage in ('sent', 'follow_up') and follow_up_on <= today and not opted_out),
        'leads', (select count(*) from leads where stage in ('new', 'contacted', 'engaged') and next_follow_up <= today),
        'backlinks', (select count(*) from backlink_prospects where status = 'contacted' and follow_up_on <= today)),
      'matches_to_tell', (select count(*) from buyer_matches m join buyer_requests q on q.id = m.request_id where m.status = 'new' and q.status = 'open'),
      'pages_to_review', (select count(*) from seo_landing_pages where status = 'suggested'),
      'backlinks_to_approve', (select count(*) from backlink_prospects where status = 'new')),
    'costs', jsonb_build_object('spent_24h_usd', (select round(coalesce(sum(cost_usd), 0), 3) from discovery_runs where started_at >= since),
      'spent_month_usd', round(spent, 2), 'budget_usd', s.monthly_budget_usd,
      'by_engine_month', (select coalesce(jsonb_object_agg(e, c), '{}') from (select engine_of(source, icp_id) e, round(sum(cost_usd), 3) c from discovery_runs where started_at >= month0 group by 1) x),
      'cost_per_lead_usd', case when leads_m > 0 then round(spent / leads_m, 3) end,
      'cost_per_paid_usd', case when paid_m > 0 then round(spent / paid_m, 3) end),
    'conversions', jsonb_build_object(
      'by_engine_month', (select coalesce(jsonb_agg(jsonb_build_object('engine', engine, 'paid', p, 'sales', sl, 'earnings', er) order by er desc), '[]') from (
          select engine, count(*) filter (where paid) p, coalesce(sum(sales) filter (where paid), 0) sl, coalesce(sum(earnings) filter (where paid), 0) er from acq_conversions where converted_at >= month0 group by engine) x),
      'recent', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'number', number, 'engine', engine, 'how', evidence, 'sales', sales, 'earnings', earnings, 'paid', paid) order by converted_at desc), '[]') from (select * from acq_conversions where converted_at >= since order by converted_at desc limit 5) c)),
    'failures', (select coalesce(jsonb_agg(f), '[]') from (
        select jsonb_build_object('what', source, 'error', max(error), 'times', count(*)) f from discovery_runs where status = 'failed' and started_at >= since group by source
        union all select jsonb_build_object('what', name, 'error', last_error, 'times', fail_count) from automation_jobs where enabled and last_error is not null
        union all select jsonb_build_object('what', name, 'error', case state when 'needs_credentials' then 'Not connected yet (needs credentials)' else 'Blocked' end, 'times', 0) from discovery_sources where key in ('search_console') and state <> 'ready') x),
    'health', jsonb_build_object(
      'scheduler', (select max(ran_at) from automation_runs where job = 'growth_jobs'),
      'discovery', (select max(finished_at) from discovery_runs where engine_of(source, icp_id) = 'discovery' and trigger = 'schedule' and status = 'ok'),
      'abm', (select max(finished_at) from discovery_runs where engine_of(source, icp_id) = 'abm' and trigger = 'schedule' and status = 'ok'),
      'seo', (select max(last_ok_at) from automation_jobs where key in ('seo_audit', 'seo_suggest')),
      'stalled', (select coalesce(jsonb_agg(x), '[]') from (
          select 'Scheduled work (bell, emails, jobs)' x where coalesce((select max(ran_at) from automation_runs where job = 'growth_jobs'), now() - interval '1 year') < now() - interval '2 hours'
          union all select 'Lead discovery' where exists (select 1 from discovery_campaigns where status = 'active') and coalesce((select max(started_at) from discovery_runs where engine_of(source, icp_id) = 'discovery' and trigger = 'schedule'), now() - interval '1 year') < now() - interval '26 hours'
          union all select 'ABM' where exists (select 1 from abm_profiles where status = 'active') and coalesce((select max(started_at) from discovery_runs where engine_of(source, icp_id) = 'abm' and trigger = 'schedule'), now() - interval '1 year') < now() - interval '26 hours'
          union all select 'SEO jobs' where coalesce((select max(last_ok_at) from automation_jobs where key = 'seo_audit'), now() - interval '1 year') < now() - interval '50 hours') y))
  );
end $$;
revoke all on function public.build_briefing() from public, anon, authenticated;

-- The briefing in words (for email and the screen).
create or replace function public.briefing_text(b jsonb, p_money boolean default true) returns text
language plpgsql immutable as $$
declare h jsonb := b->'headline'; e jsonb := b->'engines'; t jsonb := b->'today'; c jsonb := b->'costs'; out text; x jsonb;
  k text := 'K'; f text;
begin
  out := 'Hi,' || E'\n\n' || 'Here is the machine''s last 24 hours (' || to_char((b->>'day')::date, 'Dy DD Mon') || ').' || E'\n\n';
  out := out || 'RESULTS' || E'\n' || '• Paid sales traced to the machine: ' || (h->>'paid_24h') || case when p_money then ', earning ZaMarket K' || to_char((h->>'earnings_24h')::numeric, 'FM999,999,990') else '' end || E'\n';
  if p_money then out := out || '• This month: K' || to_char((h->>'earnings_month')::numeric, 'FM999,999,990') || ' of the K' || to_char((h->>'goal')::numeric, 'FM999,999,990') || ' goal' || E'\n'; end if;
  out := out || E'\nWHAT EACH ENGINE DID' || E'\n'
    || '• Lead discovery: ' || (e->'discovery'->>'found') || ' buyers found (' || (e->'discovery'->>'strong') || ' strong), ' || (e->'discovery'->>'runs') || ' searches' || case when (e->'discovery'->>'failed')::int > 0 then ', ' || (e->'discovery'->>'failed') || ' failed' else '' end || E'\n'
    || '• ABM: ' || (e->'abm'->>'found') || ' businesses found (' || (e->'abm'->>'from_web') || ' from the web), ' || (e->'abm'->>'researched') || ' researched, ' || (e->'abm'->>'people_named') || ' decision-makers named, ' || (e->'abm'->>'sent') || ' contacted, ' || (e->'abm'->>'replies') || ' replied' || E'\n'
    || '• Find my car / product: ' || (e->'find'->>'requests') || ' new requests, ' || (e->'find'->>'matches') || ' matches' || E'\n'
    || '• SEO: ' || (e->'seo'->>'visits_from_search') || ' visits from search, ' || (e->'seo'->>'pages_checked') || ' pages checked, ' || (e->'seo'->>'open_high') || ' serious problems open'
       || case when (e->'seo'->>'new_listing_problems')::int > 0 then ', ' || (e->'seo'->>'new_listing_problems') || ' new listings need fixing' else '' end || E'\n'
    || '• Backlinks: ' || (e->'backlinks'->>'prospects_new') || ' new opportunities, ' || (e->'backlinks'->>'active') || ' live links' || case when (e->'backlinks'->>'lost')::int > 0 then ', ' || (e->'backlinks'->>'lost') || ' lost' else '' end || E'\n'
    || '• Content: ' || (e->'content'->>'open') || ' topics worth writing' || E'\n';
  out := out || E'\nNEEDS YOU TODAY' || E'\n'
    || '• Strong buyers to contact: ' || (t->>'strong_buyers_count') || E'\n'
    || '• Tier 1 businesses to approve: ' || (t->>'tier1_ready_count') || E'\n'
    || '• Follow-ups due: ' || (t->'followups'->>'buyers') || ' buyers, ' || (t->'followups'->>'businesses') || ' businesses, ' || (t->'followups'->>'leads') || ' leads, ' || (t->'followups'->>'backlinks') || ' backlink proposals' || E'\n'
    || '• Buyers with a match to tell: ' || (t->>'matches_to_tell') || E'\n'
    || '• Landing pages to review: ' || (t->>'pages_to_review') || ', backlink proposals to approve: ' || (t->>'backlinks_to_approve') || E'\n';
  for x in select * from jsonb_array_elements(coalesce(t->'strong_buyers', '[]')) loop
    out := out || '   – ' || (x->>'wants') || ' (score ' || (x->>'score') || ')' || E'\n';
  end loop;
  out := out || E'\nCOSTS' || E'\n' || '• Last 24 hours: US$' || (c->>'spent_24h_usd') || '; this month US$' || (c->>'spent_month_usd') || ' of US$' || (c->>'budget_usd')
    || coalesce('; per lead US$' || (c->>'cost_per_lead_usd'), '') || coalesce('; per paid sale US$' || (c->>'cost_per_paid_usd'), '') || E'\n';
  if jsonb_array_length(coalesce(b->'failures', '[]')) > 0 then
    out := out || E'\nPROBLEMS' || E'\n';
    for x in select * from jsonb_array_elements(b->'failures') loop out := out || '• ' || (x->>'what') || ': ' || coalesce(x->>'error', 'failed') || E'\n'; end loop;
  end if;
  if jsonb_array_length(coalesce(b->'health'->'stalled', '[]')) > 0 then
    out := out || E'\nNOT RUNNING ON ITS OWN' || E'\n';
    for f in select jsonb_array_elements_text(b->'health'->'stalled') loop out := out || '• ' || f || ': no scheduled run recently. Check Netlify scheduled functions and the keys.' || E'\n'; end loop;
  else
    out := out || E'\nEverything ran on schedule.' || E'\n';
  end if;
  return out;
end $$;
revoke all on function public.briefing_text(jsonb, boolean) from public, anon, authenticated;

-- Make today's briefing (traces sales first), keep it, email the founders.
create or replace function public.daily_briefing_run() returns jsonb
language plpgsql security definer set search_path = public as $$
declare b jsonb; body text; d date := lusaka_date(now()); n int := 0; u record;
begin
  perform acq_attribute(120);
  b := build_briefing();
  body := briefing_text(b, true);
  insert into daily_briefings (day, data, body) values (d, b, body)
  on conflict (day) do update set data = excluded.data, body = excluded.body, created_at = now();
  if (select emailed from daily_briefings where day = d) = 0 then
    for u in select email, id from profiles where role::text = 'founder' and email is not null loop
      perform queue_email(u.email, 'daily_briefing', 'ZaMarket daily briefing · ' || to_char(d, 'Dy DD Mon'), body, '/admin/marketing/briefing', u.id);
      n := n + 1;
    end loop;
    update daily_briefings set emailed = n where day = d;
  end if;
  return jsonb_build_object('day', d, 'emailed', n);
end $$;
revoke all on function public.daily_briefing_run() from public, anon, authenticated; grant execute on function public.daily_briefing_run() to service_role;

-- The team: read a briefing (earnings only for those allowed), or make one now.
create or replace function public.get_briefing(p_day date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b daily_briefings; money boolean := can_see_earnings();
begin
  perform discovery_staff();
  select * into b from daily_briefings where day = coalesce(p_day, (select max(day) from daily_briefings));
  if not found then return null; end if;
  if p_day is null or p_day = lusaka_date(now()) then update daily_briefings set read_at = coalesce(read_at, now()) where day = b.day; end if;
  return jsonb_build_object('day', b.day, 'made_at', b.created_at,
    'data', case when money then b.data else (b.data #- '{headline,earnings_24h}' #- '{headline,earnings_month}') || jsonb_build_object('conversions', jsonb_build_object('hidden', true)) end,
    'body', briefing_text(b.data, money),
    'days', (select coalesce(jsonb_agg(day order by day desc), '[]') from (select day from daily_briefings order by day desc limit 14) d));
end $$;
revoke all on function public.get_briefing(date) from public, anon; grant execute on function public.get_briefing(date) to authenticated;

create or replace function public.briefing_now() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  perform acq_attribute(120);
  insert into daily_briefings (day, data, body) values (lusaka_date(now()), build_briefing(), '') on conflict (day) do update set data = excluded.data, created_at = now();
  update daily_briefings set body = briefing_text(data, true) where day = lusaka_date(now());
  return get_briefing(lusaka_date(now()));
end $$;
revoke all on function public.briefing_now() from public, anon; grant execute on function public.briefing_now() to authenticated;

-- ============================================================
-- Jobs that need no outside service run inside the database, every 15
-- minutes, from the same 2-minute server tick as the bell (Netlify), so they
-- keep going with every device switched off.
-- ============================================================
create or replace function public.run_sql_jobs() returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text; res jsonb; out jsonb := '{}'; j automation_jobs; s discovery_settings;
begin
  select * into s from discovery_settings where id = 1;
  foreach k in array array['acq_attribute', 'content_discover', 'daily_briefing'] loop
    select * into j from automation_jobs where key = k and enabled and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now() for update skip locked;
    if not found then continue; end if;
    update automation_jobs set running_until = now() + interval '4 minutes' where key = k;
    begin
      res := case k when 'acq_attribute' then acq_attribute(120) when 'content_discover' then content_discover() else daily_briefing_run() end;
      perform job_done(k, true, res, null);
      if k = 'daily_briefing' then
        update automation_jobs set next_run_at = ((lusaka_date(now()) + 1)::timestamp + make_interval(hours => coalesce(s.briefing_hour, 6))) at time zone 'Africa/Lusaka' where key = k;
      end if;
      out := out || jsonb_build_object(k, res);
    exception when others then
      perform job_done(k, false, null, sqlerrm);
      out := out || jsonb_build_object(k, jsonb_build_object('error', sqlerrm));
    end;
  end loop;
  return out;
end $$;
revoke all on function public.run_sql_jobs() from public, anon, authenticated;

create or replace function public.run_growth_jobs()
returns jsonb language plpgsql security definer set search_path = public as $$
declare t0 timestamptz := clock_timestamp(); expired int := 0; found_n int := 0; p record; res jsonb; sqlj jsonb;
begin
  if exists (select 1 from automation_runs where job = 'growth_jobs' and ok and ran_at > now() - interval '15 minutes') then
    return jsonb_build_object('skipped', true);
  end if;
  begin
    update buyer_requests set status = 'expired', updated_at = now() where status = 'open' and expires_at <= now();
    get diagnostics expired = row_count;
    for p in select id from products where status = 'published' and updated_at > now() - interval '1 day' loop
      found_n := found_n + buyer_match_product(p.id);
    end loop;
    res := jsonb_build_object('expired', expired, 'new_matches', found_n);
    insert into automation_runs (job, ok, detail, ms) values ('growth_jobs', true, res, extract(milliseconds from clock_timestamp() - t0)::int);
  exception when others then
    res := jsonb_build_object('error', sqlerrm);
    insert into automation_runs (job, ok, detail, ms) values ('growth_jobs', false, res, extract(milliseconds from clock_timestamp() - t0)::int);
  end;
  begin sqlj := run_sql_jobs(); exception when others then sqlj := jsonb_build_object('error', sqlerrm); end;
  delete from automation_runs where ran_at < now() - interval '30 days';
  return res || jsonb_build_object('jobs', sqlj);
end $$;
revoke all on function public.run_growth_jobs() from public, anon, authenticated;
grant execute on function public.run_growth_jobs() to service_role;

-- "Run now" from the screens, for the jobs that live in the database.
create or replace function public.run_job_now(p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_key not in ('acq_attribute', 'content_discover', 'daily_briefing') then raise exception 'Unknown job'; end if;
  update automation_jobs set next_run_at = now(), running_until = null where key = p_key;
  return run_sql_jobs();
end $$;
revoke all on function public.run_job_now(text) from public, anon; grant execute on function public.run_job_now(text) to authenticated;

-- Organic results: orders now come from attribution (the old count read an event that is never recorded).
create or replace function public.seo_overview(p_days int default 28) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (is_staff() or can_market()) then null else jsonb_build_object(
    'organic', (select jsonb_build_object(
        'visits', count(*) filter (where kind = 'visit'), 'product_views', count(*) filter (where kind = 'view'),
        'enquiries', count(*) filter (where kind in ('enquiry', 'whatsapp', 'call')),
        'orders', (select count(*) from acq_conversions where engine = 'seo' and converted_at > now() - make_interval(days => p_days)),
        'paid', (select count(*) from acq_conversions where engine = 'seo' and paid and converted_at > now() - make_interval(days => p_days)))
      from traffic_events where channel = 'search' and created_at > now() - make_interval(days => p_days)),
    'all_visits', (select count(*) from traffic_events where kind = 'visit' and created_at > now() - make_interval(days => p_days)),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'visits', v) order by d), '[]') from (
        select (created_at at time zone 'Africa/Lusaka')::date d, count(*) v from traffic_events where channel = 'search' and kind = 'visit' and created_at > now() - make_interval(days => p_days) group by 1) x),
    'referrals', (select coalesce(jsonb_agg(jsonb_build_object('site', from_site, 'visits', n) order by n desc), '[]') from (
        select from_site, count(*) n from traffic_events where kind = 'visit' and from_site is not null and created_at > now() - make_interval(days => p_days) group by 1 order by 2 desc limit 15) x),
    'gsc', (select jsonb_build_object('last_day', max(day), 'clicks', sum(clicks) filter (where day > current_date - 28), 'impressions', sum(impressions) filter (where day > current_date - 28)) from search_performance),
    'jobs', (select coalesce(jsonb_agg(to_jsonb(j) order by j.key), '[]') from automation_jobs j),
    'queue', (select count(*) from seo_check_queue where checked_at is null)
  ) end;
$$;
revoke all on function public.seo_overview(int) from public, anon; grant execute on function public.seo_overview(int) to authenticated;

-- The bell: today's briefing, new listings with search problems, businesses with a named person.
create or replace function action_center() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v uuid := my_vendor_id(); r uuid := my_reseller_id(); out jsonb := '[]'; today date := lusaka_date(now());
  add_group jsonb;
begin
  if is_staff() or can_market() then
    -- the till: orders and money first
    add_group := jsonb_build_object('key', 'new_orders', 'label', 'New orders to confirm', 'tone', 'urgent', 'link', '/admin/orders?status=pending',
      'count', (select count(*) from orders where status = 'pending'),
      'oldest', (select min(created_at) from orders where status = 'pending'));
    out := out || jsonb_build_array(add_group);

    out := out || jsonb_build_array(jsonb_build_object('key', 'unpaid', 'label', 'Delivered but not paid', 'tone', 'urgent', 'link', '/admin/orders?status=delivered',
      'count', (select count(*) from orders where status in ('delivered', 'completed') and payment_status <> 'paid'),
      'oldest', (select min(created_at) from orders where status in ('delivered', 'completed') and payment_status <> 'paid')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'to_deliver', 'label', 'Waiting to go out', 'tone', 'normal', 'link', '/admin/deliveries',
      'count', (select count(*) from orders where status in ('paid', 'processing', 'ready_for_dispatch')),
      'oldest', (select min(created_at) from orders where status in ('paid', 'processing', 'ready_for_dispatch'))));

    out := out || jsonb_build_array(jsonb_build_object('key', 'needed_today', 'label', 'Needed today or overdue', 'tone', 'urgent', 'link', '/admin/orders',
      'count', (select count(*) from orders where needed_by is not null and needed_by <= today and status not in ('completed','cancelled','refunded','returned')),
      'oldest', (select min(created_at) from orders where needed_by is not null and needed_by <= today and status not in ('completed','cancelled','refunded','returned'))));

    out := out || jsonb_build_array(jsonb_build_object('key', 'payouts', 'label', 'Payout requests', 'tone', 'money', 'link', '/admin/finance?tab=requests',
      'count', (select count(*) from payouts where status in ('requested', 'approved')),
      'amount', (select coalesce(sum(amount), 0) from payouts where status in ('requested', 'approved')),
      'oldest', (select min(requested_at) from payouts where status in ('requested', 'approved'))));

    out := out || jsonb_build_array(jsonb_build_object('key', 'commissions', 'label', 'Commissions to check', 'tone', 'money', 'link', '/admin/finance?tab=commissions',
      'count', (select count(*) from commissions where status = 'pending' and eligible_at < now()),
      'amount', (select coalesce(sum(amount), 0) from commissions where status = 'pending' and eligible_at < now())));

    out := out || jsonb_build_array(jsonb_build_object('key', 'settlements', 'label', 'Vendor payouts to approve', 'tone', 'money', 'link', '/admin/finance?tab=settlements',
      'count', (select count(*) from settlements where status = 'pending'),
      'amount', (select coalesce(sum(net_payable), 0) from settlements where status = 'pending')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'vendor_apps', 'label', 'Vendors waiting for a decision', 'tone', 'normal', 'link', '/admin/vendors',
      'count', (select count(*) from vendors where status = 'pending'),
      'oldest', (select min(created_at) from vendors where status = 'pending')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'affiliate_apps', 'label', 'Affiliates waiting for a decision', 'tone', 'normal', 'link', '/admin/resellers',
      'count', (select count(*) from resellers where status = 'pending'),
      'oldest', (select min(created_at) from resellers where status = 'pending')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'products', 'label', 'Products sent for review', 'tone', 'normal', 'link', '/admin/products',
      'count', (select count(*) from products where status = 'submitted')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'enquiries', 'label', 'Enquiries waiting', 'tone', 'normal', 'link', '/admin/deals',
      'count', (select count(*) from deals where status in ('enquiry', 'negotiating')),
      'oldest', (select min(created_at) from deals where status in ('enquiry', 'negotiating'))));

    out := out || jsonb_build_array(jsonb_build_object('key', 'ad_requests', 'label', 'Vendors asking for advertising', 'tone', 'normal', 'link', '/admin/marketing/requests',
      'count', (select count(*) from ad_requests where status = 'new')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'reviews', 'label', 'Reviews to approve', 'tone', 'normal', 'link', '/admin/reviews',
      'count', (select count(*) from reviews where not approved)));

    out := out || jsonb_build_array(jsonb_build_object('key', 'leads', 'label', 'Leads to follow up', 'tone', 'normal', 'link', '/admin/marketing/leads',
      'count', (select count(*) from leads where stage in ('new','contacted','engaged') and (next_follow_up <= today or (stage = 'new' and last_contact_at is null)))));

    out := out || jsonb_build_array(jsonb_build_object('key', 'stock', 'label', 'Running out of stock', 'tone', 'normal', 'link', '/admin/inventory',
      'count', (select count(*) from products where owner_type = 'founder' and fulfilment = 'in_stock' and status = 'published' and stock_available <= 3
        and offering_type is distinct from 'vehicle' and third_party_owner is null and not lunch_only)));

    out := out || jsonb_build_array(jsonb_build_object('key', 'stock_requests', 'label', 'People waiting for stock', 'tone', 'normal', 'link', '/admin/marketing/leads',
      'count', (select count(*) from stock_requests where not fulfilled)));

    out := out || jsonb_build_array(jsonb_build_object('key', 'buyer_matches', 'label', 'Buyers with a match to tell', 'tone', 'urgent', 'link', '/admin/marketing/wanted',
      'count', (select count(*) from buyer_matches m join buyer_requests q on q.id = m.request_id where m.status = 'new' and q.status = 'open')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'opportunities_high', 'label', 'Strong buyers found by the machine', 'tone', 'urgent', 'link', '/admin/marketing/discovery',
      'count', (select count(*) from buying_opportunities where status = 'new' and priority = 'high')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'opportunity_followups', 'label', 'Found buyers to follow up today', 'tone', 'normal', 'link', '/admin/marketing/discovery',
      'count', (select count(*) from buying_opportunities where status = 'contacted' and follow_up_on <= lusaka_date(now()))));

    out := out || jsonb_build_array(jsonb_build_object('key', 'abm_ready', 'label', 'Tier 1 businesses ready for your approval', 'tone', 'normal', 'link', '/admin/marketing/abm',
      'count', (select count(*) from business_accounts where tier = 1 and stage = 'message_ready' and not opted_out)));

    out := out || jsonb_build_array(jsonb_build_object('key', 'abm_followups', 'label', 'Business follow-ups due', 'tone', 'normal', 'link', '/admin/marketing/abm',
      'count', (select count(*) from business_accounts where stage in ('sent', 'follow_up') and follow_up_on <= lusaka_date(now()) and not opted_out)));

    out := out || jsonb_build_array(jsonb_build_object('key', 'discovery_failed', 'label', 'Lead discovery runs that failed today', 'tone', 'normal', 'link', '/admin/marketing/discovery',
      'count', (select count(*) from discovery_runs where status = 'failed' and started_at > now() - interval '1 day')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'buyer_requests', 'label', 'New buyer requests', 'tone', 'normal', 'link', '/admin/marketing/wanted',
      'count', (select count(*) from buyer_requests where status = 'open' and seen_at is null)));

    out := out || jsonb_build_array(jsonb_build_object('key', 'briefing', 'label', 'Today''s briefing is ready', 'tone', 'normal', 'link', '/admin/marketing/briefing',
      'count', (select count(*) from daily_briefings where day = today and read_at is null)));

    out := out || jsonb_build_array(jsonb_build_object('key', 'listing_seo', 'label', 'New listings with search problems', 'tone', 'normal', 'link', '/admin/marketing/seo-engine',
      'count', (select count(distinct url) from seo_issues where status = 'open' and kind like 'listing_%' and severity in ('high', 'medium') and first_seen > now() - interval '7 days')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'abm_named', 'label', 'Businesses with a named decision-maker to approve', 'tone', 'normal', 'link', '/admin/marketing/abm',
      'count', (select count(*) from business_accounts b where b.stage = 'message_ready' and b.tier <= 2 and not b.opted_out and exists (select 1 from account_contacts c where c.account_id = b.id and c.status = 'found'))));

  elsif v is not null then
    out := out || jsonb_build_array(jsonb_build_object('key', 'to_make', 'label', 'Orders to prepare', 'tone', 'urgent', 'link', '/vendor/orders',
      'count', (select count(*) from order_items i join orders o on o.id = i.order_id
                 where i.vendor_id = v and i.vendor_status in ('new', 'preparing')
                   and o.status in ('confirmed','payment_pending','paid','processing','ready_for_dispatch'))));
    out := out || jsonb_build_array(jsonb_build_object('key', 'due_today', 'label', 'Needed today or overdue', 'tone', 'urgent', 'link', '/vendor/orders',
      'count', (select count(*) from order_items i join orders o on o.id = i.order_id
                 where i.vendor_id = v and i.vendor_status in ('new', 'preparing') and o.needed_by is not null and o.needed_by <= today)));
    out := out || jsonb_build_array(jsonb_build_object('key', 'money_ready', 'label', 'Money you can ask for', 'tone', 'money', 'link', '/vendor/payouts',
      'count', (select count(*) from settlements where vendor_id = v and status in ('eligible', 'approved')),
      'amount', (select coalesce(sum(net_payable), 0) from settlements where vendor_id = v and status in ('eligible', 'approved'))));
    out := out || jsonb_build_array(jsonb_build_object('key', 'rejected', 'label', 'Products needing changes', 'tone', 'normal', 'link', '/vendor/products',
      'count', (select count(*) from products where vendor_id = v and status = 'rejected')));

  elsif r is not null then
    out := out || jsonb_build_array(jsonb_build_object('key', 'money_ready', 'label', 'Money you can ask for', 'tone', 'money', 'link', '/sell/commissions',
      'count', (select count(*) from commissions where reseller_id = r and status in ('verified', 'approved')),
      'amount', (select coalesce(sum(amount), 0) from commissions where reseller_id = r and status in ('verified', 'approved'))));
    out := out || jsonb_build_array(jsonb_build_object('key', 'payout_status', 'label', 'Payouts being processed', 'tone', 'normal', 'link', '/sell/commissions',
      'count', (select count(*) from payouts where reseller_id = r and status in ('requested', 'approved')),
      'amount', (select coalesce(sum(amount), 0) from payouts where reseller_id = r and status in ('requested', 'approved'))));
  end if;

  return (select coalesce(jsonb_agg(g), '[]') from jsonb_array_elements(out) g where (g->>'count')::int > 0);
end $$;

-- First pass now: trace recent sales, look for content, check every live listing.
do $$ declare p record; begin
  perform public.acq_attribute(180);
  perform public.content_discover();
  for p in select id from public.products where status = 'published' loop perform public.seo_check_product(p.id); end loop;
end $$;
