-- ZaMarket — run this whole file once in the Supabase SQL editor.
--
-- Safe to run more than once: every statement is written so a second run
-- changes nothing. It also contains every earlier update, so if you are a
-- few behind, running this one file catches you up completely.
--
-- Run it BEFORE deploying the code. Paste it all, press Run, wait for
-- "Success".



-- ============================================================
-- SECTION 1 of 58 — 20261103_affiliate_recruitment_REVIEW.sql
-- ============================================================

-- ZA Market affiliate recruitment, REVIEW BEFORE DEPLOYMENT.
-- Requires existing public.profiles, public.resellers, public.can_market().
--
-- Training does NOT live in ZaMarket. Affiliates are trained in Al-Halaqa
-- Academy, which is a separate system. The earlier draft of this migration
-- created academy_lessons / academy_sessions / academy_questions tables for
-- lessons inside the marketplace; those have been removed deliberately. Do
-- not add them back. The only link between the two is the training_url
-- setting below, which points affiliates at the academy.

-- Where each applicant came from, so a campaign can be judged.
alter table public.resellers add column if not exists application_source text not null default 'direct';
alter table public.resellers add column if not exists application_campaign text not null default 'organic';
-- Existing roles and reviews remain unchanged. Do not expose contact details
-- through public recruitment reports; these columns use the current RLS.

-- Where affiliates go to be trained. Empty means no training link is shown
-- anywhere, rather than a dead page.
insert into settings (key, value, description) values
  ('training_url', '""', 'Link to the academy where affiliates are trained (Al-Halaqa). Training is not inside ZaMarket. Leave empty to hide the link.')
on conflict (key) do nothing;

-- Aggregate-only recruitment metrics. No applicant names, phones, or emails
-- are exposed to marketing staff (they cannot SELECT the resellers table).
create or replace function public.affiliate_recruitment_report() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare output jsonb;
begin
  if not public.can_market() then raise exception 'Not permitted'; end if;
  select jsonb_build_object(
    'applied', count(*),
    'pending', count(*) filter (where status = 'pending'),
    'approved', count(*) filter (where status = 'approved'),
    'rejected', count(*) filter (where status = 'rejected'),
    'by_source', coalesce((select jsonb_agg(jsonb_build_object('source', x.application_source, 'applications', x.applications, 'approved', x.approved) order by x.applications desc)
      from (select application_source, count(*) applications, count(*) filter (where status='approved') approved
       from public.resellers group by application_source) x), '[]'::jsonb)
  ) into output from public.resellers;
  return output;
end $$;
revoke all on function public.affiliate_recruitment_report() from public;
grant execute on function public.affiliate_recruitment_report() to authenticated;

-- If an earlier run of the academy draft created these, clear them out.
-- CASCADE takes their policies and grants with them. These tables only ever
-- held lesson text and scheduled calls, so there is nothing of value to lose;
-- no money, order or commission record is touched here.
drop table if exists public.academy_questions cascade;
drop table if exists public.academy_sessions cascade;
drop table if exists public.academy_lessons cascade;
drop function if exists public.is_approved_affiliate();


-- ============================================================
-- SECTION 2 of 58 — 20261103_blog_media_staff_upload_REVIEW.sql
-- ============================================================

-- REVIEW AND APPLY in Supabase SQL editor before using Blog > Upload.
-- No existing products, commissions, or media buckets are altered.
-- Restrict writing to marketplace staff. Public readers may fetch published media.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blog-media', 'blog-media', true, 26214400,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'])
on conflict (id) do update set
  public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "zm blog media staff insert" on storage.objects;
create policy "zm blog media staff insert" on storage.objects
for insert to authenticated
with check (bucket_id = 'blog-media' and (public.is_staff() or public.can_market()));

drop policy if exists "zm blog media public read" on storage.objects;
create policy "zm blog media public read" on storage.objects
for select to anon, authenticated
using (bucket_id = 'blog-media');

drop policy if exists "zm blog media staff delete" on storage.objects;
create policy "zm blog media staff delete" on storage.objects
for delete to authenticated
using (bucket_id = 'blog-media' and (public.is_staff() or public.can_market()));

-- Give the marketing team article-edit permission, without widening unrelated roles.
drop policy if exists staff_posts_all on public.posts;
create policy staff_posts_all on public.posts for all to authenticated
using (public.is_staff() or public.can_market())
with check (public.is_staff() or public.can_market());

drop policy if exists staff_post_products_all on public.post_products;
create policy staff_post_products_all on public.post_products for all to authenticated
using (public.is_staff() or public.can_market())
with check (public.is_staff() or public.can_market());

-- The report RPC originally denied the marketing role despite displaying it.
create or replace function public.blog_report() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (is_staff() or can_market()) then null else jsonb_build_object(
    'published', (select count(*) from posts where status = 'published'),
    'drafts', (select count(*) from posts where status = 'draft'),
    'views', (select coalesce(sum(views), 0) from posts),
    'posts', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'slug', p.slug, 'title', p.title, 'status', p.status,
        'keyword', p.keyword, 'seo_score', p.seo_score, 'views', p.views,
        'offerings', (select count(*) from post_products l where l.post_id = p.id),
        'published_at', p.published_at, 'updated_at', p.updated_at)
      order by p.updated_at desc) from posts p), '[]'::jsonb)) end;
$$;
grant execute on function public.blog_report() to authenticated;


-- ============================================================
-- SECTION 3 of 58 — 20261103_record_payment_reconciliation_REVIEW.sql
-- ============================================================

create or replace function record_payment(p_order uuid, p_method text, p_amount numeric, p_reference text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype;
  v_total_paid numeric;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Payment amount must be positive'; end if;
  -- Serialize payments for the same order to avoid concurrent undercounting.
  select * into o from orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status in ('cancelled', 'fraud_review') or o.payment_status = 'refunded' then
    raise exception 'Cannot record a payment for this order state';
  end if;
  insert into payments (order_id, method, amount, reference, status, verified_by)
  values (p_order, p_method, p_amount, nullif(trim(p_reference), ''), 'paid', auth.uid());
  select coalesce(sum(amount), 0) into v_total_paid from payments
    where order_id = p_order and status = 'paid';
  if v_total_paid >= o.total then
    update orders set payment_status = 'paid' where id = p_order;
    if order_transition_allowed(o.status, 'paid') then
      perform set_order_status(p_order, 'paid', 'Payment total reconciled');
    end if;
  else
    update orders set payment_status = 'confirmed' where id = p_order;
  end if;
  perform log_audit('payment.recorded', 'orders', p_order, null,
    jsonb_build_object('method', p_method, 'amount', p_amount,
                       'reference', p_reference, 'total_paid', v_total_paid));
end $$;


-- ============================================================
-- SECTION 4 of 58 — 20261103_product_poster_support_REVIEW.sql
-- ============================================================

-- Product share posters: let the poster carry the seller's own branding.
--
-- The public product view returned the seller's name but not their mark or
-- where they are, so a product poster had nothing of the seller on it. Both
-- values are already public on the shop page, so nothing new is exposed here.
-- Cost, margin, commission and every other internal figure stay out of this
-- view, exactly as before.

drop view if exists public_products cascade;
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
       (select count(*) from product_packages pk where pk.product_id = p.id and pk.active) as package_count
from products p left join vendors v on v.id = p.vendor_id
where p.status in ('published','out_of_stock') and (p.vendor_id is null or v.status = 'approved');

-- The view runs as the caller, so each row still passes the caller's own
-- row security rather than the view owner's.
alter view public_products set (security_invoker = true);
grant select on public_products to anon, authenticated;


-- ============================================================
-- SECTION 5 of 58 — 20261104_growth_analytics_REVIEW.sql
-- ============================================================

-- Growth measurement, REVIEW BEFORE DEPLOYMENT.
--
-- Two things are added here:
--
--   1. A growth_report() for the founder: orders and money grouped by the
--      platform the customer arrived from and by who got the credit, plus the
--      view-to-order step, all from records this system already holds. These
--      are completed-order figures from the orders table, not estimates and
--      not anything an outside analytics service reports.
--
--   2. An analytics_id setting, so Google Analytics can be switched on by
--      pasting a measurement ID rather than by changing code. Empty means no
--      Google tag is loaded at all, which is also the default.
--
-- Nothing here records anything about a person. The channel is a tag we put
-- in our own links; no IP address, device fingerprint or identifier is kept.

insert into settings (key, value, description) values
  ('analytics_id', '""', 'Google Analytics 4 measurement ID (G-XXXXXXXXXX). Leave empty and no Google tag is loaded at all.'),
  ('search_console_verified', 'false', 'Tick once zamarket.shop is verified in Google Search Console, so the dashboard stops asking.')
on conflict (key) do nothing;

-- Orders already carry `channel`; make sure older rows have the default
-- rather than a null, so the grouping below never loses an order.
update orders set channel = 'marketplace' where channel is null;

-- Where the business actually came from.
--
-- `by_channel` answers "WhatsApp or Facebook?" and `by_source` answers "which
-- affiliate or seller?". They are deliberately separate: an affiliate link
-- shared on a WhatsApp status is both, and collapsing them hides one of them.
create or replace function public.growth_report(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare out jsonb;
begin
  -- Revenue figures, so this is staff and marketing only. A vendor or an
  -- affiliate seeing marketplace-wide money would be a leak; each of those
  -- already has their own earnings page scoped to themselves.
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;

  select jsonb_build_object(
    'from', p_from,
    'to', p_to,

    -- Headline counts. "Completed" is the only one that means money.
    'orders', (select count(*) from orders o
                where lusaka_date(o.created_at) between p_from and p_to
                  and o.status not in ('cancelled','fraud_review')),
    'completed', (select count(*) from orders o
                   where lusaka_date(o.created_at) between p_from and p_to
                     and o.status = 'completed'),
    'revenue', (select coalesce(sum(o.total), 0) from orders o
                 where lusaka_date(o.created_at) between p_from and p_to
                   and o.status = 'completed'),

    -- The funnel we can see from our own records: a product page opened, then
    -- an order placed. Views come from link_hits, which counts page opens per
    -- day and holds nothing about who opened them.
    'product_views', (select coalesce(sum(h.hits), 0) from link_hits h
                       where h.kind = 'product_view' and h.day between p_from and p_to),
    'store_views', (select coalesce(sum(h.hits), 0) from link_hits h
                     where h.kind = 'store_view' and h.day between p_from and p_to),
    'affiliate_clicks', (select coalesce(sum(h.hits), 0) from link_hits h
                          where h.kind = 'affiliate_click' and h.day between p_from and p_to),

    -- By platform.
    'by_channel', coalesce((
      select jsonb_agg(jsonb_build_object(
               'channel', x.channel, 'orders', x.orders,
               'completed', x.completed, 'revenue', x.revenue)
             order by x.completed desc, x.orders desc)
      from (select coalesce(o.channel, 'marketplace') as channel,
                   count(*) as orders,
                   count(*) filter (where o.status = 'completed') as completed,
                   coalesce(sum(o.total) filter (where o.status = 'completed'), 0) as revenue
            from orders o
            where lusaka_date(o.created_at) between p_from and p_to
              and o.status not in ('cancelled','fraud_review')
            group by 1) x), '[]'::jsonb),

    -- By who gets the credit.
    'by_source', coalesce((
      select jsonb_agg(jsonb_build_object(
               'source', x.source, 'orders', x.orders,
               'completed', x.completed, 'revenue', x.revenue)
             order by x.completed desc, x.orders desc)
      from (select split_part(coalesce(o.source, 'organic'), ':', 1) as source,
                   count(*) as orders,
                   count(*) filter (where o.status = 'completed') as completed,
                   coalesce(sum(o.total) filter (where o.status = 'completed'), 0) as revenue
            from orders o
            where lusaka_date(o.created_at) between p_from and p_to
              and o.status not in ('cancelled','fraud_review')
            group by 1) x), '[]'::jsonb),

    -- Day by day, so a spike can be matched against what was posted that day.
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', d.day, 'orders', d.orders, 'revenue', d.revenue)
             order by d.day)
      from (select lusaka_date(o.created_at) as day,
                   count(*) as orders,
                   coalesce(sum(o.total) filter (where o.status = 'completed'), 0) as revenue
            from orders o
            where lusaka_date(o.created_at) between p_from and p_to
              and o.status not in ('cancelled','fraud_review')
            group by 1) d), '[]'::jsonb),

    -- The products people open but never buy. This is the most useful list on
    -- the page in the first weeks: it is where the photographs, the price or
    -- the description are losing the sale.
    'looked_not_bought', coalesce((
      select jsonb_agg(jsonb_build_object('name', y.name, 'id', y.id, 'views', y.views, 'orders', y.orders)
             order by y.views desc)
      from (select p.id, p.name,
                   coalesce(sum(h.hits), 0) as views,
                   (select count(*) from order_items oi join orders o2 on o2.id = oi.order_id
                     where oi.product_id = p.id
                       and lusaka_date(o2.created_at) between p_from and p_to
                       and o2.status not in ('cancelled','fraud_review')) as orders
            from products p
            join link_hits h on h.product_id = p.id and h.kind = 'product_view'
                            and h.day between p_from and p_to
            where p.status = 'published'
            group by p.id, p.name
            having coalesce(sum(h.hits), 0) >= 5
            limit 200) y
      where y.orders = 0), '[]'::jsonb)
  ) into out;

  return out;
end $$;

revoke all on function public.growth_report(date, date) from public;
grant execute on function public.growth_report(date, date) to authenticated;


-- ============================================================
-- SECTION 6 of 58 — 20261104_order_alerts_REVIEW.sql
-- ============================================================

-- Being told about an order when nobody is watching the screen.
--
-- The bell already covers everything while a dashboard is open. This covers
-- the case that actually loses money: an order arrives at nine at night, no
-- tab is open, and nobody finds out until morning. By then the customer has
-- bought from someone who answered.
--
-- Three channels, in the order they are worth having:
--
--   1. A phone notification (web push). Free, no approval from anyone, no
--      third party, and it works with the browser closed. This is the one
--      that solves the problem.
--   2. Email. Free, and it leaves a record you can search later.
--   3. WhatsApp. What you asked for, and it is wired up — but Meta now bills
--      every business-initiated message and requires an approved template, so
--      it is switched off until you have that set up. Nothing else depends
--      on it, so none of the above stops working while it is off.
--
-- Nothing here stores a customer's phone, name or address. An alert says what
-- the order is worth and its number; you open the dashboard to see the rest.

-- Where to send a phone notification. One row per browser that was granted
-- permission, owned by the staff member who granted it.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique check (length(endpoint) between 20 and 2000),
  p256dh text not null check (length(p256dh) between 10 and 400),
  auth text not null check (length(auth) between 10 and 400),
  label text not null default '' check (length(label) <= 120),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);

alter table public.push_subscriptions enable row level security;

-- A person manages only their own devices. Nobody can read anyone else's
-- endpoint: a push endpoint is a capability — whoever holds it can send that
-- phone a notification — so it is treated like a credential, not a setting.
drop policy if exists push_sub_own on public.push_subscriptions;
create policy push_sub_own on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.push_subscriptions from anon;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- So the same order is never announced twice, however many times the alert
-- is triggered — once by the browser that placed it, once by a database
-- webhook, once by a retry.
alter table public.orders add column if not exists alerted_at timestamptz;

insert into settings (key, value, description) values
  ('alert_email', '""', 'Email address that gets a message when a new order arrives. Leave empty for none.'),
  ('alert_whatsapp', '""', 'Phone number in full international form (260...) for WhatsApp order alerts. Needs a Meta WhatsApp Business account and an approved template; Meta charges per message. Leave empty for none.'),
  ('alert_min_total', '0', 'Only alert for orders at or above this amount (K). 0 alerts for every order.')
on conflict (key) do nothing;

-- Claim an order for alerting. Returns the order the FIRST time it is called
-- for that order and nothing on every call after, so two triggers racing each
-- other cannot produce two notifications. Service role only: this is called
-- by the Netlify function, never by a browser.
create or replace function public.claim_order_alert(p_order_number int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o orders%rowtype; v_items text; v_min numeric;
begin
  select coalesce((value #>> '{}')::numeric, 0) into v_min from settings where key = 'alert_min_total';

  -- Lock the row so two callers cannot both see alerted_at as null.
  select * into o from orders where order_number = p_order_number for update;
  if not found then return null; end if;
  if o.alerted_at is not null then return null; end if;
  if coalesce(o.total, 0) < coalesce(v_min, 0) then
    update orders set alerted_at = now() where id = o.id;
    return null;
  end if;

  update orders set alerted_at = now() where id = o.id;

  -- Product names come from the products table; order_items stores no name.
  select string_agg(coalesce(i.package_name, p.name, 'item') || ' x' || i.quantity, ', ')
    into v_items
    from order_items i left join products p on p.id = i.product_id
   where i.order_id = o.id;

  -- Deliberately no customer name, phone or address: an alert travels through
  -- Google's push service, an email provider and possibly Meta, and none of
  -- them need to know who your customer is.
  return jsonb_build_object(
    'order_number', o.order_number,
    'total', o.total,
    'items', coalesce(v_items, 'items'),
    'channel', coalesce(o.channel, 'marketplace'),
    'placed_at', o.created_at
  );
end $$;

revoke all on function public.claim_order_alert(int) from public, anon, authenticated;
-- service_role keeps the implicit access it has as a superuser-equivalent;
-- no browser session can execute this.


-- ============================================================
-- SECTION 7 of 58 — 20261104_giveaways_REVIEW.sql
-- ============================================================

-- Giveaways, REVIEW BEFORE DEPLOYMENT.
--
-- Two findings shaped every decision below, and both are load-bearing.
--
-- 1. ZAMBIAN LAW. The Lotteries Act (Cap 163) defines a lottery as a scheme
--    where prizes go to holders of "tickets or chances acquired by prior
--    payment". An unauthorised lottery is an offence. A giveaway that nobody
--    pays to enter therefore falls outside that definition — but only for as
--    long as it is genuinely free.
--
--    So this schema has no price column, no paid-entry column and no paid
--    spins, and there is nowhere to add one through the admin screens. That
--    is deliberate. The moment entry costs anything the whole thing becomes
--    a different legal animal, and the safest design is one where that
--    cannot be switched on by accident.
--
-- 2. META'S RULES. Promotions on Facebook and Instagram may not require
--    people to share to their own timeline or tag friends to enter.
--    Commenting is allowed. So entry happens here, on ZaMarket, through a
--    verified account — and social actions are encouragement with a link,
--    never a requirement and never "verified" by us, because we have no
--    honest way to check them.
--
-- Neither point is legal advice. A Zambian lawyer should see the terms
-- before the first campaign goes public.

create table if not exists public.giveaway_campaigns (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,60}$'),
  title text not null check (length(trim(title)) between 3 and 140),
  description text not null default '' check (length(description) <= 4000),
  -- The prize is a real listing, so the photograph and the value shown to
  -- entrants are the ones on the actual product page.
  product_id uuid references public.products(id) on delete set null,
  prize_text text not null default '' check (length(prize_text) <= 200),
  prize_value numeric check (prize_value is null or prize_value >= 0),
  winners int not null default 1 check (winners between 1 and 20),
  -- A vendor may run their own; null means the marketplace is running it.
  vendor_id uuid references public.vendors(id) on delete cascade,
  opens_at timestamptz not null default now(),
  closes_at timestamptz not null,
  status text not null default 'draft'
    check (status in ('draft','scheduled','live','closed','drawn','fulfilled','cancelled')),
  terms text not null default '' check (length(terms) <= 8000),
  min_age int not null default 18 check (min_age between 0 and 25),
  area text not null default 'Zambia' check (length(area) <= 120),
  -- Who pays for the prize and the delivery, recorded so it is never a
  -- disagreement after the draw.
  prize_paid_by text not null default 'marketplace' check (prize_paid_by in ('marketplace','vendor','shared')),
  -- Entry is free. Always. Kept as a constrained column rather than left
  -- implicit so that a future change has to argue with this line.
  entry_cost numeric not null default 0 check (entry_cost = 0),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (closes_at > opens_at)
);
create index if not exists giveaway_campaigns_status_idx on public.giveaway_campaigns(status, closes_at desc);

create table if not exists public.giveaway_entries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.giveaway_campaigns(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- A display name for the wheel that is not the person's full identity.
  display_name text not null default '' check (length(display_name) <= 60),
  eligible boolean not null default true,
  disqualified_reason text check (disqualified_reason is null or length(disqualified_reason) <= 300),
  created_at timestamptz not null default now(),
  -- One entry per person per campaign, enforced by the database rather than
  -- by the screen, because the screen is not where cheating happens.
  unique (campaign_id, user_id)
);
create index if not exists giveaway_entries_campaign_idx on public.giveaway_entries(campaign_id);

-- The draw. One row per campaign, created once and never rewritten.
create table if not exists public.giveaway_draws (
  campaign_id uuid primary key references public.giveaway_campaigns(id) on delete cascade,
  entry_count int not null,
  winners jsonb not null default '[]',
  drawn_at timestamptz not null default now(),
  drawn_by uuid references public.profiles(id),
  method text not null default 'gen_random_uuid order'
);

create table if not exists public.giveaway_claims (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.giveaway_campaigns(id) on delete cascade,
  entry_id uuid not null references public.giveaway_entries(id) on delete cascade,
  status text not null default 'notified'
    check (status in ('notified','contacted','confirmed','delivered','forfeited')),
  note text not null default '' check (length(note) <= 1000),
  updated_at timestamptz not null default now(),
  unique (campaign_id, entry_id)
);

alter table public.giveaway_campaigns enable row level security;
alter table public.giveaway_entries enable row level security;
alter table public.giveaway_draws enable row level security;
alter table public.giveaway_claims enable row level security;

-- Anyone may read a campaign that is actually running or finished. Drafts
-- stay invisible.
drop policy if exists giveaway_public_read on public.giveaway_campaigns;
create policy giveaway_public_read on public.giveaway_campaigns for select to anon, authenticated
  using (status in ('live','closed','drawn','fulfilled'));

drop policy if exists giveaway_staff_all on public.giveaway_campaigns;
create policy giveaway_staff_all on public.giveaway_campaigns for all to authenticated
  using (is_staff() or can_market() or vendor_id = my_vendor_id())
  with check (is_staff() or can_market() or vendor_id = my_vendor_id());

-- An entrant sees their own entry and nothing about anybody else. Staff see
-- all of them. Nobody else can read the list — it is a list of real people
-- who entered a competition, not public data.
drop policy if exists giveaway_entry_own on public.giveaway_entries;
create policy giveaway_entry_own on public.giveaway_entries for select to authenticated
  using (user_id = auth.uid() or is_staff() or can_market());

drop policy if exists giveaway_entry_insert on public.giveaway_entries;
create policy giveaway_entry_insert on public.giveaway_entries for insert to authenticated
  with check (false);   -- entry goes through enter_giveaway() only

drop policy if exists giveaway_entry_staff on public.giveaway_entries;
create policy giveaway_entry_staff on public.giveaway_entries for update to authenticated
  using (is_staff() or can_market()) with check (is_staff() or can_market());

-- The result is public once it exists. That is the point of a public draw.
drop policy if exists giveaway_draw_read on public.giveaway_draws;
create policy giveaway_draw_read on public.giveaway_draws for select to anon, authenticated using (true);

drop policy if exists giveaway_claim_staff on public.giveaway_claims;
create policy giveaway_claim_staff on public.giveaway_claims for all to authenticated
  using (is_staff() or can_market()) with check (is_staff() or can_market());

revoke all on public.giveaway_entries, public.giveaway_claims from anon;
grant select on public.giveaway_campaigns, public.giveaway_draws to anon, authenticated;
grant select, update on public.giveaway_entries to authenticated;
grant insert, update, delete on public.giveaway_campaigns to authenticated;
grant select, insert, update on public.giveaway_claims to authenticated;

-- Enter. The only way an entry is ever created.
create or replace function public.enter_giveaway(p_slug text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; me uuid := auth.uid(); nm text; existing uuid;
begin
  if me is null then raise exception 'Sign in to enter'; end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then raise exception 'No such giveaway'; end if;
  if c.status <> 'live' then raise exception 'This giveaway is not open'; end if;
  if now() < c.opens_at then raise exception 'This giveaway has not started'; end if;
  if now() > c.closes_at then raise exception 'Entries have closed'; end if;

  select id into existing from giveaway_entries where campaign_id = c.id and user_id = me;
  if existing is not null then return jsonb_build_object('entered', true, 'already', true); end if;

  -- A first name and the first letter of the surname. Never a phone number,
  -- an email address or a full name on a public wheel.
  select trim(split_part(coalesce(full_name, 'Entrant'), ' ', 1)
         || case when position(' ' in coalesce(full_name, '')) > 0
                 then ' ' || upper(left(split_part(full_name, ' ', 2), 1)) || '.'
                 else '' end)
    into nm from profiles where id = me;

  insert into giveaway_entries (campaign_id, user_id, display_name)
  values (c.id, me, coalesce(nullif(nm, ''), 'Entrant'));
  return jsonb_build_object('entered', true, 'already', false);
end $$;

-- Draw the winners.
--
-- The result is decided HERE, by the database, before any wheel spins. The
-- animation on screen is told who won and spins to that answer. An admin
-- cannot choose the winner, and running this twice cannot change it: the
-- draw row is written once and every later call returns the same result.
create or replace function public.draw_giveaway(p_slug text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; existing giveaway_draws%rowtype;
        picked jsonb; total int;
begin
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;
  select * into c from giveaway_campaigns where slug = p_slug for update;
  if not found then raise exception 'No such giveaway'; end if;

  select * into existing from giveaway_draws where campaign_id = c.id;
  if found then
    return jsonb_build_object('winners', existing.winners, 'entry_count', existing.entry_count,
                              'drawn_at', existing.drawn_at, 'repeat', true);
  end if;

  if now() <= c.closes_at then raise exception 'Wait until entries have closed'; end if;

  select count(*) into total from giveaway_entries where campaign_id = c.id and eligible;
  if total = 0 then raise exception 'Nobody entered'; end if;

  -- gen_random_uuid() is cryptographically random, so ordering by it gives a
  -- fair shuffle that nobody — including whoever runs this — can predict or
  -- steer.
  select jsonb_agg(jsonb_build_object('entry_id', e.id, 'name', e.display_name))
    into picked
    from (select id, display_name from giveaway_entries
           where campaign_id = c.id and eligible
           order by gen_random_uuid() limit c.winners) e;

  insert into giveaway_draws (campaign_id, entry_count, winners, drawn_by)
  values (c.id, total, coalesce(picked, '[]'::jsonb), auth.uid());

  update giveaway_campaigns set status = 'drawn' where id = c.id;

  insert into giveaway_claims (campaign_id, entry_id)
  select c.id, (w->>'entry_id')::uuid from jsonb_array_elements(coalesce(picked, '[]'::jsonb)) w
  on conflict do nothing;

  return jsonb_build_object('winners', picked, 'entry_count', total, 'repeat', false);
end $$;

-- What a visitor is allowed to see about a campaign: the prize, the counts
-- and the first names on the wheel. No contact details, ever.
create or replace function public.giveaway_public(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; d giveaway_draws%rowtype;
begin
  select * into c from giveaway_campaigns where slug = p_slug
     and status in ('live','closed','drawn','fulfilled');
  if not found then return null; end if;
  select * into d from giveaway_draws where campaign_id = c.id;

  return jsonb_build_object(
    'slug', c.slug, 'title', c.title, 'description', c.description,
    'prize_text', c.prize_text, 'prize_value', c.prize_value,
    'winners', c.winners, 'status', c.status, 'terms', c.terms,
    'area', c.area, 'min_age', c.min_age,
    'opens_at', c.opens_at, 'closes_at', c.closes_at,
    -- Enough to decide whether the thing can actually be sold today. The
    -- prize is sometimes the only one there is, and offering to sell a
    -- second is how you take money for something nobody can deliver.
    'product', (select jsonb_build_object('name', p.name, 'slug', p.slug,
                  'images', p.images, 'price', p.price, 'vendor_slug', v.slug,
                  'vendor_name', v.business_name, 'status', p.status,
                  'fulfilment', p.fulfilment, 'lead_time_days', p.lead_time_days,
                  'stock_available', p.stock_available, 'owner_type', p.owner_type)
                from products p left join vendors v on v.id = p.vendor_id
                where p.id = c.product_id),
    'entries', (select count(*) from giveaway_entries where campaign_id = c.id and eligible),
    'mine', (select exists (select 1 from giveaway_entries
               where campaign_id = c.id and user_id = auth.uid())),
    'names', coalesce((select jsonb_agg(x.display_name)
                from (select display_name from giveaway_entries
                       where campaign_id = c.id and eligible
                       order by created_at limit 300) x), '[]'::jsonb),
    'result', case when d.campaign_id is null then null
                   else jsonb_build_object('winners', d.winners, 'drawn_at', d.drawn_at,
                                           'entry_count', d.entry_count) end
  );
end $$;

revoke all on function public.enter_giveaway(text) from public;
revoke all on function public.draw_giveaway(text) from public, anon;
grant execute on function public.enter_giveaway(text) to authenticated;
grant execute on function public.draw_giveaway(text) to authenticated;
grant execute on function public.giveaway_public(text) to anon, authenticated;


-- ============================================================
-- SECTION 8 of 58 — 20261104_giveaway_conversion_REVIEW.sql
-- ============================================================

-- Turning a giveaway into something that pays for itself.
--
-- Three additions, each answering a real gap in the first version:
--
--   1. Consent, recorded properly. An entrant is not a mailing list. Zambia's
--      data protection rules require a lawful basis and a working way out, so
--      the opt-in is separate from entering, starts unticked, and every
--      change is stored with its time and where it came from. Entering a
--      giveaway never subscribes anybody to anything.
--
--   2. Attribution. A campaign already has everything needed to answer "what
--      did it actually produce" — orders carry a source, and the marketplace
--      already understands `campaign:<code>`. The giveaway now uses that, so
--      its orders land in the same reporting as everything else instead of
--      in a parallel system that disagrees with it.
--
--   3. A report that uses the word cost. Entries are not a result. What a
--      campaign is judged on is what it cost against the commission it
--      actually earned, and whether those customers came back.

-- --- consent ---------------------------------------------------------------
create table if not exists public.marketing_consent (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  granted boolean not null default false,
  channel text not null default 'email' check (channel in ('email','whatsapp','sms','any')),
  source text not null default '' check (length(source) <= 120),
  granted_at timestamptz,
  withdrawn_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.marketing_consent enable row level security;

drop policy if exists consent_own on public.marketing_consent;
create policy consent_own on public.marketing_consent for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists consent_staff_read on public.marketing_consent;
create policy consent_staff_read on public.marketing_consent for select to authenticated
  using (is_staff() or can_market());

revoke all on public.marketing_consent from anon;
grant select, insert, update on public.marketing_consent to authenticated;

-- Set or withdraw. Withdrawal keeps the row — proof that consent was given
-- and then taken back is the point of the record, and deleting it would
-- destroy the evidence that the withdrawal was honoured.
create or replace function public.set_marketing_consent(p_granted boolean, p_source text default '')
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  insert into marketing_consent (user_id, granted, source, granted_at, withdrawn_at)
  values (auth.uid(), p_granted, left(coalesce(p_source, ''), 120),
          case when p_granted then now() end,
          case when not p_granted then now() end)
  on conflict (user_id) do update set
    granted = excluded.granted,
    source = case when excluded.granted then excluded.source else marketing_consent.source end,
    granted_at = case when excluded.granted then now() else marketing_consent.granted_at end,
    withdrawn_at = case when excluded.granted then null else now() end,
    updated_at = now();
end $$;

revoke all on function public.set_marketing_consent(boolean, text) from public, anon;
grant execute on function public.set_marketing_consent(boolean, text) to authenticated;

-- --- what a campaign cost --------------------------------------------------
alter table public.giveaway_campaigns add column if not exists cost_prize numeric not null default 0 check (cost_prize >= 0);
alter table public.giveaway_campaigns add column if not exists cost_delivery numeric not null default 0 check (cost_delivery >= 0);
alter table public.giveaway_campaigns add column if not exists cost_promotion numeric not null default 0 check (cost_promotion >= 0);

-- Entering now records whether the person also opted in, so the opt-in rate
-- of a campaign can be judged without reading anybody's consent record.
alter table public.giveaway_entries add column if not exists opted_in boolean not null default false;

-- --- did it pay for itself -------------------------------------------------
--
-- Orders are matched by the attribution the marketplace already uses:
-- `campaign:<slug>`. Nothing here invents a second definition of a sale.
create or replace function public.giveaway_report(p_slug text, p_days int default 90)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; tag text; spend numeric; out jsonb;
begin
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then return null; end if;

  tag := 'campaign:' || c.slug;
  spend := coalesce(c.cost_prize, 0) + coalesce(c.cost_delivery, 0) + coalesce(c.cost_promotion, 0);

  select jsonb_build_object(
    'slug', c.slug,
    'title', c.title,
    'spend', spend,
    'paid_by', c.prize_paid_by,

    'entries', (select count(*) from giveaway_entries where campaign_id = c.id and eligible),
    'opted_in', (select count(*) from giveaway_entries where campaign_id = c.id and opted_in),

    -- Everything the campaign's own link brought in, over the window.
    'orders', (select count(*) from orders o
                where o.source = tag
                  and o.created_at >= c.opens_at
                  and o.created_at <= c.closes_at + make_interval(days => p_days)
                  and o.status not in ('cancelled','fraud_review')),
    'completed', (select count(*) from orders o
                   where o.source = tag and o.status = 'completed'
                     and o.created_at >= c.opens_at
                     and o.created_at <= c.closes_at + make_interval(days => p_days)),
    'sales', (select coalesce(sum(o.total), 0) from orders o
               where o.source = tag and o.status = 'completed'
                 and o.created_at >= c.opens_at
                 and o.created_at <= c.closes_at + make_interval(days => p_days)),

    -- What the marketplace actually keeps. Taken from the settlement records,
    -- which are the real fee figures, rather than from a percentage assumed
    -- here — an assumed rate would quietly disagree with the finance pages.
    'commission', (select coalesce(sum(st.marketplace_fee), 0)
                    from settlements st join orders o on o.id = st.order_id
                   where o.source = tag and o.status = 'completed'
                     and o.created_at >= c.opens_at
                     and o.created_at <= c.closes_at + make_interval(days => p_days)),

    -- People who entered and later bought ANYTHING, however they arrived.
    -- This is the number that says whether a giveaway built customers or
    -- just gathered people who wanted something free.
    --
    -- An order has no account on it — it is placed against a customer record
    -- keyed by phone number — so entrants are matched to orders by the phone
    -- on their profile. Someone who orders with a different number will not
    -- be counted, which makes this a floor rather than an exact figure. A
    -- number that understates is the right way round for deciding whether to
    -- spend money again.
    'entrants_who_bought', (select count(distinct e.user_id)
      from giveaway_entries e
      join profiles pr on pr.id = e.user_id
      where e.campaign_id = c.id
        and nullif(trim(coalesce(pr.phone, '')), '') is not null
        and exists (select 1 from orders o join customers cu on cu.id = o.customer_id
                     where cu.phone = pr.phone and o.status = 'completed'
                       and o.created_at >= c.opens_at)),

    'window_days', p_days
  ) into out;

  return out;
end $$;

revoke all on function public.giveaway_report(text, int) from public, anon;
grant execute on function public.giveaway_report(text, int) to authenticated;


-- ============================================================
-- SECTION 9 of 58 — 20261104_vendor_stock_REVIEW.sql
-- ============================================================

-- Stock that vendors can actually count, and a prize that cannot be sold.
--
-- Two problems, one cause.
--
-- A vendor could never enter HOW MANY of something they had — only flip a
-- switch marked "sold out" by hand. So the marketplace had no idea whether a
-- seller had one blender or thirty, and nothing stopped the same last item
-- being sold twice while the first order was still being confirmed.
--
-- That is also why a giveaway prize was at risk: checking that a second unit
-- exists is not the same as holding one back. Between the check and the draw,
-- ordinary checkout could sell both.
--
-- So: counting becomes optional per product (a baker working to order has no
-- shelf to count, and should not be made to pretend otherwise), and a live
-- giveaway holds its prize out of sale until it is over.

alter table public.products add column if not exists tracks_stock boolean not null default false;

-- Existing vendor products keep behaving exactly as they do today: counting
-- stays off until a vendor turns it on for a product.

create or replace function apply_movement(p_product uuid, p_type movement_type, p_qty int, p_reason text, p_ref_type text, p_ref_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into inventory_movements (product_id, type, quantity, reason, reference_type, reference_id, user_id)
  values (p_product, p_type, p_qty, p_reason, p_ref_type, p_ref_id, auth.uid());

  case p_type
    when 'purchase_received' then update products set stock_available = stock_available + p_qty where id = p_product;
    when 'reserve' then update products set stock_available = stock_available - p_qty, stock_reserved = stock_reserved + p_qty where id = p_product;
    when 'release' then update products set stock_available = stock_available + p_qty, stock_reserved = stock_reserved - p_qty where id = p_product;
    when 'sale' then update products set stock_reserved = stock_reserved - p_qty, stock_sold = stock_sold + p_qty where id = p_product;
    when 'return' then update products set stock_available = stock_available + p_qty, stock_returned = stock_returned + p_qty where id = p_product;
    when 'damage' then update products set stock_available = stock_available - p_qty, stock_damaged = stock_damaged + p_qty where id = p_product;
    when 'loss' then update products set stock_available = stock_available - p_qty, stock_lost = stock_lost + p_qty where id = p_product;
    when 'adjustment' then update products set stock_available = stock_available + p_qty where id = p_product;
  end case;

  -- Sold out flips the listing by itself, for a founder product or for a
  -- vendor product that counts its stock. A vendor who does not count keeps
  -- the manual switch they had.
  update products set status = 'out_of_stock'
   where id = p_product and stock_available <= 0 and status = 'published'
     and fulfilment = 'in_stock' and (owner_type = 'founder' or tracks_stock);
  update products set status = 'published' where id = p_product and stock_available > 0 and status = 'out_of_stock' and fulfilment = 'in_stock';
end $$;

create or replace function place_order(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c jsonb := payload->'customer';
  cust customers%rowtype;
  o orders%rowtype;
  item jsonb;
  prod products%rowtype;
  qty int;
  unit numeric;
  sub numeric := 0;
  rs resellers%rowtype;
  local_zone boolean := false;
  fee numeric := 0;
  flags text[] := '{}';
  v_source text := coalesce(payload->>'source', 'organic');
  v_channel text := coalesce(payload->>'channel', 'marketplace');
  v_seller text := 'founder';
  v_manual boolean := coalesce((payload->>'is_manual')::boolean, false);
  off offers%rowtype;
  pkg product_packages%rowtype;
  v_needed date := nullif(payload->>'needed_by', '')::date;
  v_referrer uuid;
  v_today date := lusaka_date(now());
  booked int;
  v_choices jsonb;
  v_store vendors%rowtype;
  v_campaign campaigns%rowtype;
  deal record;
  deals int;
  v_line numeric;
  v_disc numeric;
  v_coupon jsonb;
  v_basket_vendor uuid;
begin
  if v_manual and not (is_staff() or my_reseller_id() is not null) then raise exception 'Not allowed'; end if;
  if coalesce(c->>'full_name','') = '' then raise exception 'Please enter the customer''s name'; end if;
  if coalesce(c->>'phone','') = '' and not (v_manual and is_staff()) then raise exception 'Please enter a phone number'; end if;
  if jsonb_array_length(coalesce(payload->'items','[]'::jsonb)) = 0 then raise exception 'Cart is empty'; end if;

  -- customer (matched on phone)
  perform set_config('zm.order_fn', 'on', true);
  if coalesce(c->>'phone', '') = '' and v_manual and is_staff() then
    -- walk-in: sold in person, no phone given
    insert into customers (full_name, area, address, notes)
    values (coalesce(nullif(c->>'full_name', ''), 'Walk-in customer'), c->>'area', c->>'address', 'Walk-in sale')
    returning * into cust;
  else
  if length(norm_phone(c->>'phone')) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  -- An existing customer's saved details only change when staff record the sale; the order keeps its own address either way.
  insert into customers (full_name, phone, email, province_id, district_id, area, address)
  values (c->>'full_name', norm_phone(c->>'phone'), nullif(c->>'email',''), (c->>'province_id')::int, (c->>'district_id')::int, c->>'area', c->>'address')
  on conflict (phone) do update set
    full_name = case when is_staff() then excluded.full_name else customers.full_name end,
    email = case when is_staff() then coalesce(excluded.email, customers.email) else coalesce(customers.email, excluded.email) end,
    province_id = case when is_staff() then coalesce(excluded.province_id, customers.province_id) else coalesce(customers.province_id, excluded.province_id) end,
    district_id = case when is_staff() then coalesce(excluded.district_id, customers.district_id) else coalesce(customers.district_id, excluded.district_id) end,
    area = case when is_staff() then coalesce(excluded.area, customers.area) else coalesce(customers.area, excluded.area) end,
    address = case when is_staff() then coalesce(excluded.address, customers.address) else coalesce(customers.address, excluded.address) end
  returning * into cust;
  end if;

  -- campaign link (/go/code) or a vendor's own store link (/store-name): last link the customer used wins
  if coalesce(payload->>'campaign_code', '') <> '' then
    select * into v_campaign from campaigns where code = lower(payload->>'campaign_code');
    if found and v_source = 'organic' then v_source := 'campaign:' || v_campaign.code; end if;
  end if;
  if coalesce(payload->>'invite_code', '') <> '' and v_source = 'organic' then
    v_source := 'referral:' || lower(payload->>'invite_code');
  end if;
  if coalesce(payload->>'store_ref', '') <> '' then
    select * into v_store from vendors where slug = lower(payload->>'store_ref') and status = 'approved';
    if found and v_source = 'organic' then v_source := 'vendor:' || v_store.slug; end if;
  end if;

  -- reseller attribution
  if coalesce(payload->>'referral_code','') <> '' then
    select * into rs from resellers where code = lower(payload->>'referral_code') and status = 'approved';
    if found then
      v_seller := 'reseller';
      if v_source = 'organic' then v_source := 'reseller:' || rs.code; end if;
      if norm_phone(rs.phone) = cust.phone
         or exists (select 1 from profiles pf where pf.id = rs.user_id and norm_phone(pf.phone) = cust.phone)
         or (rs.user_id is not null and rs.user_id = auth.uid() and coalesce((payload->>'is_manual')::boolean, false) = false) then
        flags := array_append(flags, 'self_purchase');
      end if;
    end if;
  end if;

  -- the affiliate who first brought this customer keeps them on the books
  if rs.id is not null and cust.owner_reseller_id is null then
    update customers set owner_reseller_id = rs.id, owned_since = now() where id = cust.id;
    cust.owner_reseller_id := rs.id;
  end if;

  -- a customer an affiliate brought stays theirs for the full-commission window
  if rs.id is null and not v_manual and cust.owner_reseller_id is not null then
    declare keep_days int := greatest(0, setting_num('reseller_credit_days')::int);
    begin
      select r2.* into rs from resellers r2
       where r2.id = cust.owner_reseller_id and r2.status = 'approved'
         and coalesce(cust.owned_since, now()) > now() - (keep_days || ' days')::interval;
      if found then
        v_seller := 'reseller';
        if v_source = 'organic' then v_source := 'reseller:' || rs.code || ':repeat'; end if;
      end if;
    end;
  end if;

  -- a vendor who sent this shopper to ZaMarket
  if coalesce(payload->>'vendor_ref', '') <> '' then
    select v2.id into v_referrer from vendors v2 where v2.ref_code = lower(payload->>'vendor_ref') and v2.status = 'approved';
  end if;

  -- delivery zone
  if (c->>'district_id') is not null then
    select is_local_zone into local_zone from districts where id = (c->>'district_id')::int;
  end if;
  if local_zone then fee := delivery_charge(); end if;
  if setting_text('delivery_included') = 'true' then fee := 0; end if;
  -- "I will collect it myself": no trip, no fee.
  if coalesce((payload->>'collect')::boolean, false) then fee := 0; end if;

  insert into orders (customer_id, referrer_vendor_id, source, channel, seller_type, reseller_id, referral_code, province_id, district_id, area, address, instructions,
                      is_local, delivery_fee, delivery_fee_status, collection, is_manual, notes, risk_flags, created_by)
  values (cust.id, v_referrer, v_source, v_channel, v_seller, rs.id, nullif(payload->>'referral_code',''), (c->>'province_id')::int, (c->>'district_id')::int,
          c->>'area', c->>'address', c->>'instructions', local_zone, fee,
          case when coalesce((payload->>'collect')::boolean, false) then 'not_available'
               when local_zone then 'confirmed' else 'pending' end,
          coalesce((payload->>'collect')::boolean, false),
          v_manual, payload->>'notes', flags, auth.uid())
  returning * into o;

  for item in select * from jsonb_array_elements(payload->'items') loop
    select * into prod from products where id = (item->>'product_id')::uuid for update;
    if not found then raise exception 'Product not found'; end if;
    if prod.status not in ('published','out_of_stock') and not v_manual then raise exception 'Product % is not available', prod.name; end if;
    if prod.status = 'out_of_stock' and prod.fulfilment = 'in_stock' and prod.owner_type = 'vendor' and not v_manual then raise exception '% is out of stock', prod.name; end if;
    off := null;
    -- made-to-order: needs a date far enough ahead, on a day the seller bakes/makes, within their daily limit
    if prod.fulfilment in ('made_to_order', 'service') then
      if v_needed is null then
        raise exception '%', case when prod.fulfilment = 'service' then prod.name || ' needs a booking date. Please choose one.' else prod.name || ' is made to order. Please choose the date you need it.' end;
      end if;
      if v_needed < v_today + prod.lead_time_days then
        raise exception '% needs to be ordered % day(s) ahead. The earliest date is %.', prod.name, prod.lead_time_days, to_char(v_today + prod.lead_time_days, 'Dy DD Mon');
      end if;
      if prod.order_days is not null and array_length(prod.order_days, 1) > 0 and not (extract(dow from v_needed)::int = any(prod.order_days)) then
        raise exception '% is not available on %s. Please pick another date.', prod.name, to_char(v_needed, 'FMDay');
      end if;
    end if;
    if prod.sales_model in ('enquire', 'negotiate') and not v_manual then
      raise exception '% is sold by enquiry. Please use the Enquire button.', prod.name;
    end if;
    v_choices := coalesce(item->'choices', '{}'::jsonb);
    if prod.fulfilment = 'service' and prod.time_slots is not null and array_length(prod.time_slots, 1) > 0 then
      if coalesce(v_choices->>'Time', '') = '' or not ((v_choices->>'Time') = any(prod.time_slots)) then
        raise exception 'Please choose a time for %', prod.name;
      end if;
    end if;
    if coalesce(item->>'offer_id', '') <> '' then
      select * into off from offers where id = (item->>'offer_id')::uuid for update;
      if not found or off.product_id <> prod.id then raise exception 'That offer does not apply to %', prod.name; end if;
      if not offer_is_live(off) then raise exception 'The offer "%" has ended or sold out', off.name; end if;
      deals := greatest(1, coalesce((item->>'deals')::int, (item->>'quantity')::int, 1));
      select * into deal from offer_deal(off, prod.price, prod.normal_price);
      qty := deal.units * deals;
      v_line := deal.price * deals;
      if off.inventory_limit is not null and off.units_used + qty > off.inventory_limit then
        raise exception 'Only % left on the offer "%"', off.inventory_limit - off.units_used, off.name;
      end if;
      update offers set units_used = units_used + qty where id = off.id;
      -- a free item from another product (e.g. buy 2 shoes, get a T-shirt)
      if off.type = 'buy_x_get_y' and coalesce(off.config->>'giftProductId', '') <> '' then
        declare gift products%rowtype; gqty int := greatest(1, coalesce((off.config->>'freeQty')::int, 1)) * deals;
        begin
          select * into gift from products where id = (off.config->>'giftProductId')::uuid for update;
          if found then
            insert into order_items (order_id, product_id, offer_id, vendor_id, quantity, unit_price, unit_cost_snapshot, line_total, reserved_qty, note)
            values (o.id, gift.id, off.id, gift.vendor_id, gqty, 0, product_effective_cost(gift), 0,
                    case when gift.owner_type = 'founder' and gift.fulfilment = 'in_stock' then least(gqty, greatest(gift.stock_available, 0)) else 0 end,
                    'Free with ' || off.name);
            if gift.owner_type = 'founder' and gift.fulfilment = 'in_stock' and gift.stock_available > 0 then
              perform apply_movement(gift.id, 'reserve', least(gqty, gift.stock_available), 'Free gift on order ' || o.order_number, 'order', o.id);
            end if;
          end if;
        end;
      end if;
    elsif coalesce(item->>'package_id', '') <> '' then
      select * into pkg from product_packages where id = (item->>'package_id')::uuid and product_id = prod.id and active;
      if not found then raise exception 'That package is no longer available for %', prod.name; end if;
      qty := greatest(1, coalesce((item->>'quantity')::int, 1));
      v_line := pkg.price * qty;
    else
      qty := greatest(1, coalesce((item->>'quantity')::int, 1));
      unit := coalesce((item->>'unit_price')::numeric, prod.price);
      if unit <> prod.price and not is_staff() then unit := prod.price; end if;
      v_line := unit * qty;
    end if;
    if prod.fulfilment = 'service' and prod.time_slots is not null and array_length(prod.time_slots, 1) > 0 then
      select coalesce(sum(i.quantity), 0) into booked from order_items i join orders x on x.id = i.order_id
       where i.product_id = prod.id and x.needed_by = v_needed and i.choices->>'Time' = v_choices->>'Time'
         and x.status not in ('cancelled', 'refunded', 'returned', 'fraud_review') and x.id <> o.id;
      if booked + qty > prod.slot_capacity then
        raise exception '% at % on % is already booked. Please pick another time.', prod.name, v_choices->>'Time', to_char(v_needed, 'Dy DD Mon');
      end if;
    end if;
    if prod.fulfilment in ('made_to_order', 'service') and prod.daily_limit is not null then
      select coalesce(sum(i.quantity), 0) into booked from order_items i join orders x on x.id = i.order_id
       where i.product_id = prod.id and x.needed_by = v_needed and x.status not in ('cancelled', 'refunded', 'returned', 'fraud_review') and x.id <> o.id;
      if booked + qty > prod.daily_limit then
        raise exception '% is fully booked for %. Only % left that day.', prod.name, to_char(v_needed, 'Dy DD Mon'), greatest(prod.daily_limit - booked, 0);
      end if;
    end if;
    if coalesce(item->>'package_id', '') = '' then pkg := null; end if;
    insert into order_items (order_id, product_id, offer_id, vendor_id, quantity, unit_price, unit_cost_snapshot, line_total, reserved_qty, choices, note, package_id, package_name, vendor_take)
    values (o.id, prod.id, off.id, prod.vendor_id, qty, v_line / qty, product_effective_cost(prod), v_line,
            case when (prod.owner_type = 'founder' or prod.tracks_stock) and prod.fulfilment = 'in_stock' then least(qty, greatest(prod.stock_available, 0)) else 0 end,
            v_choices, nullif(left(coalesce(item->>'note', ''), 300), ''), pkg.id, pkg.name,
            -- what this vendor was promised per unit, frozen now
            case when prod.owner_type = 'vendor' then prod.vendor_price else null end);
    sub := sub + v_line;
    -- Counted stock is held the moment the order is placed, whoever owns the
    -- product. Without this a giveaway prize, or the last one on a shelf, can
    -- be sold twice over while the first order is still being confirmed.
    if (prod.owner_type = 'founder' or prod.tracks_stock) and prod.fulfilment = 'in_stock' then
      if prod.stock_available > 0 then
        perform apply_movement(prod.id, 'reserve', least(qty, prod.stock_available), 'Order ' || o.order_number, 'order', o.id);
      end if;
      if prod.stock_available < qty then
        flags := array_append(flags, 'not_enough_stock');
        update orders set risk_flags = flags where id = o.id;
      end if;
    end if;
  end loop;

  -- Delivery is quoted from the sellers actually in this order, not from the
  -- global figure alone. A seller further out carries a higher delivery fee in
  -- their terms, and somebody has to collect from them, so an order containing
  -- a Kitwe shop costs what the Kitwe trip costs. The highest applies, because
  -- one trip has to reach the furthest of them.
  --
  -- This has to run after the items exist: when the fee was first worked out
  -- above, the order had no lines yet and there was no seller to ask.
  if local_zone
     and not coalesce((payload->>'collect')::boolean, false)
     and setting_text('delivery_included') <> 'true' then
    select coalesce(max(delivery_charge(d.vendor_id)), delivery_charge())
      into fee
      from (select distinct vendor_id from order_items
             where order_id = o.id and vendor_id is not null) d;
    fee := coalesce(fee, delivery_charge());
  end if;

  -- free delivery: any live free-delivery offer on a product in this order whose minimum spend is met
  -- (local zone only; elsewhere the fee is still confirmed by phone)
  if local_zone and exists (
    select 1 from offers ofr join order_items oi on oi.product_id = ofr.product_id
    where oi.order_id = o.id and ofr.type = 'free_delivery' and offer_is_live(ofr)
      and sub >= coalesce((ofr.config->>'minSpend')::numeric, 0)
  ) then fee := 0; end if;

  if not exists (select 1 from order_items i join products p on p.id = i.product_id where i.order_id = o.id and p.fulfilment <> 'service') then
    fee := 0;
    update orders set delivery_fee_status = 'confirmed' where id = o.id;
  end if;
  if v_store.id is not null and exists (select 1 from order_items where order_id = o.id and vendor_id = v_store.id) then
    update orders set store_vendor_id = v_store.id, seller_type = case when seller_type = 'founder' then 'vendor' else seller_type end where id = o.id;
  end if;
  if v_campaign.id is not null then update orders set campaign_id = v_campaign.id where id = o.id; end if;
  -- A coupon, if one was given and it stands up. Checked here rather than
  -- trusted from the browser: the discount is money, so the number that counts
  -- is the one the database works out, not the one the page sent.
  v_disc := 0;
  if coalesce(payload->>'coupon','') <> '' then
    -- Which seller this basket belongs to, if it is all from one. A seller's
    -- own coupon applies to their goods however the shopper arrived; it is
    -- only refused when the basket also holds somebody else's items, because
    -- then the discount could not be charged to them alone.
    select case when count(*) = 1 then (array_agg(vendor_id))[1] else null end
      into v_basket_vendor
      from (select distinct vendor_id from order_items
             where order_id = o.id and vendor_id is not null) one_seller;
    v_coupon := coupon_check(payload->>'coupon', sub, coalesce(v_basket_vendor, v_store.id));
    if coalesce((v_coupon->>'ok')::boolean, false) then
      v_disc := coalesce((v_coupon->>'discount')::numeric, 0);
      update orders set coupon_id = (v_coupon->>'id')::uuid, discount = v_disc where id = o.id;
      update coupons set used_count = used_count + 1 where id = (v_coupon->>'id')::uuid;
      insert into coupon_uses (coupon_id, order_id, customer_id, discount)
      values ((v_coupon->>'id')::uuid, o.id, cust.id, v_disc);
    end if;
  end if;

  update orders set subtotal = sub, delivery_fee = fee, total = greatest(sub - v_disc, 0) + fee,
    needed_by = case when exists (select 1 from order_items i join products p on p.id = i.product_id where i.order_id = o.id and p.fulfilment in ('made_to_order', 'service')) then v_needed else null end
  where id = o.id;
  if exists (select 1 from order_items i join products p on p.id = i.product_id where i.order_id = o.id and p.fulfilment <> 'service') then
    insert into deliveries (order_id, status) values (o.id, (case when local_zone then 'fee_confirmed' else 'fee_pending' end)::delivery_status);
  end if;
  -- referral: a friend invited by an existing customer (not themselves), on their first order
  if coalesce(payload->>'invite_code', '') <> '' then
    declare r referrals%rowtype;
    begin
      select * into r from referrals where code = lower(payload->>'invite_code') and order_id is null limit 1;
      if found and r.referrer_phone <> cust.phone
         and not exists (select 1 from orders x where x.customer_id = cust.id and x.id <> o.id and x.status not in ('cancelled','fraud_review')) then
        update orders set invite_code = r.code where id = o.id;
        insert into referrals (referrer_name, referrer_phone, referrer_customer_id, referred_phone, order_id, reward, status)
        values (r.referrer_name, r.referrer_phone, r.referrer_customer_id, cust.phone, o.id, setting_num('referral_reward'), 'purchased');
      end if;
    end;
  end if;
  -- any open lead for this phone is won
  update leads set stage = 'won', order_id = o.id, next_follow_up = null, updated_at = now()
   where cust.phone is not null and phone = cust.phone and stage in ('new','contacted','engaged');
  insert into lead_activities (lead_id, kind, outcome, note)
  select id, 'system', 'ordered', 'Placed order #' || o.order_number from leads where order_id = o.id;
  perform log_audit(case when v_manual then 'order.manual' else 'order.placed' end, 'orders', o.id, null,
    jsonb_build_object('total', sub + fee, 'source', v_source, 'channel', v_channel, 'seller', v_seller));

  perform set_config('zm.order_fn', 'off', true);
  return jsonb_build_object('order_id', o.id, 'order_number', o.order_number, 'total', sub + fee, 'is_local', local_zone);
end $$;

-- --- holding the prize -----------------------------------------------------
--
-- A giveaway going live takes its prize out of sale. Cancelling or finishing
-- gives it back. Both go through the same movement ledger as every other
-- stock change, so the reservation is visible in the inventory history rather
-- than being a number that silently moved.
create or replace function public.reserve_giveaway_prize(p_slug text, p_hold boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; p products%rowtype; want int; got int;
begin
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then raise exception 'No such giveaway'; end if;
  if c.product_id is null then return jsonb_build_object('held', 0, 'why', 'no product'); end if;

  select * into p from products where id = c.product_id for update;
  if not found then return jsonb_build_object('held', 0, 'why', 'product gone'); end if;

  -- Made to order and services are made on request: there is nothing on a
  -- shelf to hold, and holding would wrongly block real orders.
  if p.fulfilment <> 'in_stock' then return jsonb_build_object('held', 0, 'why', 'made to order'); end if;
  if not (p.owner_type = 'founder' or p.tracks_stock) then
    return jsonb_build_object('held', 0, 'why', 'this seller does not count stock');
  end if;

  want := greatest(c.winners, 1);

  if p_hold then
    got := least(want, greatest(p.stock_available, 0));
    if got > 0 then
      perform apply_movement(p.id, 'reserve', got,
        'Held for giveaway ' || c.slug, 'giveaway', c.id);
    end if;
    return jsonb_build_object('held', got, 'wanted', want,
      'short', want - got);
  end if;

  -- Giving it back: only what this campaign actually took.
  select coalesce(sum(m.quantity), 0) into got
    from inventory_movements m
   where m.reference_type = 'giveaway' and m.reference_id = c.id and m.type = 'reserve';
  select got - coalesce(sum(m.quantity), 0) into got
    from inventory_movements m
   where m.reference_type = 'giveaway' and m.reference_id = c.id and m.type = 'release';
  if got > 0 then
    perform apply_movement(p.id, 'release', got,
      'Giveaway ' || c.slug || ' ended', 'giveaway', c.id);
  end if;
  return jsonb_build_object('released', greatest(got, 0));
end $$;

revoke all on function public.reserve_giveaway_prize(text, boolean) from public, anon;
grant execute on function public.reserve_giveaway_prize(text, boolean) to authenticated;

-- --- a vendor counting their own stock -------------------------------------
--
-- Turning counting on, and setting or adding to the number. A vendor may only
-- touch their own products, and the change goes through the movement ledger
-- like every other stock change so the history is honest.
create or replace function public.vendor_set_stock(p_product uuid, p_count int, p_track boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p products%rowtype; diff int;
begin
  select * into p from products where id = p_product for update;
  if not found then raise exception 'No such product'; end if;
  if not (p.vendor_id = my_vendor_id() or is_staff()) then raise exception 'Not your product'; end if;
  if p_count < 0 then raise exception 'Stock cannot be negative'; end if;

  update products set tracks_stock = p_track where id = p.id;

  if not p_track then
    return jsonb_build_object('tracking', false);
  end if;

  -- Recorded as an adjustment, with a reason, rather than by writing the
  -- number straight over the old one. A count that changes with no trace is
  -- how stock quietly stops matching the shelf.
  diff := p_count - greatest(p.stock_available, 0);
  if diff <> 0 then
    perform apply_movement(p.id, 'adjustment', diff,
      case when diff > 0 then 'Seller added stock' else 'Seller corrected the count' end,
      'vendor', p.vendor_id);
  end if;

  select * into p from products where id = p.id;
  return jsonb_build_object('tracking', true, 'available', p.stock_available, 'status', p.status);
end $$;

revoke all on function public.vendor_set_stock(uuid, int, boolean) from public, anon;
grant execute on function public.vendor_set_stock(uuid, int, boolean) to authenticated;


-- ============================================================
-- SECTION 10 of 58 — 20261104_ai_blog_quota_REVIEW.sql
-- ============================================================

-- APPLY IN SUPABASE SQL EDITOR BEFORE ENABLING THE AI BLOG WRITER.
-- Staff-only, database-enforced hourly and daily usage caps; does not change posts.
create table if not exists public.ai_blog_generations (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_blog_generations_user_created_idx
  on public.ai_blog_generations(user_id, created_at desc);
alter table public.ai_blog_generations enable row level security;
revoke all on public.ai_blog_generations from anon, authenticated;

create or replace function public.claim_ai_blog_generation() returns boolean
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null or not (public.is_staff() or public.can_market()) then
    raise exception 'Marketing permission required' using errcode = '42501';
  end if;
  -- Serialize quota checking per signed-in user. No client can bypass this RPC.
  perform pg_advisory_xact_lock(hashtext(uid::text));
  if (select count(*) from public.ai_blog_generations
      where user_id = uid and created_at >= now() - interval '1 hour') >= 6
     or (select count(*) from public.ai_blog_generations
      where user_id = uid and created_at >= now() - interval '1 day') >= 20 then
    return false;
  end if;
  insert into public.ai_blog_generations (user_id) values (uid);
  return true;
end;
$$;
revoke all on function public.claim_ai_blog_generation() from public, anon;
grant execute on function public.claim_ai_blog_generation() to authenticated;

-- Optional periodic cleanup (e.g. a monthly admin maintenance job):
-- delete from public.ai_blog_generations where created_at < now() - interval '90 days';


-- ============================================================
-- SECTION 11 of 58 — 20261105_promo_referrals_REVIEW.sql
-- ============================================================

-- Giveaway non-winner referral rewards.
--
-- Someone who entered a giveaway and did not win gets a limited window in
-- which they can earn a FIXED amount of kwacha for every qualifying sale they
-- bring, without having to buy anything first or be an approved affiliate.
--
-- The money is the same kind of money an affiliate earns. It is written into
-- the same `commissions` ledger, with the same statuses, the same grace
-- period, the same reversal on a refund and the same payout route. That is
-- deliberate: one ledger means one place where money can go wrong, and the
-- reversal and payout code that already works keeps working.
--
-- What is different from an affiliate:
--   * the amount is a fixed figure the admin sets, not a percentage
--   * it expires
--   * it is capped, per campaign and per person
--   * it is refused outright when the commission on the sale could not pay it

-- ---------------------------------------------------------------- who earns

create table if not exists public.promo_referrers (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.giveaway_campaigns(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  code text not null unique,
  opens_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (campaign_id, user_id)
);
create index if not exists promo_referrers_code_idx on public.promo_referrers(lower(code));
create index if not exists promo_referrers_user_idx on public.promo_referrers(user_id);

-- --------------------------------------------------- what the campaign pays

alter table public.giveaway_campaigns
  add column if not exists referral_reward numeric not null default 0 check (referral_reward >= 0),
  add column if not exists referral_days int not null default 7 check (referral_days between 1 and 90),
  add column if not exists referral_budget numeric not null default 0 check (referral_budget >= 0),
  add column if not exists referral_max_per_person numeric not null default 0 check (referral_max_per_person >= 0),
  add column if not exists referral_funded_by text not null default 'zamarket'
    check (referral_funded_by in ('zamarket', 'vendor', 'shared')),
  add column if not exists referral_opens_at timestamptz,
  add column if not exists referral_closes_at timestamptz;

-- Which products a non-winner may promote, and what each one pays. A reward
-- is per product because a K15 reward is sensible on a K900 fryer and
-- ruinous on a K22 loaf of bread.
create table if not exists public.giveaway_reward_products (
  campaign_id uuid not null references public.giveaway_campaigns(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  reward numeric not null check (reward > 0),
  added_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key (campaign_id, product_id)
);

alter table public.orders add column if not exists promo_referrer_id uuid references public.promo_referrers(id);
create index if not exists orders_promo_referrer_idx on public.orders(promo_referrer_id);

-- ------------------------------------------- the ledger accepts both earners

alter table public.commissions alter column reseller_id drop not null;
alter table public.commissions add column if not exists promo_referrer_id uuid references public.promo_referrers(id);
alter table public.commissions drop constraint if exists commissions_one_earner;
alter table public.commissions add constraint commissions_one_earner check (
  (reseller_id is not null and promo_referrer_id is null)
  or (reseller_id is null and promo_referrer_id is not null)
);
-- One reward per order per referrer, so a retried status change cannot pay twice.
create unique index if not exists commissions_promo_once
  on public.commissions(order_id, promo_referrer_id)
  where promo_referrer_id is not null and order_id is not null;

-- --------------------------------------------------- the affordability rule

-- Can this product pay this reward out of the commission the sale earns?
--
-- At a 10% marketplace fee a K15 reward needs a K150 order to break even.
-- Below that every referral loses money, which is the quiet way a promotion
-- eats a business. When the vendor is funding the reward the marketplace fee
-- is not the constraint, but the vendor's own margin is, so the figure is
-- still reported rather than waved through.
create or replace function public.promo_reward_affordable(p_product uuid, p_reward numeric, p_funded_by text default 'zamarket')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare p products%rowtype; v vendors%rowtype; pct numeric; earns numeric;
begin
  select * into p from products where id = p_product;
  if not found then return jsonb_build_object('ok', false, 'reason', 'No such product'); end if;
  if p.owner_type = 'vendor' then
    select * into v from vendors where id = p.vendor_id;
    pct := coalesce(v.fee_pct_override, setting_num('marketplace_fee_pct'));
  else
    -- The marketplace's own stock earns its whole margin, not a fee.
    pct := 100;
  end if;
  earns := round(p.price * pct / 100.0, 2);
  return jsonb_build_object(
    'ok', (p_funded_by <> 'zamarket') or (earns >= p_reward),
    'product', p.name,
    'price', p.price,
    'commission', earns,
    'reward', p_reward,
    'margin', round(earns - p_reward, 2),
    'break_even_price', case when pct > 0 then round(p_reward * 100.0 / pct, 2) else null end,
    'reason', case
      when (p_funded_by <> 'zamarket') or (earns >= p_reward) then null
      else 'This sale earns K' || to_char(earns, 'FM999999990.00') || ' but the reward is K'
           || to_char(p_reward, 'FM999999990.00') || '. Raise the price above K'
           || to_char(round(p_reward * 100.0 / nullif(pct, 0), 2), 'FM999999990.00')
           || ', lower the reward, or have the vendor fund it.' end
  );
end $$;

-- Staff add an eligible product through this, so the guard cannot be skipped.
create or replace function public.set_reward_product(p_slug text, p_product uuid, p_reward numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; verdict jsonb;
begin
  if not (is_staff() or can_market()) then
    raise exception 'Marketing permission required' using errcode = '42501';
  end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then raise exception 'No such giveaway'; end if;
  if coalesce(p_reward, 0) <= 0 then raise exception 'The reward must be more than zero'; end if;

  verdict := promo_reward_affordable(p_product, p_reward, c.referral_funded_by);
  if not (verdict->>'ok')::boolean then
    raise exception '%', verdict->>'reason' using errcode = 'check_violation';
  end if;

  insert into giveaway_reward_products (campaign_id, product_id, reward, added_by)
  values (c.id, p_product, p_reward, auth.uid())
  on conflict (campaign_id, product_id) do update set reward = excluded.reward, added_by = excluded.added_by;
  return verdict;
end $$;

create or replace function public.remove_reward_product(p_slug text, p_product uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (is_staff() or can_market()) then
    raise exception 'Marketing permission required' using errcode = '42501';
  end if;
  delete from giveaway_reward_products rp using giveaway_campaigns c
   where rp.campaign_id = c.id and c.slug = p_slug and rp.product_id = p_product;
end $$;

-- ------------------------------------------------- opening the window

-- Called once, after the draw. Everyone who entered, was eligible, and did
-- not win gets a code and a deadline.
create or replace function public.open_giveaway_referrals(p_slug text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; d giveaway_draws%rowtype; made int := 0; ends timestamptz;
begin
  if not (is_staff() or can_market()) then
    raise exception 'Marketing permission required' using errcode = '42501';
  end if;
  select * into c from giveaway_campaigns where slug = p_slug for update;
  if not found then raise exception 'No such giveaway'; end if;
  select * into d from giveaway_draws where campaign_id = c.id;
  if not found then raise exception 'Draw the winners first'; end if;
  if c.referral_reward <= 0 then raise exception 'Set the referral reward first'; end if;
  if not exists (select 1 from giveaway_reward_products where campaign_id = c.id) then
    raise exception 'Choose at least one product people may promote';
  end if;

  -- Re-running must not extend anybody's window, so the dates are fixed the
  -- first time and reused afterwards.
  if c.referral_opens_at is null then
    ends := now() + (c.referral_days || ' days')::interval;
    update giveaway_campaigns set referral_opens_at = now(), referral_closes_at = ends where id = c.id;
  else
    ends := c.referral_closes_at;
  end if;

  insert into promo_referrers (campaign_id, user_id, code, opens_at, expires_at)
  select c.id, e.user_id,
         'G' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 7)),
         coalesce(c.referral_opens_at, now()), ends
    from giveaway_entries e
   where e.campaign_id = c.id
     and e.eligible
     and e.user_id is not null
     -- not a winner
     and not exists (
       select 1 from jsonb_array_elements(coalesce(d.winners, '[]'::jsonb)) w
        where (w->>'user_id')::uuid = e.user_id)
  on conflict (campaign_id, user_id) do nothing;
  get diagnostics made = row_count;

  perform log_audit('giveaway.referrals_opened', 'giveaway_campaigns', c.id, null,
                    jsonb_build_object('invited', made, 'closes_at', ends), null);
  return jsonb_build_object('invited', made, 'closes_at', ends);
end $$;

-- ------------------------------------------------- what the participant sees

create or replace function public.my_promo_referral(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; r promo_referrers%rowtype; earned numeric; pending numeric;
begin
  if auth.uid() is null then return null; end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then return null; end if;
  select * into r from promo_referrers where campaign_id = c.id and user_id = auth.uid();
  if not found then return null; end if;

  select coalesce(sum(amount) filter (where status in ('verified','approved','paid')), 0),
         coalesce(sum(amount) filter (where status = 'pending'), 0)
    into earned, pending
    from commissions where promo_referrer_id = r.id;

  return jsonb_build_object(
    'code', r.code,
    'expires_at', r.expires_at,
    'open', now() between r.opens_at and r.expires_at,
    'reward', c.referral_reward,
    'cap', c.referral_max_per_person,
    'earned', earned,
    'pending', pending,
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', p.name, 'slug', p.slug, 'price', p.price, 'reward', rp.reward,
        'images', p.images, 'vendor_slug', v.slug)
        order by rp.reward desc)
      from giveaway_reward_products rp
      join products p on p.id = rp.product_id
      left join vendors v on v.id = p.vendor_id
     where rp.campaign_id = c.id and p.status = 'published'), '[]'::jsonb)
  );
end $$;

-- ------------------------------------------------------------- the award

-- Called when an order completes. Returns the amount awarded, or zero with a
-- reason. Everything that could cost money twice is checked here, inside one
-- transaction, with the campaign row locked.
create or replace function public.award_promo_referral(p_order uuid)
returns numeric language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype; r promo_referrers%rowtype; c giveaway_campaigns%rowtype;
  cust customers%rowtype; reward numeric := 0; spent numeric; mine numeric; note text;
begin
  select * into o from orders where id = p_order;
  if not found or o.promo_referrer_id is null then return 0; end if;
  -- An approved affiliate is already being paid for this order; never both.
  if o.reseller_id is not null then return 0; end if;
  if exists (select 1 from commissions where order_id = p_order and promo_referrer_id = o.promo_referrer_id) then
    return 0;
  end if;

  select * into r from promo_referrers where id = o.promo_referrer_id;
  select * into c from giveaway_campaigns where id = r.campaign_id for update;
  select * into cust from customers where id = o.customer_id;

  -- The sale had to happen inside the published window. Settling it later is
  -- fine; earning it later is not.
  if o.created_at > r.expires_at or o.created_at < r.opens_at then
    note := 'Order placed outside the referral window';
  -- The reward is for bringing a NEW customer. A repeat buyer is not one.
  elsif exists (
    select 1 from orders x where x.customer_id = o.customer_id and x.id <> o.id
      and x.status = 'completed' and x.created_at < o.created_at) then
    note := 'Not a new customer';
  -- Referring yourself is not referring anybody. Both numbers are normalised
  -- before comparing: an order written straight into the table, or imported,
  -- may hold "+26097..." where the profile holds "097...", and comparing the
  -- raw strings silently lets every self-referral through.
  elsif cust.id is not null and (
      exists (select 1 from profiles pf where pf.id = r.user_id
                and norm_phone(pf.phone) = norm_phone(cust.phone))
      or r.user_id = o.created_by) then
    note := 'Self-referral';
  elsif 'self_purchase' = any(coalesce(o.risk_flags, '{}')) then
    note := 'Flagged as a self purchase';
  end if;

  if note is null then
    -- Only the products the admin approved, at the rate they approved.
    select coalesce(sum(rp.reward * oi.quantity), 0) into reward
      from order_items oi
      join giveaway_reward_products rp on rp.product_id = oi.product_id and rp.campaign_id = c.id
     where oi.order_id = p_order;
    if reward <= 0 then note := 'No approved product in this order'; end if;
  end if;

  if note is null and c.referral_max_per_person > 0 then
    select coalesce(sum(amount), 0) into mine from commissions
     where promo_referrer_id = r.id and status <> 'reversed';
    if mine >= c.referral_max_per_person then
      note := 'This person has reached their cap';
    else
      reward := least(reward, c.referral_max_per_person - mine);
    end if;
  end if;

  if note is null and c.referral_budget > 0 then
    select coalesce(sum(cm.amount), 0) into spent from commissions cm
      join promo_referrers pr on pr.id = cm.promo_referrer_id
     where pr.campaign_id = c.id and cm.status <> 'reversed';
    if spent >= c.referral_budget then
      note := 'Campaign reward budget is spent';
    else
      -- Never go a ngwee over the budget the founder approved.
      reward := least(reward, c.referral_budget - spent);
    end if;
  end if;

  if note is not null or reward <= 0 then
    insert into commissions (order_id, promo_referrer_id, base_amount, rate_type, rate_value,
                             amount, status, eligible_at, notes)
    values (p_order, r.id, o.subtotal, 'fixed', 0, 0, 'rejected', now(),
            coalesce(note, 'No reward due'))
    on conflict do nothing;
    return 0;
  end if;

  insert into commissions (order_id, promo_referrer_id, base_amount, rate_type, rate_value,
                           amount, status, eligible_at, notes)
  values (p_order, r.id, o.subtotal, 'fixed', reward, reward, 'pending',
          now() + (setting_num('commission_grace_hours') || ' hours')::interval,
          'Giveaway referral · ' || c.slug);
  return reward;
end $$;

-- ------------------------------------------------------------- reporting

create or replace function public.giveaway_referral_report(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype;
begin
  if not (is_staff() or can_market()) then return null; end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then return null; end if;

  return jsonb_build_object(
    'slug', c.slug,
    'reward', c.referral_reward,
    'budget', c.referral_budget,
    'funded_by', c.referral_funded_by,
    'opens_at', c.referral_opens_at,
    'closes_at', c.referral_closes_at,
    'open', c.referral_closes_at is not null and now() < c.referral_closes_at,
    'referrers', (select count(*) from promo_referrers where campaign_id = c.id),
    'referrers_earning', (select count(distinct cm.promo_referrer_id) from commissions cm
                            join promo_referrers pr on pr.id = cm.promo_referrer_id
                           where pr.campaign_id = c.id and cm.amount > 0 and cm.status <> 'reversed'),
    'orders', (select count(*) from orders o join promo_referrers pr on pr.id = o.promo_referrer_id
                where pr.campaign_id = c.id),
    'sales', coalesce((select sum(o.subtotal) from orders o
                         join promo_referrers pr on pr.id = o.promo_referrer_id
                        where pr.campaign_id = c.id and o.status = 'completed'), 0),
    -- What the marketplace actually keeps on those orders.
    'commission', coalesce((select sum(s.marketplace_fee) from settlements s
                              join orders o on o.id = s.order_id
                              join promo_referrers pr on pr.id = o.promo_referrer_id
                             where pr.campaign_id = c.id and s.status <> 'cancelled'), 0),
    'rewards_pending', coalesce((select sum(cm.amount) from commissions cm
                                   join promo_referrers pr on pr.id = cm.promo_referrer_id
                                  where pr.campaign_id = c.id and cm.status = 'pending'), 0),
    'rewards_owed', coalesce((select sum(cm.amount) from commissions cm
                                join promo_referrers pr on pr.id = cm.promo_referrer_id
                               where pr.campaign_id = c.id and cm.status in ('verified','approved')), 0),
    'rewards_paid', coalesce((select sum(cm.amount) from commissions cm
                                join promo_referrers pr on pr.id = cm.promo_referrer_id
                               where pr.campaign_id = c.id and cm.status = 'paid'), 0),
    'rewards_reversed', coalesce((select sum(cm.amount) from commissions cm
                                    join promo_referrers pr on pr.id = cm.promo_referrer_id
                                   where pr.campaign_id = c.id and cm.status = 'reversed'), 0),
    'budget_left', greatest(0, c.referral_budget - coalesce((select sum(cm.amount) from commissions cm
                                join promo_referrers pr on pr.id = cm.promo_referrer_id
                               where pr.campaign_id = c.id and cm.status <> 'reversed'), 0)),
    'rejected', coalesce((select jsonb_agg(jsonb_build_object('order', o.order_number, 'why', cm.notes))
                            from commissions cm
                            join promo_referrers pr on pr.id = cm.promo_referrer_id
                            left join orders o on o.id = cm.order_id
                           where pr.campaign_id = c.id and cm.status = 'rejected'), '[]'::jsonb),
    'products', coalesce((select jsonb_agg(jsonb_build_object(
                            'name', p.name, 'price', p.price, 'reward', rp.reward,
                            'check', promo_reward_affordable(p.id, rp.reward, c.referral_funded_by)))
                            from giveaway_reward_products rp join products p on p.id = rp.product_id
                           where rp.campaign_id = c.id), '[]'::jsonb)
  );
end $$;

-- ------------------------------------------------------------ permissions

alter table public.promo_referrers enable row level security;
alter table public.giveaway_reward_products enable row level security;

drop policy if exists promo_referrers_mine on public.promo_referrers;
create policy promo_referrers_mine on public.promo_referrers for select to authenticated
  using (user_id = auth.uid() or is_staff() or can_market());

drop policy if exists reward_products_read on public.giveaway_reward_products;
create policy reward_products_read on public.giveaway_reward_products for select to anon, authenticated
  using (true);

revoke all on public.promo_referrers from anon, authenticated;
grant select on public.promo_referrers to authenticated;
revoke all on public.giveaway_reward_products from anon, authenticated;
grant select on public.giveaway_reward_products to anon, authenticated;

revoke all on function public.open_giveaway_referrals(text) from public, anon;
revoke all on function public.set_reward_product(text, uuid, numeric) from public, anon;
revoke all on function public.remove_reward_product(text, uuid) from public, anon;
revoke all on function public.giveaway_referral_report(text) from public, anon;
revoke all on function public.award_promo_referral(uuid) from public, anon, authenticated;
grant execute on function public.open_giveaway_referrals(text) to authenticated;
grant execute on function public.set_reward_product(text, uuid, numeric) to authenticated;
grant execute on function public.remove_reward_product(text, uuid) to authenticated;
grant execute on function public.giveaway_referral_report(text) to authenticated;
grant execute on function public.promo_reward_affordable(uuid, numeric, text) to authenticated;
grant execute on function public.my_promo_referral(text) to authenticated;

-- ---------------------------------------- attribution at the point of sale
--
-- place_order and set_order_status are reproduced here with the giveaway
-- referral added. They were generated from the current definitions rather
-- than retyped, so nothing else in them has changed.

create or replace function place_order(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c jsonb := payload->'customer';
  cust customers%rowtype;
  o orders%rowtype;
  item jsonb;
  prod products%rowtype;
  qty int;
  unit numeric;
  sub numeric := 0;
  rs resellers%rowtype;
  pr promo_referrers%rowtype;
  local_zone boolean := false;
  fee numeric := 0;
  flags text[] := '{}';
  v_source text := coalesce(payload->>'source', 'organic');
  v_channel text := coalesce(payload->>'channel', 'marketplace');
  v_seller text := 'founder';
  v_manual boolean := coalesce((payload->>'is_manual')::boolean, false);
  off offers%rowtype;
  pkg product_packages%rowtype;
  v_needed date := nullif(payload->>'needed_by', '')::date;
  v_referrer uuid;
  v_today date := lusaka_date(now());
  booked int;
  v_choices jsonb;
  v_store vendors%rowtype;
  v_campaign campaigns%rowtype;
  deal record;
  deals int;
  v_line numeric;
  v_disc numeric;
  v_coupon jsonb;
  v_basket_vendor uuid;
begin
  if v_manual and not (is_staff() or my_reseller_id() is not null) then raise exception 'Not allowed'; end if;
  if coalesce(c->>'full_name','') = '' then raise exception 'Please enter the customer''s name'; end if;
  if coalesce(c->>'phone','') = '' and not (v_manual and is_staff()) then raise exception 'Please enter a phone number'; end if;
  if jsonb_array_length(coalesce(payload->'items','[]'::jsonb)) = 0 then raise exception 'Cart is empty'; end if;

  -- customer (matched on phone)
  perform set_config('zm.order_fn', 'on', true);
  if coalesce(c->>'phone', '') = '' and v_manual and is_staff() then
    -- walk-in: sold in person, no phone given
    insert into customers (full_name, area, address, notes)
    values (coalesce(nullif(c->>'full_name', ''), 'Walk-in customer'), c->>'area', c->>'address', 'Walk-in sale')
    returning * into cust;
  else
  if length(norm_phone(c->>'phone')) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  -- An existing customer's saved details only change when staff record the sale; the order keeps its own address either way.
  insert into customers (full_name, phone, email, province_id, district_id, area, address)
  values (c->>'full_name', norm_phone(c->>'phone'), nullif(c->>'email',''), (c->>'province_id')::int, (c->>'district_id')::int, c->>'area', c->>'address')
  on conflict (phone) do update set
    full_name = case when is_staff() then excluded.full_name else customers.full_name end,
    email = case when is_staff() then coalesce(excluded.email, customers.email) else coalesce(customers.email, excluded.email) end,
    province_id = case when is_staff() then coalesce(excluded.province_id, customers.province_id) else coalesce(customers.province_id, excluded.province_id) end,
    district_id = case when is_staff() then coalesce(excluded.district_id, customers.district_id) else coalesce(customers.district_id, excluded.district_id) end,
    area = case when is_staff() then coalesce(excluded.area, customers.area) else coalesce(customers.area, excluded.area) end,
    address = case when is_staff() then coalesce(excluded.address, customers.address) else coalesce(customers.address, excluded.address) end
  returning * into cust;
  end if;

  -- campaign link (/go/code) or a vendor's own store link (/store-name): last link the customer used wins
  if coalesce(payload->>'campaign_code', '') <> '' then
    select * into v_campaign from campaigns where code = lower(payload->>'campaign_code');
    if found and v_source = 'organic' then v_source := 'campaign:' || v_campaign.code; end if;
  end if;
  if coalesce(payload->>'invite_code', '') <> '' and v_source = 'organic' then
    v_source := 'referral:' || lower(payload->>'invite_code');
  end if;
  if coalesce(payload->>'store_ref', '') <> '' then
    select * into v_store from vendors where slug = lower(payload->>'store_ref') and status = 'approved';
    if found and v_source = 'organic' then v_source := 'vendor:' || v_store.slug; end if;
  end if;

  -- reseller attribution
  if coalesce(payload->>'referral_code','') <> '' then
    select * into rs from resellers where code = lower(payload->>'referral_code') and status = 'approved';
    if found then
      v_seller := 'reseller';
      if v_source = 'organic' then v_source := 'reseller:' || rs.code; end if;
      if norm_phone(rs.phone) = cust.phone
         or exists (select 1 from profiles pf where pf.id = rs.user_id and norm_phone(pf.phone) = cust.phone)
         or (rs.user_id is not null and rs.user_id = auth.uid() and coalesce((payload->>'is_manual')::boolean, false) = false) then
        flags := array_append(flags, 'self_purchase');
      end if;
    end if;
  end if;

  -- giveaway referral attribution
  --
  -- An approved affiliate's work is never interrupted by a campaign: if an
  -- affiliate code was used they are credited and none of this runs. A
  -- giveaway code applies only when no affiliate code was supplied, and when
  -- it is used it beats the sticky-ownership rule below, because this buyer
  -- followed this person's link today. One order, one earner, always.
  if rs.id is null and coalesce(payload->>'referral_code','') <> '' then
    select * into pr from promo_referrers
     where lower(code) = lower(payload->>'referral_code')
       and now() between opens_at and expires_at;
    if found then
      if v_source = 'organic' then v_source := 'giveaway_ref:' || pr.code; end if;
      if exists (select 1 from profiles pf where pf.id = pr.user_id and norm_phone(pf.phone) = cust.phone)
         or (pr.user_id = auth.uid() and not v_manual) then
        flags := array_append(flags, 'self_purchase');
      end if;
    end if;
  end if;

  -- the affiliate who first brought this customer keeps them on the books
  if rs.id is not null and cust.owner_reseller_id is null then
    update customers set owner_reseller_id = rs.id, owned_since = now() where id = cust.id;
    cust.owner_reseller_id := rs.id;
  end if;

  -- a customer an affiliate brought stays theirs for the full-commission window
  if rs.id is null and pr.id is null and not v_manual and cust.owner_reseller_id is not null then
    declare keep_days int := greatest(0, setting_num('reseller_credit_days')::int);
    begin
      select r2.* into rs from resellers r2
       where r2.id = cust.owner_reseller_id and r2.status = 'approved'
         and coalesce(cust.owned_since, now()) > now() - (keep_days || ' days')::interval;
      if found then
        v_seller := 'reseller';
        if v_source = 'organic' then v_source := 'reseller:' || rs.code || ':repeat'; end if;
      end if;
    end;
  end if;

  -- a vendor who sent this shopper to ZaMarket
  if coalesce(payload->>'vendor_ref', '') <> '' then
    select v2.id into v_referrer from vendors v2 where v2.ref_code = lower(payload->>'vendor_ref') and v2.status = 'approved';
  end if;

  -- delivery zone
  if (c->>'district_id') is not null then
    select is_local_zone into local_zone from districts where id = (c->>'district_id')::int;
  end if;
  if local_zone then fee := delivery_charge(); end if;
  if setting_text('delivery_included') = 'true' then fee := 0; end if;
  -- "I will collect it myself": no trip, no fee.
  if coalesce((payload->>'collect')::boolean, false) then fee := 0; end if;

  insert into orders (customer_id, referrer_vendor_id, source, channel, seller_type, reseller_id, promo_referrer_id, referral_code, province_id, district_id, area, address, instructions,
                      is_local, delivery_fee, delivery_fee_status, collection, is_manual, notes, risk_flags, created_by)
  values (cust.id, v_referrer, v_source, v_channel, v_seller, rs.id, pr.id, nullif(payload->>'referral_code',''), (c->>'province_id')::int, (c->>'district_id')::int,
          c->>'area', c->>'address', c->>'instructions', local_zone, fee,
          case when coalesce((payload->>'collect')::boolean, false) then 'not_available'
               when local_zone then 'confirmed' else 'pending' end,
          coalesce((payload->>'collect')::boolean, false),
          v_manual, payload->>'notes', flags, auth.uid())
  returning * into o;

  for item in select * from jsonb_array_elements(payload->'items') loop
    select * into prod from products where id = (item->>'product_id')::uuid for update;
    if not found then raise exception 'Product not found'; end if;
    if prod.status not in ('published','out_of_stock') and not v_manual then raise exception 'Product % is not available', prod.name; end if;
    if prod.status = 'out_of_stock' and prod.fulfilment = 'in_stock' and prod.owner_type = 'vendor' and not v_manual then raise exception '% is out of stock', prod.name; end if;
    off := null;
    -- made-to-order: needs a date far enough ahead, on a day the seller bakes/makes, within their daily limit
    if prod.fulfilment in ('made_to_order', 'service') then
      if v_needed is null then
        raise exception '%', case when prod.fulfilment = 'service' then prod.name || ' needs a booking date. Please choose one.' else prod.name || ' is made to order. Please choose the date you need it.' end;
      end if;
      if v_needed < v_today + prod.lead_time_days then
        raise exception '% needs to be ordered % day(s) ahead. The earliest date is %.', prod.name, prod.lead_time_days, to_char(v_today + prod.lead_time_days, 'Dy DD Mon');
      end if;
      if prod.order_days is not null and array_length(prod.order_days, 1) > 0 and not (extract(dow from v_needed)::int = any(prod.order_days)) then
        raise exception '% is not available on %s. Please pick another date.', prod.name, to_char(v_needed, 'FMDay');
      end if;
    end if;
    if prod.sales_model in ('enquire', 'negotiate') and not v_manual then
      raise exception '% is sold by enquiry. Please use the Enquire button.', prod.name;
    end if;
    v_choices := coalesce(item->'choices', '{}'::jsonb);
    if prod.fulfilment = 'service' and prod.time_slots is not null and array_length(prod.time_slots, 1) > 0 then
      if coalesce(v_choices->>'Time', '') = '' or not ((v_choices->>'Time') = any(prod.time_slots)) then
        raise exception 'Please choose a time for %', prod.name;
      end if;
    end if;
    if coalesce(item->>'offer_id', '') <> '' then
      select * into off from offers where id = (item->>'offer_id')::uuid for update;
      if not found or off.product_id <> prod.id then raise exception 'That offer does not apply to %', prod.name; end if;
      if not offer_is_live(off) then raise exception 'The offer "%" has ended or sold out', off.name; end if;
      deals := greatest(1, coalesce((item->>'deals')::int, (item->>'quantity')::int, 1));
      select * into deal from offer_deal(off, prod.price, prod.normal_price);
      qty := deal.units * deals;
      v_line := deal.price * deals;
      if off.inventory_limit is not null and off.units_used + qty > off.inventory_limit then
        raise exception 'Only % left on the offer "%"', off.inventory_limit - off.units_used, off.name;
      end if;
      update offers set units_used = units_used + qty where id = off.id;
      -- a free item from another product (e.g. buy 2 shoes, get a T-shirt)
      if off.type = 'buy_x_get_y' and coalesce(off.config->>'giftProductId', '') <> '' then
        declare gift products%rowtype; gqty int := greatest(1, coalesce((off.config->>'freeQty')::int, 1)) * deals;
        begin
          select * into gift from products where id = (off.config->>'giftProductId')::uuid for update;
          if found then
            insert into order_items (order_id, product_id, offer_id, vendor_id, quantity, unit_price, unit_cost_snapshot, line_total, reserved_qty, note)
            values (o.id, gift.id, off.id, gift.vendor_id, gqty, 0, product_effective_cost(gift), 0,
                    case when gift.owner_type = 'founder' and gift.fulfilment = 'in_stock' then least(gqty, greatest(gift.stock_available, 0)) else 0 end,
                    'Free with ' || off.name);
            if gift.owner_type = 'founder' and gift.fulfilment = 'in_stock' and gift.stock_available > 0 then
              perform apply_movement(gift.id, 'reserve', least(gqty, gift.stock_available), 'Free gift on order ' || o.order_number, 'order', o.id);
            end if;
          end if;
        end;
      end if;
    elsif coalesce(item->>'package_id', '') <> '' then
      select * into pkg from product_packages where id = (item->>'package_id')::uuid and product_id = prod.id and active;
      if not found then raise exception 'That package is no longer available for %', prod.name; end if;
      qty := greatest(1, coalesce((item->>'quantity')::int, 1));
      v_line := pkg.price * qty;
    else
      qty := greatest(1, coalesce((item->>'quantity')::int, 1));
      unit := coalesce((item->>'unit_price')::numeric, prod.price);
      if unit <> prod.price and not is_staff() then unit := prod.price; end if;
      v_line := unit * qty;
    end if;
    if prod.fulfilment = 'service' and prod.time_slots is not null and array_length(prod.time_slots, 1) > 0 then
      select coalesce(sum(i.quantity), 0) into booked from order_items i join orders x on x.id = i.order_id
       where i.product_id = prod.id and x.needed_by = v_needed and i.choices->>'Time' = v_choices->>'Time'
         and x.status not in ('cancelled', 'refunded', 'returned', 'fraud_review') and x.id <> o.id;
      if booked + qty > prod.slot_capacity then
        raise exception '% at % on % is already booked. Please pick another time.', prod.name, v_choices->>'Time', to_char(v_needed, 'Dy DD Mon');
      end if;
    end if;
    if prod.fulfilment in ('made_to_order', 'service') and prod.daily_limit is not null then
      select coalesce(sum(i.quantity), 0) into booked from order_items i join orders x on x.id = i.order_id
       where i.product_id = prod.id and x.needed_by = v_needed and x.status not in ('cancelled', 'refunded', 'returned', 'fraud_review') and x.id <> o.id;
      if booked + qty > prod.daily_limit then
        raise exception '% is fully booked for %. Only % left that day.', prod.name, to_char(v_needed, 'Dy DD Mon'), greatest(prod.daily_limit - booked, 0);
      end if;
    end if;
    if coalesce(item->>'package_id', '') = '' then pkg := null; end if;
    insert into order_items (order_id, product_id, offer_id, vendor_id, quantity, unit_price, unit_cost_snapshot, line_total, reserved_qty, choices, note, package_id, package_name, vendor_take)
    values (o.id, prod.id, off.id, prod.vendor_id, qty, v_line / qty, product_effective_cost(prod), v_line,
            case when (prod.owner_type = 'founder' or prod.tracks_stock) and prod.fulfilment = 'in_stock' then least(qty, greatest(prod.stock_available, 0)) else 0 end,
            v_choices, nullif(left(coalesce(item->>'note', ''), 300), ''), pkg.id, pkg.name,
            -- what this vendor was promised per unit, frozen now
            case when prod.owner_type = 'vendor' then prod.vendor_price else null end);
    sub := sub + v_line;
    -- Counted stock is held the moment the order is placed, whoever owns the
    -- product. Without this a giveaway prize, or the last one on a shelf, can
    -- be sold twice over while the first order is still being confirmed.
    if (prod.owner_type = 'founder' or prod.tracks_stock) and prod.fulfilment = 'in_stock' then
      if prod.stock_available > 0 then
        perform apply_movement(prod.id, 'reserve', least(qty, prod.stock_available), 'Order ' || o.order_number, 'order', o.id);
      end if;
      if prod.stock_available < qty then
        flags := array_append(flags, 'not_enough_stock');
        update orders set risk_flags = flags where id = o.id;
      end if;
    end if;
  end loop;

  -- Delivery is quoted from the sellers actually in this order, not from the
  -- global figure alone. A seller further out carries a higher delivery fee in
  -- their terms, and somebody has to collect from them, so an order containing
  -- a Kitwe shop costs what the Kitwe trip costs. The highest applies, because
  -- one trip has to reach the furthest of them.
  --
  -- This has to run after the items exist: when the fee was first worked out
  -- above, the order had no lines yet and there was no seller to ask.
  if local_zone
     and not coalesce((payload->>'collect')::boolean, false)
     and setting_text('delivery_included') <> 'true' then
    select coalesce(max(delivery_charge(d.vendor_id)), delivery_charge())
      into fee
      from (select distinct vendor_id from order_items
             where order_id = o.id and vendor_id is not null) d;
    fee := coalesce(fee, delivery_charge());
  end if;

  -- free delivery: any live free-delivery offer on a product in this order whose minimum spend is met
  -- (local zone only; elsewhere the fee is still confirmed by phone)
  if local_zone and exists (
    select 1 from offers ofr join order_items oi on oi.product_id = ofr.product_id
    where oi.order_id = o.id and ofr.type = 'free_delivery' and offer_is_live(ofr)
      and sub >= coalesce((ofr.config->>'minSpend')::numeric, 0)
  ) then fee := 0; end if;

  if not exists (select 1 from order_items i join products p on p.id = i.product_id where i.order_id = o.id and p.fulfilment <> 'service') then
    fee := 0;
    update orders set delivery_fee_status = 'confirmed' where id = o.id;
  end if;
  if v_store.id is not null and exists (select 1 from order_items where order_id = o.id and vendor_id = v_store.id) then
    update orders set store_vendor_id = v_store.id, seller_type = case when seller_type = 'founder' then 'vendor' else seller_type end where id = o.id;
  end if;
  if v_campaign.id is not null then update orders set campaign_id = v_campaign.id where id = o.id; end if;
  -- A coupon, if one was given and it stands up. Checked here rather than
  -- trusted from the browser: the discount is money, so the number that counts
  -- is the one the database works out, not the one the page sent.
  v_disc := 0;
  if coalesce(payload->>'coupon','') <> '' then
    -- Which seller this basket belongs to, if it is all from one. A seller's
    -- own coupon applies to their goods however the shopper arrived; it is
    -- only refused when the basket also holds somebody else's items, because
    -- then the discount could not be charged to them alone.
    select case when count(*) = 1 then (array_agg(vendor_id))[1] else null end
      into v_basket_vendor
      from (select distinct vendor_id from order_items
             where order_id = o.id and vendor_id is not null) one_seller;
    v_coupon := coupon_check(payload->>'coupon', sub, coalesce(v_basket_vendor, v_store.id));
    if coalesce((v_coupon->>'ok')::boolean, false) then
      v_disc := coalesce((v_coupon->>'discount')::numeric, 0);
      update orders set coupon_id = (v_coupon->>'id')::uuid, discount = v_disc where id = o.id;
      update coupons set used_count = used_count + 1 where id = (v_coupon->>'id')::uuid;
      insert into coupon_uses (coupon_id, order_id, customer_id, discount)
      values ((v_coupon->>'id')::uuid, o.id, cust.id, v_disc);
    end if;
  end if;

  update orders set subtotal = sub, delivery_fee = fee, total = greatest(sub - v_disc, 0) + fee,
    needed_by = case when exists (select 1 from order_items i join products p on p.id = i.product_id where i.order_id = o.id and p.fulfilment in ('made_to_order', 'service')) then v_needed else null end
  where id = o.id;
  if exists (select 1 from order_items i join products p on p.id = i.product_id where i.order_id = o.id and p.fulfilment <> 'service') then
    insert into deliveries (order_id, status) values (o.id, (case when local_zone then 'fee_confirmed' else 'fee_pending' end)::delivery_status);
  end if;
  -- referral: a friend invited by an existing customer (not themselves), on their first order
  if coalesce(payload->>'invite_code', '') <> '' then
    declare r referrals%rowtype;
    begin
      select * into r from referrals where code = lower(payload->>'invite_code') and order_id is null limit 1;
      if found and r.referrer_phone <> cust.phone
         and not exists (select 1 from orders x where x.customer_id = cust.id and x.id <> o.id and x.status not in ('cancelled','fraud_review')) then
        update orders set invite_code = r.code where id = o.id;
        insert into referrals (referrer_name, referrer_phone, referrer_customer_id, referred_phone, order_id, reward, status)
        values (r.referrer_name, r.referrer_phone, r.referrer_customer_id, cust.phone, o.id, setting_num('referral_reward'), 'purchased');
      end if;
    end;
  end if;
  -- any open lead for this phone is won
  update leads set stage = 'won', order_id = o.id, next_follow_up = null, updated_at = now()
   where cust.phone is not null and phone = cust.phone and stage in ('new','contacted','engaged');
  insert into lead_activities (lead_id, kind, outcome, note)
  select id, 'system', 'ordered', 'Placed order #' || o.order_number from leads where order_id = o.id;
  perform log_audit(case when v_manual then 'order.manual' else 'order.placed' end, 'orders', o.id, null,
    jsonb_build_object('total', sub + fee, 'source', v_source, 'channel', v_channel, 'seller', v_seller));

  perform set_config('zm.order_fn', 'off', true);
  return jsonb_build_object('order_id', o.id, 'order_number', o.order_number, 'total', sub + fee, 'is_local', local_zone);
end $$;

create or replace function set_order_status(p_order uuid, p_status order_status, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype;
  it record;
  fee_pct numeric;
  comm numeric;
  gross numeric;
  vend_net numeric;
  allowance numeric;
  line_disc numeric;
  coupon_funder text;
  vend vendors%rowtype;
  prod products%rowtype;
  src text;
begin
  select * into o from orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;

  -- vendors can only request cancellation; staff perform transitions
  if not is_staff() then
    if my_vendor_id() is not null and p_status = 'cancelled' then
      update orders set notes = coalesce(notes,'') || E'\n[Vendor requested cancellation] ' || coalesce(p_reason,'') where id = p_order;
      perform log_audit('order.cancel_requested', 'orders', p_order, null, jsonb_build_object('by_vendor', my_vendor_id()), p_reason);
      return;
    end if;
    raise exception 'Not allowed';
  end if;

  if not order_transition_allowed(o.status, p_status) then
    raise exception 'Cannot move an order from % to %', o.status, p_status;
  end if;

  perform set_config('zm.order_fn', 'on', true);
  update orders set status = p_status,
    confirmed_at = case when p_status = 'confirmed' then now() else confirmed_at end,
    completed_at = case when p_status = 'completed' then now() else completed_at end,
    payment_status = (case when p_status = 'paid' then 'paid' when p_status = 'refunded' then 'refunded' else payment_status::text end)::payment_status
  where id = p_order;
  perform set_config('zm.order_fn', 'off', true);

  if p_status = 'delivered' then
    update deliveries set status = 'delivered', delivered_at = now() where order_id = p_order;
  elsif p_status = 'failed_delivery' then
    update deliveries set status = 'failed', failure_reason = p_reason where order_id = p_order;
  elsif p_status = 'out_for_delivery' then
    update deliveries set status = 'out_for_delivery' where order_id = p_order;
  end if;

  -- completion: stock becomes sold, commissions + settlements are created
  if p_status = 'completed' then
    update referrals set status = 'eligible' where order_id = p_order and status = 'purchased';
    src := setting_text('commission_source');
    for it in select oi.* from order_items oi where oi.order_id = p_order loop
      select * into prod from products where id = it.product_id;
      if prod.owner_type = 'founder' and (prod.fulfilment = 'in_stock' or it.reserved_qty > 0) then
        if it.reserved_qty > 0 then
          perform apply_movement(it.product_id, 'sale', it.reserved_qty, 'Order ' || o.order_number, 'order', p_order);
        end if;
        if it.quantity > it.reserved_qty then  -- sold beyond what was reserved: take it from available stock
          insert into inventory_movements (product_id, type, quantity, reason, reference_type, reference_id, user_id)
          values (it.product_id, 'sale', it.quantity - it.reserved_qty, 'Order ' || o.order_number || ' (not reserved)', 'order', p_order, auth.uid());
          update products set stock_available = stock_available - (it.quantity - it.reserved_qty),
                              stock_sold = stock_sold + (it.quantity - it.reserved_qty) where id = it.product_id;
        end if;
        update order_items set reserved_qty = 0 where id = it.id;
      end if;
      gross := it.line_total;
      comm := 0;
      if o.reseller_id is not null then
        comm := commission_for(prod, it.unit_price, it.quantity);
      end if;
      if it.vendor_id is not null then
        select * into vend from vendors where id = it.vendor_id;
        fee_pct := case when o.store_vendor_id = it.vendor_id then least(coalesce(vend.fee_pct_override, setting_num('marketplace_fee_pct')), setting_num('own_audience_fee_pct'))
                        else coalesce(vend.fee_pct_override, setting_num('marketplace_fee_pct')) end;

        -- The vendor is settled at what they agreed, not at a percentage of a
        -- price that may since have moved. Everything above that belongs to the
        -- marketplace, which hands part of it to whoever brought the customer —
        -- and keeps the lot when its own marketing did.
        if setting_text('pricing_mode') = 'vendor_take_home' and coalesce(it.vendor_take, 0) > 0 then
          vend_net := round(it.vendor_take * it.quantity, 2);

          -- A discount is somebody's money, and the coupon said whose. A
          -- marketplace promotion leaves the vendor whole and comes out of
          -- ZaMarket's share; a seller's own sale comes out of theirs. The
          -- discount is apportioned across the order's lines by value, so a
          -- basket from two sellers splits it fairly rather than landing all
          -- of it on whichever line settled first.
          if coalesce(o.discount, 0) > 0 and o.subtotal > 0 then
            line_disc := round(o.discount * (gross / o.subtotal), 2);
            select funded_by into coupon_funder from coupons where id = o.coupon_id;
            if coalesce(coupon_funder, 'marketplace') = 'vendor' then
              vend_net := greatest(vend_net - line_disc, 0);
            end if;
            -- either way the sale is now worth less, so the share ZaMarket
            -- keeps shrinks by the discount it funded
            gross := greatest(gross - line_disc, 0);
          end if;
          -- The commission is capped at the room that was built into the price
          -- for it. Without this cap a product with a generous commission rate
          -- would pay the affiliate out of ZaMarket's own share, which is the
          -- exact thing this whole arrangement exists to prevent.
          allowance := round(gross * coalesce(
            (select commission_allowance_override from vendors where id = it.vendor_id),
            setting_num('commission_allowance_pct')) / 100, 2);
          if comm > allowance then comm := allowance; end if;
          -- and never hand out more than the order actually earned
          if comm > greatest(gross - vend_net, 0) then comm := round(greatest(gross - vend_net, 0), 2); end if;
          insert into settlements (vendor_id, order_id, order_number, gross, marketplace_fee, reseller_commission, net_payable, status)
          values (it.vendor_id, p_order, o.order_number, gross,
                  round(greatest(gross - vend_net - comm, 0), 2), comm, vend_net, 'pending');
        else
          insert into settlements (vendor_id, order_id, order_number, gross, marketplace_fee, reseller_commission, net_payable, status)
          values (it.vendor_id, p_order, o.order_number, gross, round(gross * fee_pct / 100, 2),
                  case when src = 'on_top' then comm else 0 end,
                  round(gross - gross * fee_pct / 100 - case when src = 'on_top' then comm else 0 end, 2), 'pending');
        end if;
      end if;
    end loop;

    -- their customer came back after the full-commission window: a flat thank-you instead
    if o.reseller_id is null then
      declare owner_id uuid; bonus numeric := setting_num('affiliate_repeat_bonus');
      begin
        select c2.owner_reseller_id into owner_id from customers c2 where c2.id = o.customer_id;
        if owner_id is not null and bonus > 0 and not exists (select 1 from bonus_credits b where b.order_id = p_order and b.kind = 'repeat_customer') then
          insert into bonus_credits (payee_type, reseller_id, order_id, kind, amount, status, note)
          values ('reseller', owner_id, p_order, 'repeat_customer', bonus, 'eligible', 'Their customer ordered again');
        end if;
      end;
    end if;

    -- a vendor sent this shopper to ZaMarket: they earn on what the shopper bought from others
    if o.referrer_vendor_id is not null then
      declare pct numeric := setting_num('vendor_referral_pct'); base numeric;
      begin
        select coalesce(sum(i.line_total), 0) into base from order_items i
         where i.order_id = p_order and coalesce(i.vendor_id, '00000000-0000-0000-0000-000000000000') <> o.referrer_vendor_id;
        if pct > 0 and base > 0 and not exists (select 1 from bonus_credits b where b.order_id = p_order and b.kind = 'vendor_referral') then
          insert into bonus_credits (payee_type, vendor_id, order_id, kind, amount, status, note)
          values ('vendor', o.referrer_vendor_id, p_order, 'vendor_referral', round(base * pct / 100, 2), 'eligible', 'Someone they sent to ZaMarket bought');
        end if;
      end;
    end if;

    -- the first time anyone sells this product through an affiliate
    if o.reseller_id is not null and setting_num('first_sale_bonus') > 0 then
      declare fresh uuid;
      begin
        select oi.product_id into fresh from order_items oi
         where oi.order_id = p_order
           and not exists (
             select 1 from order_items x join orders y on y.id = x.order_id
              where x.product_id = oi.product_id and y.reseller_id is not null
                and y.status = 'completed' and y.id <> p_order)
         limit 1;
        if fresh is not null and not exists (select 1 from bonus_credits b where b.order_id = p_order and b.kind = 'first_sale') then
          insert into bonus_credits (payee_type, reseller_id, order_id, kind, amount, status, note)
          values ('reseller', o.reseller_id, p_order, 'first_sale', setting_num('first_sale_bonus'), 'eligible',
                  'First affiliate sale of ' || (select name from products where id = fresh));
        end if;
      end;
    end if;

    -- A giveaway referrer is paid on the same event as an affiliate, under
    -- the same grace period, and never on an order an affiliate is paid for.
    if o.promo_referrer_id is not null and o.reseller_id is null then
      perform award_promo_referral(p_order);
    end if;

    if o.reseller_id is not null then
      select coalesce(sum(commission_for(p, oi.unit_price, oi.quantity)), 0) into comm
      from order_items oi join products p on p.id = oi.product_id where oi.order_id = p_order;
      insert into commissions (order_id, reseller_id, base_amount, rate_type, rate_value, amount, status, eligible_at)
      values (p_order, o.reseller_id, o.subtotal, 'mixed', 0, comm,
              (case when 'self_purchase' = any(o.risk_flags) then 'rejected' else 'pending' end)::commission_status,
              now() + (setting_num('commission_grace_hours') || ' hours')::interval);
    end if;
  end if;

  -- cancellation / refund / return: release stock, void commissions and settlements
  if p_status in ('cancelled','refunded','returned') then
    for it in select * from order_items where order_id = p_order loop
      if o.status in ('pending','confirmed','payment_pending','paid','processing','ready_for_dispatch','out_for_delivery','failed_delivery','customer_unreachable','fraud_review') then
        if it.reserved_qty > 0 then
          perform apply_movement(it.product_id, 'release', it.reserved_qty, 'Order ' || o.order_number || ' ' || p_status, 'order', p_order);
          update order_items set reserved_qty = 0 where id = it.id;
        end if;
      elsif p_status = 'returned' then
        perform apply_movement(it.product_id, 'return', it.quantity, 'Order ' || o.order_number || ' returned', 'order', p_order);
      end if;
    end loop;
    update referrals set status = 'void' where order_id = p_order and status <> 'paid';
    update bonus_credits set status = 'void' where order_id = p_order and status <> 'paid';
    update offers ofr set units_used = greatest(0, ofr.units_used - x.q)
    from (select offer_id, sum(quantity) q from order_items where order_id = p_order and offer_id is not null group by offer_id) x
    where ofr.id = x.offer_id;
    update commissions set status = 'reversed', notes = coalesce(notes,'') || ' Order ' || p_status where order_id = p_order and status <> 'paid';
    update settlements set status = 'cancelled' where order_id = p_order and status <> 'paid';
  end if;

  perform log_audit('order.status', 'orders', p_order, jsonb_build_object('status', o.status), jsonb_build_object('status', p_status), p_reason);
end $$;


-- ============================================================
-- SECTION 12 of 58 — 20261105_multi_prize_REVIEW.sql
-- ============================================================

-- More than one prize in a giveaway.
--
-- A campaign can now have a list of prizes: first prize, second prize, third,
-- and so on, each going to as many winners as you choose. Two people can win
-- the same cake while a third wins cupcakes and a fourth wins the fryer.
--
-- A campaign with no prize rows behaves exactly as it did before — one prize,
-- taken from the campaign's own product_id and winners count — so nothing
-- that already exists has to change.
--
-- It also fixes a real fault in the referral work. The draw recorded each
-- winner as {entry_id, name} with no user_id, while open_giveaway_referrals
-- excluded winners by user_id. Nothing ever matched, so the winner of the
-- giveaway would also have been handed a referral link and a reward budget.

create table if not exists public.giveaway_prizes (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.giveaway_campaigns(id) on delete cascade,
  rank int not null check (rank between 1 and 50),
  product_id uuid references public.products(id),
  prize_text text,
  prize_value numeric check (prize_value is null or prize_value >= 0),
  winners int not null default 1 check (winners between 1 and 500),
  created_at timestamptz not null default now(),
  unique (campaign_id, rank),
  -- A prize is either something in the catalogue or something described.
  constraint giveaway_prizes_has_something check (product_id is not null or nullif(btrim(prize_text), '') is not null)
);
create index if not exists giveaway_prizes_campaign_idx on public.giveaway_prizes(campaign_id, rank);

-- How many people this campaign will draw, whichever way it is set up.
create or replace function public.giveaway_winner_count(p_campaign uuid)
returns int language sql stable security definer set search_path = public as $$
  select coalesce(
    nullif((select sum(winners) from giveaway_prizes where campaign_id = p_campaign), 0),
    (select greatest(winners, 1) from giveaway_campaigns where id = p_campaign),
    1)::int;
$$;

-- One row per winner to be drawn, in prize order. The draw walks this list.
create or replace function public.giveaway_prize_slots(p_campaign uuid)
returns table (rn bigint, rank int, product_id uuid, prize_text text, prize_value numeric)
language sql stable security definer set search_path = public as $$
  with listed as (
    select p.rank, p.product_id, p.prize_text, p.prize_value, g.i
      from giveaway_prizes p
      cross join lateral generate_series(1, p.winners) g(i)
     where p.campaign_id = p_campaign
  ),
  fallback as (
    -- No prize list: the campaign's own single prize, repeated.
    select 1 as rank, c.product_id, c.prize_text, c.prize_value, g.i
      from giveaway_campaigns c
      cross join lateral generate_series(1, greatest(c.winners, 1)) g(i)
     where c.id = p_campaign
       and not exists (select 1 from giveaway_prizes where campaign_id = p_campaign)
  ),
  all_slots as (select * from listed union all select * from fallback)
  select row_number() over (order by rank, i) as rn, rank, product_id, prize_text, prize_value
    from all_slots;
$$;

-- Staff edit the prize list through these, so the table keeps its shape.
create or replace function public.set_giveaway_prize(
  p_slug text, p_rank int, p_product uuid default null,
  p_text text default null, p_winners int default 1)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; pr products%rowtype;
begin
  if not (is_staff() or can_market()) then
    raise exception 'Marketing permission required' using errcode = '42501';
  end if;
  select * into c from giveaway_campaigns where slug = p_slug for update;
  if not found then raise exception 'No such giveaway'; end if;
  if exists (select 1 from giveaway_draws where campaign_id = c.id) then
    raise exception 'This giveaway has already been drawn — the prizes cannot change now';
  end if;
  if p_product is null and nullif(btrim(coalesce(p_text, '')), '') is null then
    raise exception 'Choose a product or describe the prize';
  end if;
  if coalesce(p_winners, 1) < 1 then raise exception 'A prize needs at least one winner'; end if;

  if p_product is not null then
    select * into pr from products where id = p_product;
    if not found then raise exception 'No such product'; end if;
  end if;

  insert into giveaway_prizes (campaign_id, rank, product_id, prize_text, prize_value, winners)
  values (c.id, p_rank, p_product, nullif(btrim(coalesce(p_text, '')), ''),
          coalesce(pr.price, null), coalesce(p_winners, 1))
  on conflict (campaign_id, rank) do update
    set product_id = excluded.product_id, prize_text = excluded.prize_text,
        prize_value = excluded.prize_value, winners = excluded.winners;

  -- Keep the campaign's own count in step, so anything still reading it is right.
  update giveaway_campaigns set winners = giveaway_winner_count(c.id) where id = c.id;
  return jsonb_build_object('prizes', (select count(*) from giveaway_prizes where campaign_id = c.id),
                            'winners', giveaway_winner_count(c.id));
end $$;

create or replace function public.remove_giveaway_prize(p_slug text, p_rank int)
returns void language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype;
begin
  if not (is_staff() or can_market()) then
    raise exception 'Marketing permission required' using errcode = '42501';
  end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then raise exception 'No such giveaway'; end if;
  if exists (select 1 from giveaway_draws where campaign_id = c.id) then
    raise exception 'This giveaway has already been drawn — the prizes cannot change now';
  end if;
  delete from giveaway_prizes where campaign_id = c.id and rank = p_rank;
  update giveaway_campaigns set winners = giveaway_winner_count(c.id) where id = c.id;
end $$;

-- --------------------------------------------------------------- the draw

create or replace function public.draw_giveaway(p_slug text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; existing giveaway_draws%rowtype;
        picked jsonb; total int; want int;
begin
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;
  select * into c from giveaway_campaigns where slug = p_slug for update;
  if not found then raise exception 'No such giveaway'; end if;

  select * into existing from giveaway_draws where campaign_id = c.id;
  if found then
    return jsonb_build_object('winners', existing.winners, 'entry_count', existing.entry_count,
                              'drawn_at', existing.drawn_at, 'repeat', true);
  end if;

  if now() <= c.closes_at then raise exception 'Wait until entries have closed'; end if;

  select count(*) into total from giveaway_entries where campaign_id = c.id and eligible;
  if total = 0 then raise exception 'Nobody entered'; end if;

  want := giveaway_winner_count(c.id);

  -- gen_random_uuid() is cryptographically random, so ordering by it gives a
  -- fair shuffle nobody — including whoever presses the button — can predict
  -- or steer. Winners are then handed the prizes in rank order: the first
  -- name drawn takes first prize, and so on down the list.
  --
  -- user_id is recorded as well as entry_id. Without it nothing downstream
  -- can tell a winner from a non-winner, which is how the winner of the
  -- giveaway ended up being offered non-winner referral rewards as well.
  with chosen as (
    select s.id, s.display_name, s.user_id, row_number() over () as rn
      from (select id, display_name, user_id
              from giveaway_entries
             where campaign_id = c.id and eligible
             order by gen_random_uuid()
             limit want) s
  )
  select jsonb_agg(jsonb_build_object(
           'entry_id', ch.id,
           'user_id', ch.user_id,
           'name', ch.display_name,
           'prize_rank', sl.rank,
           'prize', coalesce(pr.name, sl.prize_text),
           'prize_value', coalesce(sl.prize_value, pr.price)
         ) order by sl.rank, ch.rn)
    into picked
    from chosen ch
    join giveaway_prize_slots(c.id) sl on sl.rn = ch.rn
    left join products pr on pr.id = sl.product_id;

  insert into giveaway_draws (campaign_id, entry_count, winners, drawn_by)
  values (c.id, total, coalesce(picked, '[]'::jsonb), auth.uid());

  update giveaway_campaigns set status = 'drawn' where id = c.id;

  insert into giveaway_claims (campaign_id, entry_id)
  select c.id, (w->>'entry_id')::uuid from jsonb_array_elements(coalesce(picked, '[]'::jsonb)) w
  on conflict do nothing;

  return jsonb_build_object('winners', picked, 'entry_count', total, 'repeat', false);
end $$;

-- ------------------------------------------------- holding every prize back

create or replace function public.reserve_giveaway_prize(p_slug text, p_hold boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; p products%rowtype;
        row_ record; want int; got int; held int := 0; shortfall int := 0;
        notes jsonb := '[]'::jsonb; moved int;
begin
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;
  select * into c from giveaway_campaigns where slug = p_slug;
  if not found then raise exception 'No such giveaway'; end if;

  if not p_hold then
    -- Giving it all back: only what this campaign actually took, per product.
    for row_ in
      select m.product_id,
             sum(case when m.type = 'reserve' then m.quantity else -m.quantity end) as net
        from inventory_movements m
       where m.reference_type = 'giveaway' and m.reference_id = c.id
         and m.type in ('reserve', 'release')
       group by m.product_id
    loop
      if row_.net > 0 then
        perform apply_movement(row_.product_id, 'release', row_.net,
          'Giveaway ' || c.slug || ' ended', 'giveaway', c.id);
        held := held + row_.net;
      end if;
    end loop;
    return jsonb_build_object('released', held);
  end if;

  -- One pass per prize, because a campaign can now hand out several different
  -- things and each needs its own count held back.
  for row_ in
    select sl.product_id, count(*)::int as needed
      from giveaway_prize_slots(c.id) sl
     where sl.product_id is not null
     group by sl.product_id
  loop
    select * into p from products where id = row_.product_id for update;
    if not found then
      notes := notes || jsonb_build_array(jsonb_build_object('why', 'product gone'));
      continue;
    end if;
    -- Made to order and services are made on request: there is nothing on a
    -- shelf to hold, and holding would wrongly block real orders.
    if p.fulfilment <> 'in_stock' then
      notes := notes || jsonb_build_array(jsonb_build_object('product', p.name, 'why', 'made to order'));
      continue;
    end if;
    if not (p.owner_type = 'founder' or p.tracks_stock) then
      notes := notes || jsonb_build_array(jsonb_build_object('product', p.name, 'why', 'this seller does not count stock'));
      continue;
    end if;

    want := row_.needed;
    got := least(want, greatest(p.stock_available, 0));
    if got > 0 then
      perform apply_movement(p.id, 'reserve', got,
        'Held for giveaway ' || c.slug, 'giveaway', c.id);
      held := held + got;
    end if;
    if want > got then
      shortfall := shortfall + (want - got);
      notes := notes || jsonb_build_array(jsonb_build_object(
        'product', p.name, 'wanted', want, 'held', got, 'why', 'not enough in stock'));
    end if;
  end loop;

  return jsonb_build_object('held', held, 'short', shortfall, 'notes', notes);
end $$;

-- ------------------------------------------------ what the public page sees

create or replace function public.giveaway_public(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; d giveaway_draws%rowtype;
begin
  select * into c from giveaway_campaigns where slug = p_slug
     and status in ('live','closed','drawn','fulfilled');
  if not found then return null; end if;
  select * into d from giveaway_draws where campaign_id = c.id;

  return jsonb_build_object(
    'slug', c.slug, 'title', c.title, 'description', c.description,
    'prize_text', c.prize_text, 'prize_value', c.prize_value,
    'winners', giveaway_winner_count(c.id), 'status', c.status, 'terms', c.terms,
    'area', c.area, 'min_age', c.min_age,
    'opens_at', c.opens_at, 'closes_at', c.closes_at,
    -- The headline prize: the first one on the list, or the campaign's own.
    -- Enough to decide whether the thing can actually be sold today, because
    -- a prize is sometimes the only one there is and offering to sell a
    -- second is how you take money for something nobody can deliver.
    'product', (select jsonb_build_object('name', p.name, 'slug', p.slug,
                  'images', p.images, 'price', p.price, 'vendor_slug', v.slug,
                  'vendor_name', v.business_name, 'status', p.status,
                  'fulfilment', p.fulfilment, 'lead_time_days', p.lead_time_days,
                  'stock_available', p.stock_available, 'owner_type', p.owner_type)
                from products p left join vendors v on v.id = p.vendor_id
                where p.id = coalesce(
                  (select gp.product_id from giveaway_prizes gp
                    where gp.campaign_id = c.id and gp.product_id is not null
                    order by gp.rank limit 1),
                  c.product_id)),
    -- The whole list, so the page can show first, second and third prize.
    'prizes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'rank', gp.rank, 'winners', gp.winners,
               'name', coalesce(p.name, gp.prize_text),
               'slug', p.slug, 'images', p.images,
               'value', coalesce(gp.prize_value, p.price),
               'vendor_name', v.business_name)
             order by gp.rank)
        from giveaway_prizes gp
        left join products p on p.id = gp.product_id
        left join vendors v on v.id = p.vendor_id
       where gp.campaign_id = c.id), '[]'::jsonb),
    'entries', (select count(*) from giveaway_entries where campaign_id = c.id and eligible),
    'mine', (select exists (select 1 from giveaway_entries
               where campaign_id = c.id and user_id = auth.uid())),
    'names', coalesce((select jsonb_agg(x.display_name)
                from (select display_name from giveaway_entries
                       where campaign_id = c.id and eligible
                       order by created_at limit 300) x), '[]'::jsonb),
    'result', case when d.campaign_id is null then null
                   else jsonb_build_object('winners', d.winners, 'drawn_at', d.drawn_at,
                                           'entry_count', d.entry_count) end
  );
end $$;

-- ------------------------------- winners must not also be offered referrals

-- Matching on entry_id as well as user_id, so an older draw recorded without
-- user_id still excludes its winner correctly.
create or replace function public.open_giveaway_referrals(p_slug text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; d giveaway_draws%rowtype; made int := 0; ends timestamptz;
begin
  if not (is_staff() or can_market()) then
    raise exception 'Marketing permission required' using errcode = '42501';
  end if;
  select * into c from giveaway_campaigns where slug = p_slug for update;
  if not found then raise exception 'No such giveaway'; end if;
  select * into d from giveaway_draws where campaign_id = c.id;
  if not found then raise exception 'Draw the winners first'; end if;
  if c.referral_reward <= 0 then raise exception 'Set the referral reward first'; end if;
  if not exists (select 1 from giveaway_reward_products where campaign_id = c.id) then
    raise exception 'Choose at least one product people may promote';
  end if;

  if c.referral_opens_at is null then
    ends := now() + (c.referral_days || ' days')::interval;
    update giveaway_campaigns set referral_opens_at = now(), referral_closes_at = ends where id = c.id;
  else
    ends := c.referral_closes_at;
  end if;

  insert into promo_referrers (campaign_id, user_id, code, opens_at, expires_at)
  select c.id, e.user_id,
         'G' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 7)),
         coalesce(c.referral_opens_at, now()), ends
    from giveaway_entries e
   where e.campaign_id = c.id
     and e.eligible
     and e.user_id is not null
     and not exists (
       select 1 from jsonb_array_elements(coalesce(d.winners, '[]'::jsonb)) w
        where (w->>'user_id') is not null and (w->>'user_id')::uuid = e.user_id)
     and not exists (
       select 1 from jsonb_array_elements(coalesce(d.winners, '[]'::jsonb)) w
        where (w->>'entry_id') is not null and (w->>'entry_id')::uuid = e.id)
  on conflict (campaign_id, user_id) do nothing;
  get diagnostics made = row_count;

  perform log_audit('giveaway.referrals_opened', 'giveaway_campaigns', c.id, null,
                    jsonb_build_object('invited', made, 'closes_at', ends), null);
  return jsonb_build_object('invited', made, 'closes_at', ends);
end $$;

-- ------------------------------------------------------------ permissions

alter table public.giveaway_prizes enable row level security;
drop policy if exists giveaway_prizes_read on public.giveaway_prizes;
create policy giveaway_prizes_read on public.giveaway_prizes for select to anon, authenticated using (true);
revoke all on public.giveaway_prizes from anon, authenticated;
grant select on public.giveaway_prizes to anon, authenticated;

revoke all on function public.set_giveaway_prize(text, int, uuid, text, int) from public, anon;
revoke all on function public.remove_giveaway_prize(text, int) from public, anon;
grant execute on function public.set_giveaway_prize(text, int, uuid, text, int) to authenticated;
grant execute on function public.remove_giveaway_prize(text, int) to authenticated;
grant execute on function public.giveaway_winner_count(uuid) to authenticated;
grant execute on function public.giveaway_prize_slots(uuid) to authenticated;


-- ============================================================
-- SECTION 13 of 58 — 20261105_all_entries_on_wheel_REVIEW.sql
-- ============================================================

-- Everybody goes on the wheel.
--
-- giveaway_public used to send the first 300 display names. With a thousand
-- entries that meant seven hundred people looking for themselves on a
-- recorded draw and not finding themselves. It does not matter that the
-- caption said so: what people see is a wheel they are not on, and the next
-- campaign they do not bother entering.
--
-- So the whole entry list goes out. The names are already only a first name
-- and an initial, so this adds no personal information — a 2,000-entry draw
-- is roughly 30KB of text, which is less than one product photograph.
--
-- The ceiling exists only so a runaway campaign cannot send a payload big
-- enough to hang a phone. It is set far above any realistic draw, and the
-- page still says plainly when it has been reached.
create or replace function public.giveaway_public(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c giveaway_campaigns%rowtype; d giveaway_draws%rowtype;
begin
  select * into c from giveaway_campaigns where slug = p_slug
     and status in ('live','closed','drawn','fulfilled');
  if not found then return null; end if;
  select * into d from giveaway_draws where campaign_id = c.id;

  return jsonb_build_object(
    'slug', c.slug, 'title', c.title, 'description', c.description,
    'prize_text', c.prize_text, 'prize_value', c.prize_value,
    'winners', giveaway_winner_count(c.id), 'status', c.status, 'terms', c.terms,
    'area', c.area, 'min_age', c.min_age,
    'opens_at', c.opens_at, 'closes_at', c.closes_at,
    'product', (select jsonb_build_object('name', p.name, 'slug', p.slug,
                  'images', p.images, 'price', p.price, 'vendor_slug', v.slug,
                  'vendor_name', v.business_name, 'status', p.status,
                  'fulfilment', p.fulfilment, 'lead_time_days', p.lead_time_days,
                  'stock_available', p.stock_available, 'owner_type', p.owner_type)
                from products p left join vendors v on v.id = p.vendor_id
                where p.id = coalesce(
                  (select gp.product_id from giveaway_prizes gp
                    where gp.campaign_id = c.id and gp.product_id is not null
                    order by gp.rank limit 1),
                  c.product_id)),
    'prizes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'rank', gp.rank, 'winners', gp.winners,
               'name', coalesce(p.name, gp.prize_text),
               'slug', p.slug, 'images', p.images,
               'value', coalesce(gp.prize_value, p.price),
               'vendor_name', v.business_name)
             order by gp.rank)
        from giveaway_prizes gp
        left join products p on p.id = gp.product_id
        left join vendors v on v.id = p.vendor_id
       where gp.campaign_id = c.id), '[]'::jsonb),
    'entries', (select count(*) from giveaway_entries where campaign_id = c.id and eligible),
    'mine', (select exists (select 1 from giveaway_entries
               where campaign_id = c.id and user_id = auth.uid())),
    -- Every eligible entry, in the order people entered.
    'names', coalesce((select jsonb_agg(x.display_name)
                from (select display_name from giveaway_entries
                       where campaign_id = c.id and eligible
                       order by created_at limit 20000) x), '[]'::jsonb),
    'result', case when d.campaign_id is null then null
                   else jsonb_build_object('winners', d.winners, 'drawn_at', d.drawn_at,
                                           'entry_count', d.entry_count) end
  );
end $$;

grant execute on function public.giveaway_public(text) to anon, authenticated;


-- ============================================================
-- SECTION 14 of 58 — 20261106_public_offers_anon_fix.sql
-- ============================================================

-- Logged-out visitors could not load the marketplace: public_offers ran
-- with security_invoker = on, and its whole-row reference (o.*) into
-- offer_is_live()/offer_deal() demanded SELECT on columns anon is denied
-- (economics, floor_override, created_by). Run it as its owner instead;
-- the view still filters to live offers on published products and still
-- strips giftCost and bumpCost from config.

alter view public.public_offers set (security_invoker = off);


-- ============================================================
-- SECTION 15 of 58 — 20261106_coupons_complete_REVIEW.sql
-- ============================================================

-- ZaMarket coupons — finish the system. REVIEW BEFORE DEPLOYMENT.
--
-- The coupon tables, the funding split and the settlement apportionment were
-- already built and are correct: set_order_status spreads the discount across
-- the order's lines by value, and takes it from the vendor's net when the
-- vendor funded it, or from ZaMarket's share when ZaMarket did.
--
-- What was missing:
--   1. per_customer_limit was stored but never checked, so one person could
--      reuse a coupon until the overall usage_limit ran out. That is money.
--   2. No way to give a coupon to specific people. Every coupon was a public
--      code that anyone who saw it could use.
--   3. A founder could create a coupon funded by a vendor without the vendor
--      ever agreeing to it. The vendor must know and accept before it is live.
--
-- Nothing here changes product pricing, delivery fees, commission rates or
-- vendor payout percentages.

-- ---------------------------------------------------------------
-- 1. Who a coupon is for, and whether its funder has agreed
-- ---------------------------------------------------------------

alter table public.coupons
  add column if not exists audience text not null default 'public',
  add column if not exists vendor_ack_at timestamptz,
  add column if not exists vendor_ack_by uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'coupons_audience_check') then
    alter table public.coupons add constraint coupons_audience_check
      check (audience in ('public', 'targeted'));
  end if;
end $$;

-- 'awaiting_vendor' is a coupon the founder wrote that the seller has not
-- agreed to fund yet. It is not redeemable until they do.
do $$ begin
  alter table public.coupons drop constraint if exists coupons_status_check;
  alter table public.coupons add constraint coupons_status_check
    check (status in ('active', 'paused', 'expired', 'awaiting_vendor', 'declined'));
end $$;

-- The people a targeted coupon was given to. Phone is the identity, because
-- a customer may order before they ever create an account.
create table if not exists public.coupon_recipients (
  id          uuid primary key default gen_random_uuid(),
  coupon_id   uuid not null references public.coupons(id) on delete cascade,
  phone       text not null,
  name        text,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

create unique index if not exists coupon_recipient_once
  on public.coupon_recipients (coupon_id, public.norm_phone(phone));
create index if not exists coupon_recipient_phone_idx
  on public.coupon_recipients (public.norm_phone(phone));

alter table public.coupon_recipients enable row level security;

do $$ begin
  if not exists (select 1 from pg_policy where polname = 'staff_coupon_recipients') then
    create policy staff_coupon_recipients on public.coupon_recipients
      for all using (public.is_staff());
  end if;
  -- A seller may see who their own coupon was given to, because they are
  -- paying for it. They may not see anyone else's list.
  if not exists (select 1 from pg_policy where polname = 'vendor_coupon_recipients') then
    create policy vendor_coupon_recipients on public.coupon_recipients
      for select using (exists (
        select 1 from public.coupons c
         where c.id = coupon_recipients.coupon_id
           and c.vendor_id is not null
           and c.vendor_id = public.my_vendor_id()));
  end if;
end $$;

-- ---------------------------------------------------------------
-- 2. coupon_check — now aware of who is asking
-- ---------------------------------------------------------------

create or replace function public.coupon_check(
  p_code text, p_subtotal numeric, p_vendor uuid default null, p_phone text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  c coupons%rowtype;
  disc numeric;
  used_by_them int;
  is_recipient boolean;
begin
  select * into c from coupons where lower(code) = lower(trim(p_code));
  if not found then return jsonb_build_object('ok', false, 'reason', 'We do not recognise that code.'); end if;

  if c.status = 'awaiting_vendor' then
    return jsonb_build_object('ok', false, 'reason', 'That code is not active.');
  end if;
  if c.status <> 'active' then return jsonb_build_object('ok', false, 'reason', 'That code is not active.'); end if;

  -- A discount the seller is paying for cannot go live until the seller has
  -- agreed to it. Their own coupons are acknowledged when they create them.
  if c.funded_by = 'vendor' and c.vendor_ack_at is null then
    return jsonb_build_object('ok', false, 'reason', 'That code is not active.');
  end if;

  if c.starts_at > now() then return jsonb_build_object('ok', false, 'reason', 'That code is not live yet.'); end if;
  if c.expires_at is not null and c.expires_at < now() then
    return jsonb_build_object('ok', false, 'reason', 'That code has expired.');
  end if;
  if c.usage_limit is not null and c.used_count >= c.usage_limit then
    return jsonb_build_object('ok', false, 'reason', 'That code has been fully used.');
  end if;

  -- Given to named people only. Anyone else holding the code cannot use it.
  if c.audience = 'targeted' then
    if coalesce(trim(p_phone), '') = '' then
      return jsonb_build_object('ok', false, 'reason', 'That code was sent to a specific customer.');
    end if;
    select true into is_recipient from coupon_recipients r
      where r.coupon_id = c.id and norm_phone(r.phone) = norm_phone(p_phone) limit 1;
    if not coalesce(is_recipient, false) then
      return jsonb_build_object('ok', false, 'reason', 'That code was sent to a specific customer.');
    end if;
  end if;

  -- How many times this person has already used it. Stored but never checked
  -- before, so one customer could use a coupon over and over.
  if coalesce(trim(p_phone), '') <> '' and c.per_customer_limit is not null then
    select count(*) into used_by_them
      from coupon_uses u
      join customers cu on cu.id = u.customer_id
     where u.coupon_id = c.id and norm_phone(cu.phone) = norm_phone(p_phone);
    if used_by_them >= c.per_customer_limit then
      return jsonb_build_object('ok', false, 'reason', 'You have already used that code.');
    end if;
  end if;

  if coalesce(p_subtotal, 0) < c.min_order then
    return jsonb_build_object('ok', false, 'reason',
      'That code needs an order of at least K' || trim(to_char(c.min_order, 'FM999999990.00')) || '.');
  end if;
  if c.vendor_id is not null and p_vendor is distinct from c.vendor_id then
    return jsonb_build_object('ok', false, 'reason', 'That code only works on one seller''s items.');
  end if;

  disc := case when c.kind = 'pct' then round(p_subtotal * c.value / 100, 2) else c.value end;
  if c.max_discount is not null then disc := least(disc, c.max_discount); end if;
  disc := greatest(least(disc, coalesce(p_subtotal, 0)), 0);

  return jsonb_build_object(
    'ok', true, 'id', c.id, 'code', c.code, 'discount', disc,
    'funded_by', c.funded_by, 'description', c.description,
    'label', case when c.kind = 'pct' then c.value || '% off' else 'K' || trim(to_char(c.value, 'FM999999990.00')) || ' off' end);
end $$;

grant execute on function public.coupon_check(text, numeric, uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------
-- 3. The seller agrees to fund a coupon the founder wrote for them
-- ---------------------------------------------------------------

create or replace function public.answer_coupon(p_coupon uuid, p_accept boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c coupons%rowtype; v uuid := my_vendor_id();
begin
  select * into c from coupons where id = p_coupon for update;
  if not found then raise exception 'Coupon not found'; end if;
  if c.funded_by <> 'vendor' then raise exception 'That coupon is not funded by a seller'; end if;
  if v is null or c.vendor_id is distinct from v then raise exception 'Not allowed'; end if;
  if c.vendor_ack_at is not null then
    return jsonb_build_object('ok', true, 'status', c.status, 'note', 'Already answered');
  end if;

  if p_accept then
    update coupons set status = 'active', vendor_ack_at = now(), vendor_ack_by = auth.uid()
     where id = p_coupon;
  else
    update coupons set status = 'declined', vendor_ack_at = now(), vendor_ack_by = auth.uid()
     where id = p_coupon;
  end if;

  perform log_audit(case when p_accept then 'coupon.accepted' else 'coupon.declined' end,
                    'coupons', p_coupon, null, jsonb_build_object('code', c.code, 'vendor', v));
  return jsonb_build_object('ok', true, 'status', case when p_accept then 'active' else 'declined' end);
end $$;

grant execute on function public.answer_coupon(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------
-- 4. Give a coupon to named people
-- ---------------------------------------------------------------

create or replace function public.set_coupon_recipients(p_coupon uuid, p_people jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c coupons%rowtype; v uuid := my_vendor_id(); person jsonb; added int := 0;
begin
  select * into c from coupons where id = p_coupon;
  if not found then raise exception 'Coupon not found'; end if;
  if not (is_staff() or (v is not null and c.vendor_id = v)) then raise exception 'Not allowed'; end if;
  if jsonb_typeof(p_people) <> 'array' then raise exception 'Give a list of people'; end if;

  for person in select * from jsonb_array_elements(p_people) loop
    if coalesce(trim(person->>'phone'), '') = '' then continue; end if;
    insert into coupon_recipients (coupon_id, phone, name)
    values (p_coupon, trim(person->>'phone'), nullif(trim(person->>'name'), ''))
    on conflict (coupon_id, norm_phone(phone)) do update set name = coalesce(excluded.name, coupon_recipients.name);
    added := added + 1;
  end loop;

  -- A coupon with a named list is only for those people.
  if added > 0 then update coupons set audience = 'targeted' where id = p_coupon; end if;

  return jsonb_build_object('ok', true, 'recipients', added);
end $$;

grant execute on function public.set_coupon_recipients(uuid, jsonb) to authenticated;

create or replace function public.remove_coupon_recipient(p_coupon uuid, p_phone text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c coupons%rowtype; v uuid := my_vendor_id(); left_over int;
begin
  select * into c from coupons where id = p_coupon;
  if not found then raise exception 'Coupon not found'; end if;
  if not (is_staff() or (v is not null and c.vendor_id = v)) then raise exception 'Not allowed'; end if;

  delete from coupon_recipients
   where coupon_id = p_coupon and norm_phone(phone) = norm_phone(p_phone) and used_at is null;

  select count(*) into left_over from coupon_recipients where coupon_id = p_coupon;
  if left_over = 0 then update coupons set audience = 'public' where id = p_coupon; end if;
  return jsonb_build_object('ok', true, 'remaining', left_over);
end $$;

grant execute on function public.remove_coupon_recipient(uuid, text) to authenticated;

-- ---------------------------------------------------------------
-- 5. What a seller sees about their own coupons
-- ---------------------------------------------------------------

create or replace function public.my_coupons()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v uuid := my_vendor_id();
begin
  if v is null then raise exception 'Not allowed'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'code', c.code, 'description', c.description,
      'kind', c.kind, 'value', c.value, 'min_order', c.min_order,
      'max_discount', c.max_discount, 'status', c.status, 'audience', c.audience,
      'starts_at', c.starts_at, 'expires_at', c.expires_at,
      'usage_limit', c.usage_limit, 'used_count', c.used_count,
      'per_customer_limit', c.per_customer_limit,
      'needs_my_answer', (c.status = 'awaiting_vendor'),
      'mine_to_fund', true,
      'created_by_founder', (c.created_by is distinct from auth.uid()),
      'recipients', (select count(*) from coupon_recipients r where r.coupon_id = c.id),
      -- what this discount has actually cost them so far
      'spent', coalesce((select sum(u.discount) from coupon_uses u where u.coupon_id = c.id), 0))
      order by c.created_at desc)
    from coupons c
   where c.funded_by = 'vendor' and c.vendor_id = v), '[]'::jsonb);
end $$;

grant execute on function public.my_coupons() to authenticated;

-- ---------------------------------------------------------------
-- 6. A founder-written, seller-funded coupon starts unconfirmed
-- ---------------------------------------------------------------

create or replace function public.save_coupon(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v uuid := my_vendor_id();
  c coupons%rowtype;
  id uuid := nullif(payload->>'id', '')::uuid;
  funder text := coalesce(payload->>'funded_by',
                          case when my_vendor_id() is not null then 'vendor' else 'marketplace' end);
  vend uuid := nullif(payload->>'vendor_id', '')::uuid;
  new_status text;
  acked timestamptz;
begin
  if not (is_staff() or v is not null) then raise exception 'Not allowed'; end if;
  if not is_staff() then
    -- a vendor cannot spend the marketplace's money, nor another vendor's
    funder := 'vendor';
    vend := v;
  end if;
  if funder = 'vendor' and vend is null then raise exception 'Say which seller is funding this discount'; end if;
  if coalesce((payload->>'value')::numeric, 0) <= 0 then raise exception 'The discount must be more than zero'; end if;
  if coalesce(payload->>'kind', 'pct') = 'pct' and (payload->>'value')::numeric > 90 then
    raise exception 'A percentage discount cannot be more than 90%%';
  end if;

  -- A seller funding their own coupon has agreed to it by making it. A coupon
  -- the founder writes against a seller's money has not been agreed yet, so it
  -- waits for that seller to accept before any customer can use it.
  if funder = 'vendor' and v is distinct from vend then
    new_status := 'awaiting_vendor';
    acked := null;
  else
    new_status := coalesce(payload->>'status', 'active');
    acked := case when funder = 'vendor' then now() else null end;
  end if;

  if id is null then
    insert into coupons (code, description, kind, value, funded_by, vendor_id, product_id,
                         min_order, max_discount, starts_at, expires_at, usage_limit,
                         per_customer_limit, status, created_by, vendor_ack_at)
    values (upper(trim(payload->>'code')), nullif(trim(payload->>'description'), ''),
            coalesce(payload->>'kind', 'pct'), (payload->>'value')::numeric, funder, vend,
            nullif(payload->>'product_id', '')::uuid,
            coalesce((payload->>'min_order')::numeric, 0),
            nullif(payload->>'max_discount', '')::numeric,
            coalesce((payload->>'starts_at')::timestamptz, now()),
            nullif(payload->>'expires_at', '')::timestamptz,
            nullif(payload->>'usage_limit', '')::int,
            coalesce((payload->>'per_customer_limit')::int, 1),
            new_status, auth.uid(), acked)
    returning id into id;
  else
    select * into c from coupons where coupons.id = save_coupon.id;
    if not found then raise exception 'Coupon not found'; end if;
    if not is_staff() and c.vendor_id is distinct from v then raise exception 'Not allowed'; end if;
    update coupons set
      description = nullif(trim(payload->>'description'), ''),
      kind = coalesce(payload->>'kind', coupons.kind),
      value = coalesce((payload->>'value')::numeric, coupons.value),
      min_order = coalesce((payload->>'min_order')::numeric, coupons.min_order),
      max_discount = nullif(payload->>'max_discount', '')::numeric,
      expires_at = nullif(payload->>'expires_at', '')::timestamptz,
      usage_limit = nullif(payload->>'usage_limit', '')::int,
      per_customer_limit = coalesce((payload->>'per_customer_limit')::int, coupons.per_customer_limit),
      -- a coupon still waiting on its funder cannot be switched on from here
      status = case when coupons.status = 'awaiting_vendor' then coupons.status
                    else coalesce(payload->>'status', coupons.status) end
     where coupons.id = save_coupon.id;
  end if;

  select * into c from coupons where coupons.id = save_coupon.id;
  perform log_audit('coupon.save', 'coupons', c.id, null, to_jsonb(c));
  return to_jsonb(c);
end $$;

grant execute on function public.save_coupon(jsonb) to authenticated;

-- ---------------------------------------------------------------
-- 7. place_order: tell coupon_check who is ordering
-- ---------------------------------------------------------------
-- Without the phone, targeting and the per-customer limit cannot be applied.

do $$
declare src text; patched text;
begin
  select pg_get_functiondef('public.place_order(jsonb)'::regprocedure) into src;

  -- Already patched by an earlier run of this file: nothing to do.
  patched := src;

  -- (a) tell coupon_check who is ordering, so targeting and the per-customer
  --     limit can be applied at all.
  if position('coalesce(v_basket_vendor, v_store.id), cust.phone)' in patched) = 0 then
    if position('coupon_check(payload->>''coupon'', sub, coalesce(v_basket_vendor, v_store.id))' in patched) = 0 then
      raise exception 'place_order does not contain the expected coupon_check call; review before deploying';
    end if;
    patched := replace(patched,
      'coupon_check(payload->>''coupon'', sub, coalesce(v_basket_vendor, v_store.id))',
      'coupon_check(payload->>''coupon'', sub, coalesce(v_basket_vendor, v_store.id), cust.phone)');
  end if;

  -- (b) mark the named recipient as having used it.
  if position('update coupon_recipients set used_at = now()' in patched) = 0 then
    if position('values ((v_coupon->>''id'')::uuid, o.id, cust.id, v_disc);' in patched) = 0 then
      raise exception 'place_order does not contain the expected coupon_uses insert; review before deploying';
    end if;
    patched := replace(patched,
      'values ((v_coupon->>''id'')::uuid, o.id, cust.id, v_disc);',
      'values ((v_coupon->>''id'')::uuid, o.id, cust.id, v_disc);
      update coupon_recipients set used_at = now()
       where coupon_id = (v_coupon->>''id'')::uuid
         and norm_phone(phone) = norm_phone(cust.phone) and used_at is null;');
  end if;

  -- (c) the returned total ignored the discount. The orders row was right,
  --     but this is the number the checkout page shows on the confirmation
  --     screen and reports as the purchase value, so a customer who used a
  --     coupon was told they had paid the full price.
  if position('''total'', sub + fee' in patched) > 0 then
    patched := replace(patched,
      '''total'', sub + fee',
      '''total'', greatest(sub - v_disc, 0) + fee, ''discount'', v_disc');
  elsif position('''total'', greatest(sub - v_disc, 0) + fee' in patched) = 0 then
    raise exception 'place_order does not contain a recognised total in its return; review before deploying';
  end if;

  if patched <> src then execute patched; end if;
end $$;

-- ---------------------------------------------------------------
-- 8. set_order_status: the percentage-fee branch ignored discounts
-- ---------------------------------------------------------------
-- Settlement has two paths. The vendor_take_home path already apportioned a
-- coupon discount to whoever funded it. The percentage-fee path -- taken
-- whenever a vendor product has no vendor_price recorded -- ignored
-- o.discount completely. The customer paid the discounted total, but the
-- vendor was settled on the full amount, so ZaMarket silently absorbed every
-- discount on those lines, including ones the vendor had agreed to fund.
--
-- After this, both paths behave the same way:
--   vendor-funded      -> comes off the vendor's net, ZaMarket keeps its fee
--   marketplace-funded -> vendor is left whole, ZaMarket's share carries it
-- and gross = net + fee + commission still holds on every row.

do $$
declare src text; patched text; old_block text; new_block text;
begin
  select pg_get_functiondef('public.set_order_status(uuid,order_status,text)'::regprocedure) into src;

  if position('percentage-fee settlement' in lower(src)) > 0 then
    return;  -- already patched
  end if;

  old_block :=
'        else
          insert into settlements (vendor_id, order_id, order_number, gross, marketplace_fee, reseller_commission, net_payable, status)
          values (it.vendor_id, p_order, o.order_number, gross, round(gross * fee_pct / 100, 2),
                  case when src = ''on_top'' then comm else 0 end,
                  round(gross - gross * fee_pct / 100 - case when src = ''on_top'' then comm else 0 end, 2), ''pending'');
        end if;';

  if position(old_block in src) = 0 then
    raise exception 'set_order_status percentage-fee branch is not in the expected shape; review before deploying';
  end if;

  new_block :=
'        else
          -- Percentage-fee settlement. A coupon discount lands on whoever
          -- funded it here too.
          vend_net := round(gross - gross * fee_pct / 100
                            - case when src = ''on_top'' then comm else 0 end, 2);
          if coalesce(o.discount, 0) > 0 and o.subtotal > 0 then
            line_disc := round(o.discount * (gross / o.subtotal), 2);
            select funded_by into coupon_funder from coupons where id = o.coupon_id;
            if coalesce(coupon_funder, ''marketplace'') = ''vendor'' then
              vend_net := greatest(vend_net - line_disc, 0);
            end if;
            gross := greatest(gross - line_disc, 0);
          end if;
          insert into settlements (vendor_id, order_id, order_number, gross, marketplace_fee, reseller_commission, net_payable, status)
          values (it.vendor_id, p_order, o.order_number, gross,
                  round(gross - vend_net - case when src = ''on_top'' then comm else 0 end, 2),
                  case when src = ''on_top'' then comm else 0 end,
                  vend_net, ''pending'');
        end if;';

  patched := replace(src, old_block, new_block);
  execute patched;
end $$;

-- ---------------------------------------------------------------
-- 9. A loss ZaMarket chose to take must appear in the books
-- ---------------------------------------------------------------
-- The vendor_take_home path floored marketplace_fee at zero. When ZaMarket
-- funds a discount larger than its own margin on a line, the real figure is
-- negative: it is paying the seller more than the customer paid. Flooring it
-- made the row fail to add up (gross 73, seller 90, ZaMarket 0) and hid the
-- subsidy. The seller is still paid their agreed take in full either way --
-- this only changes what the record SAYS ZaMarket earned.

do $$
declare src text; patched text;
begin
  select pg_get_functiondef('public.set_order_status(uuid,order_status,text)'::regprocedure) into src;

  if position('round(greatest(gross - vend_net - comm, 0), 2)' in src) = 0 then
    return;  -- already honest, or shape changed; section 8's guard covers that
  end if;

  patched := replace(src,
    'round(greatest(gross - vend_net - comm, 0), 2)',
    'round(gross - vend_net - comm, 2)');

  execute patched;
end $$;


-- ============================================================
-- SECTION 16 of 58 — 20261106_front_page_and_delete_REVIEW.sql
-- ============================================================

-- ZaMarket — choose what lands on the front page, and remove mistakes.
-- REVIEW BEFORE DEPLOYMENT.
--
-- Two problems, both reported from real use:
--
-- 1. The front page was entirely automatic. It took the published catalogue,
--    rotated it between sellers and grouped it into departments. That is fair
--    but it is not a shop window: adding one seller's whole range made the
--    whole page theirs, because there was no way to say "these are the things
--    worth seeing first". There is now an ordered pick that the founder
--    controls, and everything else follows underneath as before.
--
-- 2. A product could be edited but never removed. Status could be set to
--    'suspended', which hides it, but the row stayed forever and there was no
--    delete anywhere in the app. A product added by mistake was stuck.
--
-- No change to pricing, delivery fees, commission rates or payouts.

-- ---------------------------------------------------------------
-- 1. The front-page pick
-- ---------------------------------------------------------------
-- NULL means "not picked". A number is its place in the queue, lowest first.

alter table public.products add column if not exists front_rank int;

create index if not exists products_front_rank_idx
  on public.products (front_rank) where front_rank is not null;

-- The public view runs with the privileges of whoever queries it, and anon
-- holds COLUMN-level grants on products, not a whole-table one. A new column
-- in the view's select list that anon has not been granted makes the whole
-- view fail with "permission denied for table products" -- which is the
-- marketplace down for everyone not signed in. The place in the queue is not
-- sensitive; it decides display order and nothing else.
grant select (front_rank) on public.products to anon, authenticated;

-- The pick is published through a view of its own rather than by rewriting
-- public_products.
--
-- Appending a column to that view meant reading its definition back as text
-- and splicing into it, which depends on the exact formatting Postgres
-- happens to print -- formatting that differs between databases and between
-- server versions. It also loses the view's own settings: create-or-replace
-- does not carry reloptions across, so recreating a security_invoker view
-- silently turns it into a security definer one.
--
-- A small view beside it has neither problem. It touches nothing that
-- already works, needs no knowledge of how public_products is written, and
-- exposes one number that decides display order and nothing else.

create or replace view public.front_page_picks as
  select p.id, p.front_rank
    from public.products p
    left join public.vendors v on v.id = p.vendor_id
   where p.front_rank is not null
     and p.status in ('published', 'out_of_stock')
     and (p.vendor_id is null or v.status = 'approved');

alter view public.front_page_picks set (security_invoker = off);
grant select on public.front_page_picks to anon, authenticated;

-- If an earlier version of this file already spliced front_rank into
-- public_products, that view is now a security definer one by accident.
-- Put it back, and make sure anon may read the column it now selects.
do $$
begin
  if exists (
    select 1 from pg_attribute
     where attrelid = 'public.public_products'::regclass
       and attname = 'front_rank' and attnum > 0 and not attisdropped
  ) then
    execute 'grant select (front_rank) on public.products to anon, authenticated';
    execute 'alter view public.public_products set (security_invoker = on)';
  end if;
end $$;

-- ---------------------------------------------------------------
-- 2. Setting the pick
-- ---------------------------------------------------------------
-- One call replaces the whole front page, in the order given. Passing an
-- empty list clears it and the page goes back to arranging itself.

create or replace function public.set_front_page(p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int := 0; bad int;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;

  -- Only something a shopper can actually open belongs on the front page.
  select count(*) into bad
    from unnest(coalesce(p_ids, '{}'::uuid[])) as want(id)
   where not exists (
     select 1 from products p
      left join vendors v on v.id = p.vendor_id
      where p.id = want.id
        and p.status in ('published', 'out_of_stock')
        and (p.vendor_id is null or v.status = 'approved'));
  if bad > 0 then
    raise exception 'Only published products from approved sellers can go on the front page';
  end if;

  update products set front_rank = null where front_rank is not null;

  if p_ids is not null and array_length(p_ids, 1) is not null then
    update products p set front_rank = x.ord
      from (select id, ordinality::int as ord
              from unnest(p_ids) with ordinality as t(id, ordinality)) x
     where p.id = x.id;
    n := array_length(p_ids, 1);
  end if;

  perform log_audit('front_page.set', 'products', null, null, jsonb_build_object('count', n));
  return jsonb_build_object('ok', true, 'picked', n);
end $$;

grant execute on function public.set_front_page(uuid[]) to authenticated;

-- ---------------------------------------------------------------
-- 3. Removing a product
-- ---------------------------------------------------------------
-- A product that has never been part of an order, a stock movement or a
-- purchase carries no history, so it is removed outright. One that does is
-- archived instead: deleting it would tear a hole in orders, settlements and
-- stock records that have already been counted. The function says which of
-- the two it did, so the screen can tell the truth rather than claim a
-- delete that did not happen.

create or replace function public.delete_product(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p products%rowtype;
  v uuid := my_vendor_id();
  held text[] := '{}';
begin
  select * into p from products where id = p_id;
  if not found then raise exception 'Product not found'; end if;
  if not (is_staff() or (v is not null and p.vendor_id = v)) then raise exception 'Not allowed'; end if;

  if exists (select 1 from order_items where product_id = p_id) then held := held || 'orders'::text; end if;
  if exists (select 1 from inventory_movements where product_id = p_id) then held := held || 'stock movements'::text; end if;
  if exists (select 1 from purchase_items where product_id = p_id) then held := held || 'purchases'::text; end if;
  if exists (select 1 from reviews where product_id = p_id) then held := held || 'reviews'::text; end if;
  if exists (select 1 from giveaway_prizes where product_id = p_id) then held := held || 'giveaway prizes'::text; end if;

  if array_length(held, 1) is not null then
    update products
       set status = 'suspended', front_rank = null, featured_in_store = false
     where id = p_id;
    perform log_audit('product.archived', 'products', p_id, to_jsonb(p), null);
    return jsonb_build_object(
      'ok', true, 'removed', false, 'archived', true, 'because', held,
      'message', 'This product is part of records that have already been counted, so it has been taken off the site and kept in the books rather than deleted.');
  end if;

  -- Nothing depends on it. Clear the rows that are purely descriptive and
  -- would otherwise block the delete, then remove it.
  delete from offers where product_id = p_id;
  delete from lead_magnets where product_id = p_id;
  delete from deals where product_id = p_id;
  delete from stock_requests where product_id = p_id;
  update content_posts set product_id = null where product_id = p_id;
  update funnels set product_id = null where product_id = p_id;
  update ad_requests set product_id = null where product_id = p_id;

  delete from products where id = p_id;
  perform log_audit('product.deleted', 'products', p_id, to_jsonb(p), null);
  return jsonb_build_object('ok', true, 'removed', true, 'archived', false,
                            'message', 'Product deleted.');
end $$;

grant execute on function public.delete_product(uuid) to authenticated;


-- ============================================================
-- SECTION 17 of 58 — 20261109_vehicle_success_fee_REVIEW.sql
-- ============================================================

-- ZaMarket Motors — seller-funded success-fee split.
-- REVIEW AND RUN ONCE IN SUPABASE SQL EDITOR BEFORE DEPLOYING THE MATCHING CODE.
-- This is a NEW migration. Do not rerun the previously applied Journal 2.0 SQL.
-- The customer's asking price does not change; seller fee is deducted only
-- after a negotiated, verified sale, and affiliate share is from that fee.
-- Existing/closed deals are not repriced or recalculated by this migration.

alter table public.products add column if not exists vehicle_affiliate_share_pct numeric default 50;
alter table public.products add column if not exists vehicle_seller_agreement_note text;
alter table public.products drop constraint if exists vehicle_affiliate_share_pct_bounds;
alter table public.products add constraint vehicle_affiliate_share_pct_bounds
  check (vehicle_affiliate_share_pct between 0 and 100);
alter table public.products drop constraint if exists vehicle_deal_fee_pct_bounds;
alter table public.products add constraint vehicle_deal_fee_pct_bounds
  check (deal_fee_pct is null or (deal_fee_pct between 0 and 100));

-- A vendor may supply photos and descriptions but may not invent or edit the
-- financial terms of the seller/ZaMarket commission agreement.
create or replace function public.vehicle_agreement_staff_guard() returns trigger
language plpgsql security invoker set search_path=public as $$
begin
  if TG_OP = 'INSERT' then
    if not (is_staff() or current_user in ('postgres', 'service_role')) and (new.deal_fee_pct is not null or
        new.vehicle_seller_agreement_note is not null or
        new.vehicle_affiliate_share_pct is distinct from 50) then
      raise exception 'Only ZaMarket staff can set vehicle seller commission terms';
    end if;
  elsif (old.deal_fee_pct is distinct from new.deal_fee_pct or
         old.vehicle_affiliate_share_pct is distinct from new.vehicle_affiliate_share_pct or
         old.vehicle_seller_agreement_note is distinct from new.vehicle_seller_agreement_note) and not (is_staff() or current_user in ('postgres', 'service_role')) then
    raise exception 'Only ZaMarket staff can change seller commission terms';
  end if;
  return new;
end $$;
drop trigger if exists vehicle_agreement_staff_guard on public.products;
create trigger vehicle_agreement_staff_guard before insert or update on public.products
for each row execute function public.vehicle_agreement_staff_guard();

-- Existing enquiry/deal functions remain unchanged for non-vehicle listings.
create or replace function submit_enquiry(payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  prod products%rowtype; pkg product_packages%rowtype; rs resellers%rowtype; c campaigns%rowtype;
  v_phone text := norm_phone(payload->>'phone'); v_name text := left(trim(coalesce(payload->>'name', '')), 80);
  v_lead uuid; d deals%rowtype; v_amount numeric := nullif(payload->>'offer_amount', '')::numeric; v_channel text := 'organic';
begin
  select * into prod from products where (id::text = payload->>'product_id' or slug = payload->>'product_slug') and status = 'published' limit 1;
  if not found then raise exception 'This listing is no longer available'; end if;
  if v_name = '' then raise exception 'Please enter your name'; end if;
  if length(v_phone) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  if coalesce(payload->>'package_id', '') <> '' then
    select * into pkg from product_packages where id = (payload->>'package_id')::uuid and product_id = prod.id;
  end if;
  if coalesce(payload->>'referral_code', '') <> '' then
    select * into rs from resellers where code = lower(payload->>'referral_code') and status = 'approved';
    if found then v_channel := 'reseller'; end if;
  end if;
  if coalesce(payload->>'campaign_code', '') <> '' then
    select * into c from campaigns where code = lower(payload->>'campaign_code');
    if found and v_channel = 'organic' then v_channel := campaign_channel(c); end if;
  end if;
  if coalesce(payload->>'invite_code', '') <> '' and v_channel = 'organic' then v_channel := 'referral'; end if;

  v_lead := upsert_lead(v_name, v_phone, v_channel,
    left('Enquiry: ' || prod.name || coalesce(' — ' || pkg.name, '') || case when v_amount is not null then ' (offered K' || v_amount || ')' else '' end
         || coalesce('. ' || nullif(payload->>'message', ''), ''), 240),
    c.id, null, prod.vendor_id, prod.id, null, 'enquiry');

  if prod.sales_model = 'negotiate' or (prod.offering_type = 'vehicle' and prod.sales_model = 'enquire') then
    insert into deals (product_id, package_id, vendor_id, customer_name, customer_phone, message, advertised_price, commission_type, commission_value, fee_pct,
                       reseller_id, invite_code, campaign_id, source, status)
    values (prod.id, pkg.id, prod.vendor_id, v_name, v_phone, left(payload->>'message', 1000), coalesce(pkg.price, prod.price),
            case when prod.offering_type = 'vehicle' then 'fee_share' else coalesce(prod.commission_type, 'pct') end,
            case when prod.offering_type = 'vehicle' then coalesce(prod.vehicle_affiliate_share_pct, 50) else coalesce(prod.commission_value, setting_num('default_commission_pct')) end,
            case when prod.offering_type = 'vehicle' then coalesce(prod.deal_fee_pct, 0) else coalesce(prod.deal_fee_pct, setting_num('marketplace_fee_pct')) end,
            case when rs.phone is distinct from v_phone then rs.id end, nullif(lower(payload->>'invite_code'), ''), c.id,
            case when rs.id is not null then 'reseller:' || rs.code when c.id is not null then 'campaign:' || c.code else 'organic' end, 'enquiry')
    returning * into d;
    insert into deal_events (deal_id, kind, amount, party, note) values (d.id, 'enquiry', v_amount, 'customer', nullif(left(payload->>'message', 500), ''));
    update leads set interest = interest || ' [Deal #' || d.deal_number || ']' where id = v_lead;
    return jsonb_build_object('reference', 'D' || d.deal_number, 'type', 'deal');
  end if;
  return jsonb_build_object('reference', 'E' || right(replace(v_lead::text, '-', ''), 6), 'type', 'enquiry');
end $$;

-- Staff and the listing's vendor move a deal along. Only staff can verify the close.
create or replace function deal_action(p_deal uuid, p_action text, p_amount numeric default null, p_note text default null, p_evidence text default null)
returns void language plpgsql security definer set search_path = public as $$
declare d deals%rowtype; v_res numeric; v_fee numeric; v_rate numeric;
begin
  select * into d from deals where id = p_deal for update;
  if not found then raise exception 'Deal not found'; end if;
  if not (is_staff() or (d.vendor_id is not null and d.vendor_id = my_vendor_id())) then raise exception 'Not allowed'; end if;
  if d.status in ('closed') and p_action not in ('note', 'fee_received') then raise exception 'This deal is closed'; end if;

  if p_action in ('offer', 'counter') then
    if p_amount is null or p_amount <= 0 then raise exception 'Enter the amount'; end if;
    insert into deal_events (deal_id, kind, amount, party, note, user_id) values (p_deal, p_action, p_amount, case when p_action = 'offer' then 'customer' else 'seller' end, p_note, auth.uid());
    update deals set status = 'negotiating', updated_at = now() where id = p_deal;
  elsif p_action = 'agree' then
    if p_amount is null or p_amount <= 0 then raise exception 'Enter the agreed price'; end if;
    insert into deal_events (deal_id, kind, amount, party, note, user_id) values (p_deal, 'agreed', p_amount, 'marketplace', p_note, auth.uid());
    update deals set status = 'agreed', final_price = p_amount, updated_at = now() where id = p_deal;
  elsif p_action = 'close' then
    if not is_staff() then raise exception 'The ZaMarket team verifies and closes deals'; end if;
    if p_amount is null or p_amount <= 0 then raise exception 'Enter the final sale price'; end if;
    if coalesce(p_evidence, '') = '' then raise exception 'Record how the sale was verified (e.g. receipt number, handover, bank reference)'; end if;
    v_rate := coalesce(d.commission_value, 0);
    v_fee := round(p_amount * coalesce(d.fee_pct, 0) / 100, 2);
    if d.commission_type = 'fee_share' and (d.fee_pct <= 0 or v_rate < 0 or v_rate > 100) then
      raise exception 'Confirm the vehicle seller success fee and affiliate share before closing this deal';
    end if;
    v_res := case
      when d.reseller_id is null then 0
      when d.commission_type = 'fee_share' then round(v_fee * v_rate / 100, 2)
      when d.commission_type = 'flat' then v_rate
      else round(p_amount * v_rate / 100, 2)
    end;
    update deals set status = 'closed', final_price = p_amount, reseller_amount = v_res, marketplace_amount = v_fee, evidence = p_evidence,
                     verified_by = auth.uid(), closed_at = now(), updated_at = now() where id = p_deal;
    insert into deal_events (deal_id, kind, amount, party, note, user_id) values (p_deal, 'closed', p_amount, 'marketplace', coalesce(p_note, p_evidence), auth.uid());
    if d.reseller_id is not null and v_res > 0 then
      insert into commissions (deal_id, reseller_id, base_amount, rate_type, rate_value, amount, status, eligible_at, notes)
      values (p_deal, d.reseller_id, case when d.commission_type = 'fee_share' then v_fee else p_amount end,
              coalesce(d.commission_type, 'pct'), v_rate, v_res, 'pending',
              case when d.commission_type = 'fee_share' then null else now() + (setting_num('commission_grace_hours') || ' hours')::interval end,
              'Deal D' || d.deal_number || ' closed at K' || p_amount);
    end if;
    if d.invite_code is not null then
      insert into referrals (referrer_name, referrer_phone, referrer_customer_id, referred_phone, reward, status)
      select r.referrer_name, r.referrer_phone, r.referrer_customer_id, d.customer_phone, setting_num('referral_reward'), 'eligible'
      from referrals r where r.code = d.invite_code and r.order_id is null limit 1;
    end if;
    update leads set stage = 'won', next_follow_up = null, updated_at = now() where phone = d.customer_phone and stage in ('new','contacted','engaged');
    perform log_audit('deal.closed', 'deals', p_deal, jsonb_build_object('advertised', d.advertised_price), jsonb_build_object('final', p_amount, 'reseller', v_res, 'fee', v_fee), p_evidence);
  elsif p_action = 'lost' then
    insert into deal_events (deal_id, kind, note, user_id) values (p_deal, 'lost', p_note, auth.uid());
    update deals set status = 'lost', lost_reason = p_note, updated_at = now() where id = p_deal;
  elsif p_action = 'reopen' then
    if not is_staff() then raise exception 'Not allowed'; end if;
    insert into deal_events (deal_id, kind, note, user_id) values (p_deal, 'reopened', p_note, auth.uid());
    update deals set status = 'negotiating', lost_reason = null, updated_at = now() where id = p_deal;
  elsif p_action = 'note' then
    insert into deal_events (deal_id, kind, note, user_id) values (p_deal, 'note', p_note, auth.uid());
    update deals set updated_at = now() where id = p_deal;
  elsif p_action = 'fee_received' then
    if not is_staff() then raise exception 'Not allowed'; end if;
    if d.status <> 'closed' then raise exception 'Record and verify the vehicle sale before collecting its fee'; end if;
    if d.fee_status = 'received' then raise exception 'Fee already marked received'; end if;
    update deals set fee_status = 'received', updated_at = now() where id = p_deal;
    -- Unlock only this vehicle deal's earned affiliate reward once the seller
    -- has actually paid the commission to ZaMarket (with normal grace period).
    if d.commission_type = 'fee_share' then
      update commissions set eligible_at = now() + (setting_num('commission_grace_hours') || ' hours')::interval
      where deal_id = p_deal and status = 'pending' and eligible_at is null;
    end if;
    perform log_audit('deal.fee_received', 'deals', p_deal, null, jsonb_build_object('amount', d.marketplace_amount), p_note);
  else
    raise exception 'Unknown action';
  end if;
end $$;


-- Block premature affiliate approval/payments on seller-funded vehicle deals.
create or replace function set_commission_status(p_id uuid, p_status commission_status, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare c commissions%rowtype;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  select * into c from commissions where id = p_id for update;
  if c.status = 'paid' then raise exception 'Paid commissions cannot change'; end if;
  if p_status in ('verified', 'approved', 'paid') and c.deal_id is not null and exists (
     select 1 from deals d where d.id = c.deal_id and d.commission_type = 'fee_share' and d.fee_status <> 'received'
  ) then raise exception 'Collect the vehicle seller success fee before paying an affiliate'; end if;
  if p_status in ('verified', 'approved', 'paid') and c.deal_id is not null and exists (
     select 1 from deals d where d.id = c.deal_id and d.commission_type = 'fee_share' and c.eligible_at is null
  ) then raise exception 'Vehicle affiliate commission is not yet eligible'; end if;
  if p_status in ('verified', 'approved', 'paid') and c.eligible_at > now() then raise exception 'Grace period has not passed yet'; end if;
  update commissions set status = p_status, paid_at = case when p_status = 'paid' then now() else paid_at end, notes = coalesce(p_reason, notes) where id = p_id;
  perform log_audit('commission.status', 'commissions', p_id, jsonb_build_object('status', c.status), jsonb_build_object('status', p_status), p_reason);
end $$;



-- ============================================================
-- SECTION 18 of 58 — 20261109_affiliate_monthly_earnings_goals_REVIEW.sql
-- ============================================================

-- ZaMarket Affiliate Hub: personal monthly commission goals and private metrics.
-- Review in Supabase SQL editor and apply ONCE after the current migrations.
-- It does not modify vendor pricing, commissions, payout amounts or existing goals.

create table if not exists public.affiliate_monthly_goals (
  reseller_id uuid not null references public.resellers(id) on delete cascade,
  month date not null,
  target_amount numeric(14,2) not null check (target_amount >= 1 and target_amount <= 100000000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (reseller_id, month),
  constraint affiliate_goals_month_first_day check (extract(day from month) = 1)
);

alter table public.affiliate_monthly_goals enable row level security;
revoke all on public.affiliate_monthly_goals from anon;
grant select, insert, update on public.affiliate_monthly_goals to authenticated;

drop policy if exists affiliate_goals_read on public.affiliate_monthly_goals;
create policy affiliate_goals_read on public.affiliate_monthly_goals
for select to authenticated using (reseller_id = public.my_reseller_id() or public.is_staff());

drop policy if exists affiliate_goals_insert on public.affiliate_monthly_goals;
create policy affiliate_goals_insert on public.affiliate_monthly_goals
for insert to authenticated with check (reseller_id = public.my_reseller_id());

drop policy if exists affiliate_goals_update on public.affiliate_monthly_goals;
create policy affiliate_goals_update on public.affiliate_monthly_goals
for update to authenticated
using (reseller_id = public.my_reseller_id())
with check (reseller_id = public.my_reseller_id());

-- Work in Zambia's local calendar month. The 90-day verified average is
-- only an estimate, and pending/reversed commissions never count as earned.
create or replace function public.affiliate_goal_metrics(p_reseller uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  with permitted as (
    select coalesce(p_reseller = public.my_reseller_id() or public.is_staff(), false) as allowed
  ), bounds as (
    select date_trunc('month', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka' as starts,
           (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' as ends
  )
  select case when (select allowed from permitted) then jsonb_build_object(
    'earned_month', coalesce((select sum(c.amount) from public.commissions c cross join bounds b
      where c.reseller_id = p_reseller and c.created_at >= b.starts and c.created_at < b.ends
        and c.status in ('approved','paid')), 0),
    'pending_month', coalesce((select sum(c.amount) from public.commissions c cross join bounds b
      where c.reseller_id = p_reseller and c.created_at >= b.starts and c.created_at < b.ends
        and c.status in ('pending','verified')), 0),
    'average_commission', coalesce((select avg(c.amount) from public.commissions c
      where c.reseller_id = p_reseller and c.created_at >= now() - interval '90 days'
        and c.status in ('approved','paid') and c.amount > 0), 0)
  ) else null end;
$$;
revoke all on function public.affiliate_goal_metrics(uuid) from public, anon;
grant execute on function public.affiliate_goal_metrics(uuid) to authenticated;


-- ============================================================
-- SECTION 19 of 58 — 20261109_affiliate_vehicle_rewards_REVIEW.sql
-- ============================================================

-- ZaMarket Motors: approved affiliates may see their estimated reward in Kwacha
-- without exposing the private seller success-fee agreement to customers.
-- Run AFTER 20261109_vehicle_success_fee_REVIEW.sql.
-- Safe to review/reapply: creates/replaces one narrowly scoped read-only RPC.

create or replace function public.affiliate_vehicle_reward_estimates()
returns table(product_id uuid, estimated_reward numeric)
language sql stable security definer
set search_path=public
as $$
  select p.id,
    round(p.price * p.deal_fee_pct / 100
      * coalesce(p.vehicle_affiliate_share_pct, 50) / 100, 2)
  from public.products p
  where p.offering_type = 'vehicle'
    and p.status = 'published'
    and p.deal_fee_pct is not null and p.deal_fee_pct > 0
    and exists (
      select 1 from public.resellers r
      where r.user_id = auth.uid() and r.status = 'approved'
    );
$$;
revoke all on function public.affiliate_vehicle_reward_estimates() from public, anon;
grant execute on function public.affiliate_vehicle_reward_estimates() to authenticated;

comment on function public.affiliate_vehicle_reward_estimates() is
  'Only approved affiliates receive estimated referral rewards for published vehicles. Estimates use advertised price and can change with final close. No seller terms are exposed.';

-- ============================================================
-- SECTION 20 of 58 — 20261111_winners_recovery_proposals_REVIEW.sql
-- ============================================================

-- Winner contact details, account recovery, seller-proposed giveaways and
-- the AI helper allowance.
--
-- Safe to run more than once. Changes no existing function: everything here
-- is a new column, a new table, a new function, or a tighter policy.

-- A phone number as its last nine digits, so 0977 123 456, +260 977 123 456
-- and 260977123456 are recognised as the same line.
create or replace function public.phone_key(p text) returns text
language sql immutable as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '\D', '', 'g'), 9), '');
$$;

-- =====================================================================
-- 1. Reaching a giveaway winner
-- =====================================================================
-- People sign in with Google, which gives an email address and no phone
-- number. Without one there is no way to ring a winner.

alter table public.giveaway_entries add column if not exists contact_phone text
  check (contact_phone is null or length(contact_phone) between 9 and 20);

-- The entrant gives, or corrects, the number to ring them on. It is stored on
-- their own entry and is never shown on the wheel or to another entrant.
create or replace function public.set_giveaway_contact(p_slug text, p_phone text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); digits text; cid uuid;
begin
  if me is null then raise exception 'Sign in first'; end if;
  digits := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if length(digits) < 9 or length(digits) > 15 then
    raise exception 'Enter a phone number we can reach you on, like 0977 123 456';
  end if;
  select id into cid from giveaway_campaigns where slug = p_slug;
  if cid is null then raise exception 'No such giveaway'; end if;
  update giveaway_entries set contact_phone = digits where campaign_id = cid and user_id = me;
  if not found then raise exception 'Enter the giveaway first'; end if;
  -- Kept on the profile too when it has none, so the next entry is one tap.
  update profiles set phone = digits where id = me and coalesce(trim(phone), '') = '';
  return jsonb_build_object('saved', true);
end $$;
revoke all on function public.set_giveaway_contact(text, text) from public, anon;
grant execute on function public.set_giveaway_contact(text, text) to authenticated;

-- What a signed-in entrant may know about their own entry: whether we can
-- reach them, and, after the draw, whether they won. Told only to them.
create or replace function public.my_giveaway_entry(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); e giveaway_entries%rowtype; cid uuid; w jsonb; st text; prof_phone text;
begin
  if me is null then return null; end if;
  select id into cid from giveaway_campaigns where slug = p_slug;
  if cid is null then return null; end if;
  select * into e from giveaway_entries where campaign_id = cid and user_id = me;
  if not found then return jsonb_build_object('entered', false); end if;
  select phone into prof_phone from profiles where id = me;
  select x into w
    from giveaway_draws d, jsonb_array_elements(d.winners) x
   where d.campaign_id = cid and (x->>'entry_id')::uuid = e.id
   limit 1;
  if w is not null then
    select status into st from giveaway_claims where campaign_id = cid and entry_id = e.id;
  end if;
  return jsonb_build_object(
    'entered', true,
    'phone', coalesce(e.contact_phone, nullif(trim(prof_phone), '')),
    'won', w is not null,
    'prize', w->>'prize',
    'claim_status', st);
end $$;
revoke all on function public.my_giveaway_entry(text) from public, anon;
grant execute on function public.my_giveaway_entry(text) to authenticated;

-- The list staff work from after a draw: who won, what, and how to reach
-- them. Staff and marketing only. A seller running a giveaway does not get
-- entrants' phone numbers; ZaMarket contacts the winner.
create or replace function public.giveaway_winner_contacts(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare cid uuid; out jsonb;
begin
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;
  select id into cid from giveaway_campaigns where slug = p_slug;
  if cid is null then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'entry_id', e.id,
           'name', coalesce(nullif(trim(pr.full_name), ''), e.display_name),
           'prize', w->>'prize',
           'prize_rank', (w->>'prize_rank')::int,
           'phone', coalesce(e.contact_phone, nullif(trim(pr.phone), '')),
           'email', pr.email,
           'status', coalesce(cl.status, 'notified'),
           'note', coalesce(cl.note, ''),
           'updated_at', cl.updated_at
         ) order by (w->>'prize_rank')::int nulls last, e.created_at), '[]'::jsonb)
    into out
    from giveaway_draws d
    cross join lateral jsonb_array_elements(d.winners) w
    join giveaway_entries e on e.id = (w->>'entry_id')::uuid
    left join profiles pr on pr.id = e.user_id
    left join giveaway_claims cl on cl.campaign_id = d.campaign_id and cl.entry_id = e.id
   where d.campaign_id = cid;
  return out;
end $$;
revoke all on function public.giveaway_winner_contacts(text) from public, anon;
grant execute on function public.giveaway_winner_contacts(text) to authenticated;

-- Recording where things stand with a winner. It cannot change who won.
create or replace function public.set_giveaway_claim(p_slug text, p_entry uuid, p_status text, p_note text default '')
returns void language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if not (is_staff() or can_market()) then raise exception 'Not permitted'; end if;
  if p_status not in ('notified','contacted','confirmed','delivered','forfeited') then
    raise exception 'Unknown status';
  end if;
  select id into cid from giveaway_campaigns where slug = p_slug;
  if cid is null then raise exception 'No such giveaway'; end if;
  if not exists (
    select 1 from giveaway_draws d, jsonb_array_elements(d.winners) w
     where d.campaign_id = cid and (w->>'entry_id')::uuid = p_entry
  ) then raise exception 'That entry did not win this giveaway'; end if;
  insert into giveaway_claims (campaign_id, entry_id, status, note, updated_at)
  values (cid, p_entry, p_status, left(coalesce(p_note, ''), 1000), now())
  on conflict (campaign_id, entry_id) do update
    set status = excluded.status, note = excluded.note, updated_at = now();
  perform log_audit('giveaway.claim', 'giveaway_claims', p_entry, null,
    jsonb_build_object('campaign', p_slug, 'status', p_status));
end $$;
revoke all on function public.set_giveaway_claim(text, uuid, text, text) from public, anon;
grant execute on function public.set_giveaway_claim(text, uuid, text, text) to authenticated;

-- =====================================================================
-- 2. A seller proposes a giveaway; ZaMarket decides whether it runs
-- =====================================================================
-- The original policy let a seller write any campaign carrying their own
-- vendor id, including one already marked live. Nothing on screen used that,
-- but the database allowed it. Sellers now go through propose_giveaway, which
-- can only ever make a draft.

drop policy if exists giveaway_staff_all on public.giveaway_campaigns;
create policy giveaway_staff_all on public.giveaway_campaigns for all to authenticated
  using (is_staff() or can_market())
  with check (is_staff() or can_market());

drop policy if exists giveaway_vendor_read on public.giveaway_campaigns;
create policy giveaway_vendor_read on public.giveaway_campaigns for select to authenticated
  using (vendor_id is not null and vendor_id = my_vendor_id());

alter table public.giveaway_campaigns add column if not exists proposal_note text not null default ''
  check (length(proposal_note) <= 600);

create or replace function public.propose_giveaway(p_title text, p_product uuid, p_days int default 10, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare v uuid := my_vendor_id(); p products%rowtype; base text; s text; n int := 0; new_id uuid; days int;
begin
  if v is null then raise exception 'Only an approved seller can propose a giveaway'; end if;
  if not exists (select 1 from vendors where id = v and status = 'approved') then
    raise exception 'Your shop must be approved first';
  end if;
  if length(trim(coalesce(p_title, ''))) < 3 then raise exception 'Give the giveaway a title'; end if;
  select * into p from products where id = p_product and vendor_id = v;
  if not found then raise exception 'Choose one of your own products as the prize'; end if;
  if p.status <> 'published' then raise exception 'The prize must be a product that is live in your shop'; end if;
  -- Three waiting at once is plenty, and stops the list being flooded.
  if (select count(*) from giveaway_campaigns where vendor_id = v and status = 'draft') >= 3 then
    raise exception 'You already have three proposals waiting. We will answer those first.';
  end if;
  days := least(greatest(coalesce(p_days, 10), 3), 30);

  base := trim(both '-' from regexp_replace(lower(trim(p_title)), '[^a-z0-9]+', '-', 'g'));
  base := left(coalesce(nullif(base, ''), 'giveaway'), 48);
  if length(base) < 3 then base := base || '-giveaway'; end if;
  s := base;
  while exists (select 1 from giveaway_campaigns where slug = s) loop
    n := n + 1; s := left(base, 48) || '-' || n;
  end loop;

  insert into giveaway_campaigns (slug, title, product_id, prize_text, prize_value, winners,
                                  vendor_id, closes_at, status, prize_paid_by, proposal_note, created_by)
  values (s, left(trim(p_title), 140), p.id, left(p.name, 200), p.price, 1,
          v, now() + make_interval(days => days), 'draft', 'vendor',
          left(coalesce(p_note, ''), 600), auth.uid())
  returning id into new_id;
  perform log_audit('giveaway.proposed', 'giveaway_campaigns', new_id, null,
    jsonb_build_object('vendor', v, 'product', p.id, 'days', days));
  return jsonb_build_object('id', new_id, 'slug', s, 'status', 'draft');
end $$;
revoke all on function public.propose_giveaway(text, uuid, int, text) from public, anon;
grant execute on function public.propose_giveaway(text, uuid, int, text) to authenticated;

-- A seller may take back a proposal that has not been opened yet.
create or replace function public.withdraw_giveaway_proposal(p_slug text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update giveaway_campaigns set status = 'cancelled'
   where slug = p_slug and vendor_id = my_vendor_id() and status = 'draft';
  if not found then raise exception 'Only a proposal that is still waiting can be withdrawn'; end if;
end $$;
revoke all on function public.withdraw_giveaway_proposal(text) from public, anon;
grant execute on function public.withdraw_giveaway_proposal(text) to authenticated;

-- =====================================================================
-- 3. Getting a seller or affiliate back into an account they are locked out of
-- =====================================================================
-- Somebody who has lost both their password and their Google account cannot
-- sign in, and their earnings sit behind that login. They sign in with a new
-- Google account and ask. A founder rings the phone number ALREADY ON RECORD
-- for the shop or affiliate, and only then moves the account across.
--
-- What stops this being a way to steal earnings:
--   · the request never says whether the phone number matched anything;
--   · only a founder can approve, and must record that they rang the number
--     on record and what was said;
--   · the number on the request must be the number on the account;
--   · payouts from that account are paused for a waiting period afterwards,
--     so the real owner has time to object before any money moves;
--   · every decision is written to the audit log.

alter table public.vendors add column if not exists payout_hold_until timestamptz;
alter table public.resellers add column if not exists payout_hold_until timestamptz;

create table if not exists public.account_recovery_requests (
  id uuid primary key default gen_random_uuid(),
  requester uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('vendor','reseller')),
  claimed_phone text not null check (length(claimed_phone) between 9 and 20),
  claimed_name text not null default '' check (length(claimed_name) <= 140),
  note text not null default '' check (length(note) <= 1000),
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  matched_id uuid,
  decided_by uuid references public.profiles(id) on delete set null,
  decided_at timestamptz,
  decision_note text not null default '' check (length(decision_note) <= 1000),
  created_at timestamptz not null default now()
);
create unique index if not exists account_recovery_one_pending
  on public.account_recovery_requests(requester) where status = 'pending';
alter table public.account_recovery_requests enable row level security;
revoke all on public.account_recovery_requests from anon, authenticated;
grant select on public.account_recovery_requests to authenticated;

drop policy if exists recovery_own_read on public.account_recovery_requests;
create policy recovery_own_read on public.account_recovery_requests for select to authenticated
  using (requester = auth.uid() or is_founder());

create or replace function public.request_account_recovery(p_kind text, p_phone text, p_name text, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); digits text;
begin
  if me is null then raise exception 'Sign in with the Google account you want to use from now on'; end if;
  if p_kind not in ('vendor','reseller') then raise exception 'Say whether it is a shop or an affiliate account'; end if;
  digits := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if length(digits) < 9 or length(digits) > 15 then
    raise exception 'Enter the phone number that is on the account';
  end if;
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the name on the account'; end if;
  if exists (select 1 from vendors where user_id = me) or exists (select 1 from resellers where user_id = me) then
    raise exception 'This login already has a shop or affiliate account';
  end if;
  if (select role::text from profiles where id = me) is distinct from 'customer' then
    raise exception 'Use a new, ordinary login for this request';
  end if;
  if exists (select 1 from account_recovery_requests where requester = me and status = 'pending') then
    raise exception 'You already have a request waiting. We will ring the number on the account.';
  end if;
  -- Three in thirty days is the most one login may ask.
  if (select count(*) from account_recovery_requests
       where requester = me and created_at > now() - interval '30 days') >= 3 then
    raise exception 'Too many requests. Please contact ZaMarket directly.';
  end if;
  insert into account_recovery_requests (requester, kind, claimed_phone, claimed_name, note)
  values (me, p_kind, digits, left(trim(p_name), 140), left(coalesce(p_note, ''), 1000));
  -- The same answer whether or not the number belongs to an account.
  return jsonb_build_object('received', true);
end $$;
revoke all on function public.request_account_recovery(text, text, text, text) from public, anon;
grant execute on function public.request_account_recovery(text, text, text, text) to authenticated;

-- What a founder sees: each waiting request beside the accounts whose phone
-- number on record matches it.
create or replace function public.account_recovery_queue()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare out jsonb;
begin
  if not is_founder() then raise exception 'Founders only'; end if;
  select coalesce(jsonb_agg(row_to_json(t) order by t.created_at desc), '[]'::jsonb) into out from (
    select r.id, r.kind, r.claimed_phone, r.claimed_name, r.note, r.status, r.created_at,
           r.decided_at, r.decision_note,
           rp.email as requester_email, rp.full_name as requester_name,
           case when r.kind = 'vendor' then (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', v.id, 'name', v.business_name, 'owner', v.owner_name,
                      'phone', v.phone, 'email', v.email, 'status', v.status,
                      'since', v.created_at)), '[]'::jsonb)
               from vendors v where phone_key(v.phone) = phone_key(r.claimed_phone))
           else (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', a.id, 'name', a.full_name, 'owner', a.full_name,
                      'phone', a.phone, 'email', a.email, 'status', a.status,
                      'since', a.created_at)), '[]'::jsonb)
               from resellers a where phone_key(a.phone) = phone_key(r.claimed_phone))
           end as matches
      from account_recovery_requests r
      left join profiles rp on rp.id = r.requester
     where r.status = 'pending' or r.created_at > now() - interval '60 days'
  ) t;
  return out;
end $$;
revoke all on function public.account_recovery_queue() from public, anon;
grant execute on function public.account_recovery_queue() to authenticated;

create or replace function public.decide_account_recovery(
  p_request uuid, p_approve boolean, p_target uuid default null,
  p_called boolean default false, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r account_recovery_requests%rowtype; old_uid uuid; on_record text; mail text;
        hold_days int; hold_until timestamptz;
begin
  if not is_founder() then raise exception 'Founders only'; end if;
  select * into r from account_recovery_requests where id = p_request for update;
  if not found then raise exception 'No such request'; end if;
  if r.status <> 'pending' then raise exception 'That request has already been decided'; end if;

  if not p_approve then
    update account_recovery_requests
       set status = 'declined', decided_by = auth.uid(), decided_at = now(),
           decision_note = left(coalesce(p_note, ''), 1000)
     where id = r.id;
    perform log_audit('account.recovery_declined', 'account_recovery_requests', r.id, null,
      jsonb_build_object('kind', r.kind), left(coalesce(p_note, ''), 500));
    return jsonb_build_object('status', 'declined');
  end if;

  if not coalesce(p_called, false) then
    raise exception 'Ring the phone number on record first, and confirm that you did';
  end if;
  if length(trim(coalesce(p_note, ''))) < 10 then
    raise exception 'Write down who you spoke to and what they said';
  end if;
  if p_target is null then raise exception 'Choose the account to recover'; end if;
  if exists (select 1 from vendors where user_id = r.requester)
     or exists (select 1 from resellers where user_id = r.requester) then
    raise exception 'The new login already has a shop or affiliate account';
  end if;
  if (select role::text from profiles where id = r.requester) is distinct from 'customer' then
    raise exception 'The new login is not an ordinary customer login';
  end if;

  if r.kind = 'vendor' then
    select user_id, phone into old_uid, on_record from vendors where id = p_target for update;
  else
    select user_id, phone into old_uid, on_record from resellers where id = p_target for update;
  end if;
  if not found then raise exception 'No such account'; end if;
  if phone_key(on_record) is distinct from phone_key(r.claimed_phone) then
    raise exception 'The number on the request is not the number on that account';
  end if;
  if old_uid = r.requester then raise exception 'That login already owns this account'; end if;

  hold_days := greatest(coalesce((select (value #>> '{}')::int from settings where key = 'recovery_hold_days'), 7), 1);
  hold_until := now() + make_interval(days => hold_days);
  select email into mail from profiles where id = r.requester;

  if r.kind = 'vendor' then
    update vendors set user_id = r.requester, email = coalesce(mail, email), payout_hold_until = hold_until
     where id = p_target;
    update profiles set role = 'vendor' where id = r.requester and role = 'customer';
  else
    update resellers set user_id = r.requester, email = coalesce(mail, email), payout_hold_until = hold_until
     where id = p_target;
    update profiles set role = 'reseller' where id = r.requester and role = 'customer';
  end if;

  -- The old login keeps existing as an ordinary customer and no longer opens
  -- the shop. Staff roles are never touched from here.
  if old_uid is not null
     and not exists (select 1 from vendors where user_id = old_uid)
     and not exists (select 1 from resellers where user_id = old_uid) then
    update profiles set role = 'customer' where id = old_uid and role in ('vendor', 'reseller');
  end if;

  update account_recovery_requests
     set status = 'approved', matched_id = p_target, decided_by = auth.uid(), decided_at = now(),
         decision_note = left(trim(p_note), 1000)
   where id = r.id;
  perform log_audit('account.recovered', case when r.kind = 'vendor' then 'vendors' else 'resellers' end,
    p_target, jsonb_build_object('user_id', old_uid),
    jsonb_build_object('user_id', r.requester, 'payout_hold_until', hold_until),
    left(trim(p_note), 500));
  return jsonb_build_object('status', 'approved', 'payout_hold_until', hold_until);
end $$;
revoke all on function public.decide_account_recovery(uuid, boolean, uuid, boolean, text) from public, anon;
grant execute on function public.decide_account_recovery(uuid, boolean, uuid, boolean, text) to authenticated;

insert into public.settings (key, value, description)
values ('recovery_hold_days', '7', 'Days payouts stay paused on an account after it is moved to a new login')
on conflict (key) do nothing;

-- The pause itself. A trigger rather than a change to request_payout, so
-- whichever version of that function is live, the pause holds.
create or replace function public.payout_hold_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare until timestamptz;
begin
  if new.vendor_id is not null then
    select payout_hold_until into until from vendors where id = new.vendor_id;
  elsif new.reseller_id is not null then
    select payout_hold_until into until from resellers where id = new.reseller_id;
  end if;
  if until is not null and until > now() then
    raise exception 'Payouts on this account are paused until % because its login was changed. Your earnings are safe and nothing is lost.',
      to_char(until at time zone 'Africa/Lusaka', 'DD Mon YYYY');
  end if;
  return new;
end $$;
drop trigger if exists trg_payout_hold on public.payouts;
create trigger trg_payout_hold before insert on public.payouts
  for each row execute function public.payout_hold_guard();

-- =====================================================================
-- 4. Allowance for the small AI helpers (plain product names, lead messages)
-- =====================================================================
-- Each use costs a little money, so each signed-in person gets a fixed number
-- an hour and a day. Sellers may use the listing helper; only staff and
-- marketing may use the lead helper.

create table if not exists public.ai_assist_uses (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  task text not null check (task in ('listing','lead')),
  created_at timestamptz not null default now()
);
create index if not exists ai_assist_uses_user_idx on public.ai_assist_uses(user_id, created_at desc);
alter table public.ai_assist_uses enable row level security;
revoke all on public.ai_assist_uses from anon, authenticated;

create or replace function public.claim_ai_assist(p_task text) returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); staff boolean; per_hour int := 12; per_day int := 30;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  staff := is_staff() or can_market();
  if p_task = 'lead' then
    if not staff then raise exception 'Marketing permission required' using errcode = '42501'; end if;
  elsif p_task = 'listing' then
    if not (staff or exists (select 1 from vendors where user_id = uid and status = 'approved')) then
      raise exception 'Only sellers and staff can use this' using errcode = '42501';
    end if;
  else
    raise exception 'Unknown task';
  end if;
  perform pg_advisory_xact_lock(hashtext('assist:' || uid::text));
  if staff then per_hour := 40; per_day := 150; end if;
  if (select count(*) from ai_assist_uses where user_id = uid and created_at >= now() - interval '1 hour') >= per_hour
     or (select count(*) from ai_assist_uses where user_id = uid and created_at >= now() - interval '1 day') >= per_day then
    return false;
  end if;
  insert into ai_assist_uses (user_id, task) values (uid, p_task);
  return true;
end $$;
revoke all on function public.claim_ai_assist(text) from public, anon;
grant execute on function public.claim_ai_assist(text) to authenticated;

-- ============================================================
-- SECTION 21 of 58 — 20261111_delivery_fund_REVIEW.sql
-- ============================================================

-- The delivery fund.
--
-- Every vendor sale puts a small amount aside for delivery, on top of the
-- marketplace fee. Bigger sales put in more, up to a ceiling, so they pay for
-- the trips of the small ones. When no affiliate brought the sale, their unused
-- share goes into the fund as well. Trips are paid out of it, and delivery is
-- free to the customer.
--
-- What does NOT change:
--   · the seller receives exactly what they asked for;
--   · the marketplace fee and the affiliate's share are worked out as before;
--   · checkout, payouts and commissions are untouched.
--
-- The fund is an account kept in the books, not a separate bank account: the
-- money arrives with the order like any other, and this tracks how much of it
-- is set aside for delivery and how much has been spent.
--
-- Safe to run more than once.

-- Delivery becomes free the first time this runs, because that is what the
-- fund is for. Running it again leaves whatever you have set since.
do $$
begin
  if not exists (select 1 from public.settings where key = 'delivery_fund_pct') then
    update public.settings set value = 'true'::jsonb where key = 'delivery_included';
  end if;
end $$;

insert into public.settings (key, value, description) values
  ('delivery_fund_pct', '3', 'Share of what the seller asked that goes into the delivery fund on every vendor sale (%)'),
  ('delivery_fund_min', '8', 'Smallest delivery-fund amount per item (K)'),
  ('delivery_fund_max', '60', 'Largest delivery-fund amount per item (K). 0 means no ceiling.'),
  ('delivery_fund_takes_unclaimed', 'true', 'When no affiliate brought the sale, their share goes into the delivery fund')
on conflict (key) do nothing;

-- What one unit puts into the fund, given what the seller asked for it.
create or replace function public.delivery_fund_for(p_take numeric) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when coalesce(p_take, 0) <= 0 or coalesce(setting_num('delivery_fund_pct'), 0) <= 0 then 0
    else round(
      least(
        greatest(p_take * setting_num('delivery_fund_pct') / 100, coalesce(setting_num('delivery_fund_min'), 0)),
        case when coalesce(setting_num('delivery_fund_max'), 0) > 0
             then greatest(setting_num('delivery_fund_max'), coalesce(setting_num('delivery_fund_min'), 0))
             else 1e12 end
      ), 2)
  end;
$$;
grant execute on function public.delivery_fund_for(numeric) to anon, authenticated;

-- The shelf price: the seller's amount grossed up for the marketplace fee and
-- the affiliate's room exactly as before, plus the fund amount, rounded up.
-- The fund is added after the percentages, so no percentage is charged on it.
create or replace function public.shelf_price(p_take numeric, p_fee_pct numeric default null, p_allowance_pct numeric default null)
returns numeric language sql stable set search_path = public as $$
  select case
    when coalesce(p_take, 0) <= 0 then 0
    else (
      select greatest(ceil(((p_take / nullif(1 - kept, 0)) + delivery_fund_for(p_take)) / step) * step, p_take)
      from (select
              least(greatest((coalesce(p_fee_pct, setting_num('marketplace_fee_pct'))
                            + coalesce(p_allowance_pct, setting_num('commission_allowance_pct'))) / 100.0, 0), 0.9) as kept,
              greatest(coalesce(setting_num('price_rounding'), 1), 0.01) as step) s
    )
  end;
$$;
grant execute on function public.shelf_price(numeric, numeric, numeric) to anon, authenticated;

-- Reprice every vendor product by the new rule. The trigger that keeps shelf
-- prices in step does the work; setting the seller's amount to itself wakes it.
update public.products set vendor_price = vendor_price
 where owner_type = 'vendor' and vendor_id is not null and vendor_price > 0;

-- What a seller sees as they type their price.
create or replace function public.price_preview(p_take numeric, p_vendor uuid default null) returns jsonb
language sql stable security definer set search_path = public as $$
  with v as (select coalesce(p_vendor, my_vendor_id()) as id),
       t as (select vendor_terms((select id from v)) as j),
       s as (select
          shelf_price(p_take, ((select j from t)->>'fee_pct')::numeric, ((select j from t)->>'allowance_pct')::numeric) as shelf,
          ((select j from t)->>'fee_pct')::numeric as fee_pct,
          ((select j from t)->>'allowance_pct')::numeric as allow_pct,
          ((select j from t)->>'delivery_fee')::numeric as delivery,
          delivery_fund_for(p_take) as fund)
  select jsonb_build_object(
    'take_requested', round(coalesce(p_take, 0), 2),
    'shelf', round(s.shelf, 2),
    'fee_pct', s.fee_pct,
    'allowance_pct', s.allow_pct,
    'vendor_receives', round(coalesce(p_take, 0), 2),
    'margin_total', round(s.shelf - coalesce(p_take, 0), 2),
    'delivery_fund', round(s.fund, 2),
    'marketplace_share', round(s.shelf - coalesce(p_take, 0) - s.fund, 2),
    'free_delivery', setting_text('delivery_included') = 'true',
    'affiliate_if_referred', round(s.shelf * s.allow_pct / 100, 2),
    'marketplace_if_referred', round(s.shelf - coalesce(p_take, 0) - s.fund - s.shelf * s.allow_pct / 100, 2),
    'marketplace_if_not', round(s.shelf - coalesce(p_take, 0) - s.fund
                                - case when setting_text('delivery_fund_takes_unclaimed') = 'true'
                                       then s.shelf * s.allow_pct / 100 else 0 end, 2),
    'delivery_fee', s.delivery,
    'below_minimum', (s.shelf - coalesce(p_take, 0) - s.fund - s.shelf * s.allow_pct / 100) < setting_num('min_margin_kwacha'))
  from s;
$$;
grant execute on function public.price_preview(numeric, uuid) to authenticated;

-- What each order line put into the fund, frozen when the order is placed so
-- a later change of percentage does not rewrite history.
alter table public.order_items add column if not exists delivery_fund numeric not null default 0;

create or replace function public.order_item_delivery_fund() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.vendor_id is not null and coalesce(new.vendor_take, 0) > 0 then
    -- Never more than the line actually carries above the seller's amount,
    -- so a product priced before the fund existed cannot overstate it.
    new.delivery_fund := round(
      least(delivery_fund_for(new.vendor_take), greatest(coalesce(new.unit_price, 0) - new.vendor_take, 0))
      * coalesce(new.quantity, 1), 2);
  end if;
  return new;
end $$;
drop trigger if exists trg_order_item_delivery_fund on public.order_items;
-- Named to run after any other before-insert trigger that fills vendor_take.
create trigger trg_order_item_delivery_fund before insert on public.order_items
  for each row execute function public.order_item_delivery_fund();

-- Money put into or taken out of the fund by hand: topping it up, or moving
-- a surplus out. Each needs a reason, and only a founder can do it.
create table if not exists public.delivery_fund_adjustments (
  id uuid primary key default gen_random_uuid(),
  amount numeric not null check (amount <> 0),
  note text not null check (length(note) between 3 and 500),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.delivery_fund_adjustments enable row level security;
revoke all on public.delivery_fund_adjustments from anon, authenticated;

create or replace function public.delivery_fund_adjust(p_amount numeric, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  if not is_founder() then raise exception 'Founders only'; end if;
  if coalesce(p_amount, 0) = 0 then raise exception 'Enter an amount'; end if;
  if length(trim(coalesce(p_note, ''))) < 3 then raise exception 'Say why'; end if;
  insert into delivery_fund_adjustments (amount, note, created_by)
  values (round(p_amount, 2), left(trim(p_note), 500), auth.uid()) returning id into new_id;
  perform log_audit('delivery_fund.adjust', 'delivery_fund_adjustments', new_id, null,
    jsonb_build_object('amount', round(p_amount, 2)), left(trim(p_note), 500));
end $$;
revoke all on function public.delivery_fund_adjust(numeric, text) from public, anon;
grant execute on function public.delivery_fund_adjust(numeric, text) to authenticated;

-- The fund's account for a period, and its balance since the start.
--
-- In:  the fund amount on every line of a completed order, plus, when no
--      affiliate earned on the order, the affiliate room in its prices.
-- Out: what was recorded as paid for each delivery (rider plus fuel). A
--      delivered order with nothing recorded is counted at the "what a
--      delivery really costs you" setting and shown separately, so the
--      balance is never flattered by a missing figure.
create or replace function public.delivery_fund_summary(p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  d_from date := coalesce(p_from, date_trunc('month', lusaka_date(now()))::date);
  d_to date := coalesce(p_to, lusaka_date(now()));
  take_unclaimed boolean := setting_text('delivery_fund_takes_unclaimed') = 'true';
  assumed numeric := coalesce(setting_num('assumed_delivery_cost'), 0);
  period jsonb; ever jsonb;
begin
  if not is_staff() then raise exception 'Staff only'; end if;

  with done as (
    select o.id, o.collection, lusaka_date(o.completed_at) as day
      from orders o
     where o.status = 'completed' and o.completed_at is not null
  ),
  spent as (
    -- A trip that was paid for counts even if the order later fell through.
    select o.id, lusaka_date(coalesce(d.delivered_at, o.completed_at, o.created_at)) as day,
           (d.delivery_cost + d.fuel_cost) as cost
      from deliveries d join orders o on o.id = d.order_id
     where d.delivery_cost + d.fuel_cost > 0
  ),
  unpriced as (
    select dn.id, dn.day from done dn
     where not dn.collection
       and not exists (select 1 from spent s where s.id = dn.id)
  ),
  ins as (
    select dn.day,
           coalesce(sum(oi.delivery_fund), 0) as from_sales,
           coalesce(sum(case
             when take_unclaimed and coalesce(oi.vendor_take, 0) > 0
                  and not exists (select 1 from commissions c where c.order_id = dn.id and c.status not in ('rejected', 'reversed'))
             then round(oi.unit_price * oi.quantity * coalesce((vendor_terms(oi.vendor_id)->>'allowance_pct')::numeric, 0) / 100, 2)
             else 0 end), 0) as from_unclaimed
      from done dn join order_items oi on oi.order_id = dn.id
     group by dn.day
  ),
  agg as (
    select
      (select coalesce(sum(from_sales), 0) from ins where day between d_from and d_to) as p_sales,
      (select coalesce(sum(from_unclaimed), 0) from ins where day between d_from and d_to) as p_unclaimed,
      (select coalesce(sum(cost), 0) from spent where day between d_from and d_to) as p_trips,
      (select count(*) from spent where day between d_from and d_to) as p_trip_count,
      (select count(*) from unpriced where day between d_from and d_to) as p_unpriced,
      (select coalesce(sum(amount), 0) from delivery_fund_adjustments where lusaka_date(created_at) between d_from and d_to) as p_adjust,
      (select count(*) from done where day between d_from and d_to) as p_orders,
      (select count(*) from done where day between d_from and d_to and not collection) as p_delivered,
      (select coalesce(sum(from_sales + from_unclaimed), 0) from ins) as e_in,
      (select coalesce(sum(cost), 0) from spent) as e_out,
      (select count(*) from unpriced) as e_unpriced,
      (select coalesce(sum(amount), 0) from delivery_fund_adjustments) as e_adjust
  )
  select jsonb_build_object(
      'from', d_from, 'to', d_to,
      'in_sales', round(p_sales, 2),
      'in_unclaimed', round(p_unclaimed, 2),
      'adjustments', round(p_adjust, 2),
      'out_trips', round(p_trips, 2),
      'trips_recorded', p_trip_count,
      'trips_unrecorded', p_unpriced,
      'unrecorded_estimate', round(p_unpriced * assumed, 2),
      'orders_completed', p_orders,
      'orders_delivered', p_delivered,
      'net', round(p_sales + p_unclaimed + p_adjust - p_trips - p_unpriced * assumed, 2),
      'avg_in_per_delivery', case when p_delivered > 0 then round((p_sales + p_unclaimed) / p_delivered, 2) end,
      'avg_cost_per_trip', case when p_trip_count > 0 then round(p_trips / p_trip_count, 2) end),
    jsonb_build_object(
      'balance', round(e_in + e_adjust - e_out - e_unpriced * assumed, 2),
      'unrecorded', e_unpriced)
    into period, ever
    from agg;

  return period || jsonb_build_object('all_time', ever, 'settings', jsonb_build_object(
    'pct', setting_num('delivery_fund_pct'), 'min', setting_num('delivery_fund_min'),
    'max', setting_num('delivery_fund_max'), 'takes_unclaimed', take_unclaimed,
    'free_delivery', setting_text('delivery_included') = 'true', 'assumed_cost', assumed));
end $$;
revoke all on function public.delivery_fund_summary(date, date) from public, anon;
grant execute on function public.delivery_fund_summary(date, date) to authenticated;

-- ============================================================
-- SECTION 22 of 58 — 20261112_storefront_delivery_message_REVIEW.sql
-- ============================================================

-- ZaMarket storefront: an optional, editable delivery sentence.
-- Run ONCE (idempotent) on existing Supabase projects before deploying the frontend.
-- No changes to prices, delivery charges, payment handling or order workflow.
-- If blank, the banner displays no delivery claim.

alter table public.vendors
  add column if not exists store_delivery_message text;

-- Do not force a default: the seller must opt in to an accurate message.
-- Constrain the displayed length for new and edited records.
do $$ begin
  if not exists (
    select 1 from pg_constraint where conname = 'vendors_store_delivery_message_length'
      and conrelid = 'public.vendors'::regclass
  ) then
    alter table public.vendors add constraint vendors_store_delivery_message_length
      check (char_length(store_delivery_message) <= 140) not valid;
  end if;
end $$;

-- Append the new column at the END of the view to preserve existing column order.
-- PostgreSQL CREATE OR REPLACE VIEW retains dependencies and grants.
create or replace view public.public_vendors as
select v.id, v.business_name, v.category, v.description,
       split_part(coalesce(v.location, ''), ',', 1) as town,
       v.slug, v.logo_url, v.cover_url, v.tagline, v.about,
       v.opening_hours, v.highlights, v.trust_level, v.theme,
       (select round(avg(r.vendor_rating), 1) from public.reviews r
        where r.vendor_id = v.id and r.approved) as rating,
       (select count(*) from public.reviews r
        where r.vendor_id = v.id and r.approved) as review_count,
       (select count(*) from public.products p
        where p.vendor_id = v.id and p.status = 'published') as product_count,
       v.store_delivery_message
from public.vendors v where v.status = 'approved';

-- The public view runs with the caller's permissions, not owner privileges.
alter view public.public_vendors set (security_invoker = on);
grant select (store_delivery_message) on public.vendors to anon, authenticated;
grant select on public.public_vendors to anon, authenticated;

-- ============================================================
-- SECTION 23 of 58 — 20261112_academy_code_REVIEW.sql
-- ============================================================

-- Each affiliate's access code for Al-Halaqa, the academy where affiliates
-- are trained. Staff create the affiliate's academy account in Al-Halaqa,
-- then save the code here; the affiliate sees it on their Academy page
-- beside the link.
--
-- Who can see it: the affiliate themselves and staff (the existing
-- read_reseller policy). Who can change it: staff only (staff_reseller).
-- Safe to run more than once.

alter table public.resellers add column if not exists academy_code text
  check (academy_code is null or length(academy_code) between 1 and 60);

-- An applicant writes their own row once, when applying. They must not be
-- able to fill in an academy code then: only staff hand those out.
create or replace function public.resellers_academy_code_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not is_staff() then
    if tg_op = 'INSERT' then
      new.academy_code := null;
    elsif new.academy_code is distinct from old.academy_code then
      new.academy_code := old.academy_code;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_resellers_academy_code on public.resellers;
create trigger trg_resellers_academy_code before insert or update on public.resellers
  for each row execute function public.resellers_academy_code_guard();

-- ============================================================
-- SECTION 24 of 58 — 20261114_vehicle_affiliate_deals_REVIEW.sql
-- ============================================================

-- Vehicle buyers and the affiliate who brought them.
--
-- 1. my_vehicle_deals(): an approved affiliate sees the vehicle buyers credited
--    to them: which vehicle, the buyer's first name, where the deal stands, and
--    once it is sold, what they earned and whether it has been paid. The
--    buyer's phone is never shown here (only its last three digits), and no
--    seller terms (fee percentages) are returned.
-- 2. set_deal_affiliate(): staff credit an affiliate to a buyer who reached us
--    another way (a WhatsApp message, a phone call), or correct the credit.
--    Only before the sale is recorded; every change is written to the deal's
--    history and the audit log.
--
-- Safe to run more than once.

create or replace function public.my_vehicle_deals()
returns table(deal_number int, vehicle text, vehicle_slug text, buyer text, phone_end text, status text,
              created_at timestamptz, closed_at timestamptz, final_price numeric, reward numeric, reward_status text)
language sql stable security definer set search_path = public as $$
  select d.deal_number, p.name, p.slug,
         split_part(trim(d.customer_name), ' ', 1),
         right(regexp_replace(d.customer_phone, '\D', '', 'g'), 3),
         d.status, d.created_at, d.closed_at,
         case when d.status = 'closed' then d.final_price end,
         case when d.status = 'closed' then d.reseller_amount end,
         (select c.status::text from commissions c where c.deal_id = d.id and c.reseller_id = d.reseller_id order by c.created_at desc limit 1)
  from deals d
  join products p on p.id = d.product_id
  join resellers r on r.id = d.reseller_id
  where r.user_id = auth.uid() and r.status = 'approved'
  order by d.created_at desc
  limit 200;
$$;
revoke all on function public.my_vehicle_deals() from public, anon;
grant execute on function public.my_vehicle_deals() to authenticated;

create or replace function public.set_deal_affiliate(p_deal uuid, p_code text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare d deals%rowtype; rs resellers%rowtype; v_old text;
begin
  if not is_staff() then raise exception 'Only the ZaMarket team can change who brought a buyer'; end if;
  select * into d from deals where id = p_deal for update;
  if not found then raise exception 'Deal not found'; end if;
  if d.status = 'closed' then raise exception 'This sale is already recorded. The affiliate can no longer be changed.'; end if;
  select code into v_old from resellers where id = d.reseller_id;

  if coalesce(trim(p_code), '') = '' then
    update deals set reseller_id = null, source = 'organic', updated_at = now() where id = p_deal;
    insert into deal_events (deal_id, kind, party, note, user_id)
      values (p_deal, 'note', 'marketplace', 'Affiliate removed' || coalesce(' (was ' || v_old || ')', '') || coalesce('. ' || nullif(trim(p_note), ''), ''), auth.uid());
  else
    select * into rs from resellers where code = lower(trim(p_code)) and status = 'approved';
    if not found then raise exception 'No approved affiliate has the code %', p_code; end if;
    if norm_phone(rs.phone) = norm_phone(d.customer_phone) then raise exception 'An affiliate cannot be credited for buying themselves'; end if;
    update deals set reseller_id = rs.id, source = 'reseller:' || rs.code, updated_at = now() where id = p_deal;
    insert into deal_events (deal_id, kind, party, note, user_id)
      values (p_deal, 'note', 'marketplace', 'Buyer credited to ' || rs.full_name || ' (' || rs.code || ')' || coalesce(', was ' || v_old, '') || coalesce('. ' || nullif(trim(p_note), ''), ''), auth.uid());
  end if;
  perform log_audit('deal.affiliate', 'deals', p_deal, jsonb_build_object('code', v_old), jsonb_build_object('code', nullif(lower(trim(p_code)), '')), p_note);
end $$;
revoke all on function public.set_deal_affiliate(uuid, text, text) from public, anon;
grant execute on function public.set_deal_affiliate(uuid, text, text) to authenticated;

-- ============================================================
-- SECTION 25 of 58 — 20261115_lunch_plans_REVIEW.sql
-- ============================================================

-- Lunch plans: scheduled homemade lunches delivered to workplaces.
--
-- How it fits ZaMarket (nothing existing changes):
-- * Each dish is an ordinary made-to-order product of the seller, with its
--   cooking days (order_days), a day's notice (lead_time_days) and a daily
--   limit (daily_limit). place_order already enforces all three.
-- * A lunch deal (meal_deals) gathers the dishes, the cook's story and proof
--   photos, the delivery windows and the order cut-off.
-- * A weekly or team plan is one ordinary order per lunch day, linked by
--   meal_plans. Each day is delivered, paid and refunded on its own, so an
--   affiliate's commission for a lunch is earned the day it is delivered,
--   through the existing commission rules (capped at the room in the price).
-- * The affiliate rate for a deal's dishes is set by staff when publishing,
--   never above the commission allowance built into the price.
--
-- Safe to run more than once.

create table if not exists public.meal_deals (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.vendors(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9-]{3,80}$'),
  title text not null check (length(title) between 3 and 90),
  tagline text check (tagline is null or length(tagline) <= 160),
  about_cook text check (about_cook is null or length(about_cook) <= 1500),
  in_the_box text check (in_the_box is null or length(in_the_box) <= 600),
  cover_url text,
  proof_images text[] not null default '{}',
  dishes jsonb not null default '[]'::jsonb,          -- [{ product_id, kind: 'box' | 'tray', serves }]
  delivery_windows text[] not null default array['11:30–12:00', '12:00–12:30', '12:30–13:00'],
  delivery_area text check (delivery_area is null or length(delivery_area) <= 300),
  cutoff_hour int not null default 18 check (cutoff_hour between 6 and 23),
  guarantee boolean not null default true,
  affiliate_pct numeric check (affiliate_pct is null or (affiliate_pct >= 0 and affiliate_pct <= 50)),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'published', 'suspended', 'rejected')),
  rejection_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists meal_deals_vendor_idx on public.meal_deals(vendor_id);
alter table public.meal_deals enable row level security;

drop policy if exists meal_deals_public_read on public.meal_deals;
create policy meal_deals_public_read on public.meal_deals for select using (status = 'published' or is_staff() or vendor_id = my_vendor_id());
drop policy if exists meal_deals_vendor_insert on public.meal_deals;
create policy meal_deals_vendor_insert on public.meal_deals for insert with check (is_staff() or (vendor_id = my_vendor_id() and status in ('draft', 'submitted')));
drop policy if exists meal_deals_vendor_update on public.meal_deals;
create policy meal_deals_vendor_update on public.meal_deals for update using (is_staff() or vendor_id = my_vendor_id())
  with check (is_staff() or (vendor_id = my_vendor_id() and status in ('draft', 'submitted')));
drop policy if exists meal_deals_staff_delete on public.meal_deals;
create policy meal_deals_staff_delete on public.meal_deals for delete using (is_staff());

-- Shoppers never see the affiliate rate or the review note.
revoke select on public.meal_deals from anon;
grant select (id, vendor_id, slug, title, tagline, about_cook, in_the_box, cover_url, proof_images, dishes, delivery_windows, delivery_area, cutoff_hour, guarantee, status, created_at, updated_at)
  on public.meal_deals to anon;
-- Signed-in people see the same, plus the review note on their own deal.
-- The affiliate rate is read through meal_deal_affiliate_rate() only.
revoke select on public.meal_deals from authenticated;
grant select (id, vendor_id, slug, title, tagline, about_cook, in_the_box, cover_url, proof_images, dishes, delivery_windows, delivery_area, cutoff_hour, guarantee, status, rejection_reason, created_at, updated_at)
  on public.meal_deals to authenticated;
grant insert, update, delete on public.meal_deals to authenticated;

-- A seller cannot set their own affiliate rate or publish themselves.
create or replace function public.meal_deals_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if not is_staff() then
    if tg_op = 'INSERT' then
      new.affiliate_pct := null; new.rejection_reason := null;
    else
      new.affiliate_pct := old.affiliate_pct;
      if old.status in ('published', 'suspended') and new.status = 'submitted' then new.rejection_reason := null; end if;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_meal_deals_guard on public.meal_deals;
create trigger trg_meal_deals_guard before insert or update on public.meal_deals for each row execute function public.meal_deals_guard();

create table if not exists public.meal_plans (
  id uuid primary key default gen_random_uuid(),
  plan_number serial,
  deal_id uuid not null references public.meal_deals(id),
  vendor_id uuid not null references public.vendors(id),
  kind text not null check (kind in ('trial', 'week', 'team')),
  customer_name text not null,
  customer_phone text not null,
  workplace text not null,
  delivery_window text not null,
  lunches int not null,
  total numeric not null,
  referral_code text,
  status text not null default 'awaiting_payment' check (status in ('awaiting_payment', 'paid', 'cancelled')),
  created_at timestamptz not null default now()
);
alter table public.meal_plans enable row level security;
drop policy if exists meal_plans_read on public.meal_plans;
-- Staff only: it holds the customer's phone. The kitchen sees first names through meal_kitchen().
create policy meal_plans_read on public.meal_plans for select using (is_staff());
grant select on public.meal_plans to authenticated;

alter table public.orders add column if not exists meal_plan_id uuid references public.meal_plans(id);
create index if not exists orders_meal_plan_idx on public.orders(meal_plan_id) where meal_plan_id is not null;

-- Real places left per dish per day, for the deal page. Counts only, no names.
create or replace function public.meal_availability(p_deal uuid, p_from date default null, p_days int default 14)
returns table(product_id uuid, day date, day_limit int, booked int)
language sql stable security definer set search_path = public as $$
  with d as (select * from meal_deals where id = p_deal and (status = 'published' or is_staff() or vendor_id = my_vendor_id())),
  ids as (select (x->>'product_id')::uuid as pid from d, jsonb_array_elements(d.dishes) x),
  days as (select generate_series(coalesce(p_from, lusaka_date(now())), coalesce(p_from, lusaka_date(now())) + greatest(1, least(p_days, 31)), interval '1 day')::date as day)
  select p.id, days.day, p.daily_limit,
         coalesce((select sum(i.quantity) from order_items i join orders o on o.id = i.order_id
                   where i.product_id = p.id and o.needed_by = days.day
                     and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')), 0)::int
  from products p join ids on ids.pid = p.id cross join days
  where p.status = 'published'
    and (p.order_days is null or array_length(p.order_days, 1) is null or extract(dow from days.day)::int = any(p.order_days));
$$;
grant execute on function public.meal_availability(uuid, date, int) to anon, authenticated;

-- Book a trial lunch, a week or a team order. One order per day, all or
-- nothing: if any day is full or past its cut-off, nothing is booked.
-- payload: { deal_id, kind, window, workplace: { company, area, address, instructions },
--            customer: { full_name, phone }, days: [{ date, items: [{ product_id, quantity }] }],
--            referral_code, campaign_code, invite_code, store_ref }
create or replace function public.place_meal_plan(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d meal_deals%rowtype;
  plan meal_plans%rowtype;
  day jsonb; it jsonb;
  v_date date; v_today date := lusaka_date(now());
  v_hour int := extract(hour from (now() at time zone 'Africa/Lusaka'))::int;
  v_kind text := coalesce(payload->>'kind', 'week');
  v_window text := payload->>'window';
  w jsonb := coalesce(payload->'workplace', '{}'::jsonb);
  c jsonb := coalesce(payload->'customer', '{}'::jsonb);
  v_workplace text;
  r jsonb; v_total numeric := 0; v_lunches int := 0; v_days int := 0;
  v_district int; v_province int;
  v_ids uuid[];
begin
  select * into d from meal_deals where id = (payload->>'deal_id')::uuid and status = 'published';
  if not found then raise exception 'This lunch deal is not available right now'; end if;
  if v_kind not in ('trial', 'week', 'team') then raise exception 'Please choose a trial lunch, a week or a team order'; end if;
  if coalesce(v_window, '') = '' or not (v_window = any(d.delivery_windows)) then raise exception 'Please choose a delivery time'; end if;
  if coalesce(trim(w->>'company'), '') = '' or coalesce(trim(w->>'address'), '') = '' then raise exception 'Please enter your workplace and where to deliver'; end if;
  if jsonb_array_length(coalesce(payload->'days', '[]'::jsonb)) = 0 then raise exception 'Please choose at least one lunch day'; end if;
  if v_kind = 'trial' and jsonb_array_length(payload->'days') > 1 then raise exception 'A trial is one lunch on one day'; end if;
  if jsonb_array_length(payload->'days') > 14 then raise exception 'Please book at most two weeks at a time'; end if;
  select array_agg((x->>'product_id')::uuid) into v_ids from jsonb_array_elements(d.dishes) x;
  select id, province_id into v_district, v_province from districts where name ilike 'Lusaka' and is_local_zone limit 1;
  v_workplace := trim(w->>'company') || coalesce(', ' || nullif(trim(w->>'address'), ''), '');

  insert into meal_plans (deal_id, vendor_id, kind, customer_name, customer_phone, workplace, delivery_window, lunches, total, referral_code)
  values (d.id, d.vendor_id, v_kind, trim(c->>'full_name'), norm_phone(c->>'phone'), v_workplace, v_window, 0, 0, nullif(lower(payload->>'referral_code'), ''))
  returning * into plan;

  for day in select * from jsonb_array_elements(payload->'days') loop
    v_date := (day->>'date')::date;
    if v_date <= v_today then raise exception 'Lunches are ordered at least a day ahead. % is too soon.', to_char(v_date, 'Dy DD Mon'); end if;
    if v_date = v_today + 1 and v_hour >= d.cutoff_hour then
      raise exception 'Orders for tomorrow close at %:00. Please choose % or later.', d.cutoff_hour, to_char(v_today + 2, 'Dy DD Mon');
    end if;
    if jsonb_array_length(coalesce(day->'items', '[]'::jsonb)) = 0 then raise exception 'Please choose a dish for %', to_char(v_date, 'Dy DD Mon'); end if;
    for it in select * from jsonb_array_elements(day->'items') loop
      if not ((it->>'product_id')::uuid = any(v_ids)) then raise exception 'That dish is not part of this lunch deal'; end if;
      if v_kind = 'trial' and coalesce((it->>'quantity')::int, 1) > 1 then raise exception 'A trial is one lunch'; end if;
      v_lunches := v_lunches + greatest(1, coalesce((it->>'quantity')::int, 1));
    end loop;

    r := place_order(jsonb_build_object(
      'customer', jsonb_build_object('full_name', c->>'full_name', 'phone', c->>'phone', 'email', c->>'email',
                                     'province_id', v_province, 'district_id', v_district,
                                     'area', w->>'area', 'address', v_workplace,
                                     'instructions', concat_ws(' · ', 'Lunch delivery ' || v_window, nullif(trim(w->>'instructions'), ''))),
      'items', (select jsonb_agg(jsonb_build_object('product_id', x->>'product_id', 'quantity', greatest(1, coalesce((x->>'quantity')::int, 1)),
                                                    'choices', jsonb_build_object('Delivery', v_window))) from jsonb_array_elements(day->'items') x),
      'needed_by', v_date,
      'notes', 'Lunch plan LP' || plan.plan_number || ' · ' || v_window,
      'referral_code', payload->>'referral_code', 'campaign_code', payload->>'campaign_code',
      'invite_code', payload->>'invite_code', 'store_ref', payload->>'store_ref', 'source', payload->>'source'));
    update orders set meal_plan_id = plan.id where id = (r->>'order_id')::uuid;
    v_total := v_total + (r->>'total')::numeric;
    v_days := v_days + 1;
  end loop;

  update meal_plans set lunches = v_lunches, total = v_total where id = plan.id;
  perform log_audit('meal_plan.placed', 'meal_plans', plan.id, null, jsonb_build_object('total', v_total, 'days', v_days, 'lunches', v_lunches, 'kind', v_kind));
  return jsonb_build_object('plan_id', plan.id, 'reference', 'LP' || plan.plan_number, 'total', v_total, 'days', v_days, 'lunches', v_lunches);
end $$;
revoke all on function public.place_meal_plan(jsonb) from public;
grant execute on function public.place_meal_plan(jsonb) to anon, authenticated;

-- The whole plan is paid upfront: staff record one mobile-money payment and
-- every day's order is marked paid.
create or replace function public.confirm_meal_plan_payment(p_plan uuid, p_method text, p_reference text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  if not exists (select 1 from meal_plans where id = p_plan and status = 'awaiting_payment') then raise exception 'This plan is not waiting for payment'; end if;
  for o in select id, total, status from orders where meal_plan_id = p_plan and payment_status not in ('paid', 'refunded') and status not in ('cancelled', 'fraud_review') loop
    -- The customer was called and paid: the order is confirmed, then paid.
    if o.status = 'pending' and order_transition_allowed('pending', 'confirmed') then
      perform set_order_status(o.id, 'confirmed', 'Lunch plan confirmed with the customer');
    end if;
    perform record_payment(o.id, p_method, o.total, p_reference);
  end loop;
  update meal_plans set status = 'paid' where id = p_plan;
  perform log_audit('meal_plan.paid', 'meal_plans', p_plan, null, jsonb_build_object('method', p_method, 'reference', p_reference));
end $$;
revoke all on function public.confirm_meal_plan_payment(uuid, text, text) from public, anon;
grant execute on function public.confirm_meal_plan_payment(uuid, text, text) to authenticated;

-- Publish, hold or send back a lunch deal. Publishing sets the affiliate
-- rate on the deal's dishes, never above the commission room in the price.
create or replace function public.set_meal_deal_status(p_deal uuid, p_status text, p_affiliate_pct numeric default null, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare d meal_deals%rowtype; v_cap numeric; v_pct numeric;
begin
  if not is_staff() then raise exception 'Only the ZaMarket team can do this'; end if;
  select * into d from meal_deals where id = p_deal for update;
  if not found then raise exception 'Lunch deal not found'; end if;
  if p_status not in ('published', 'suspended', 'rejected', 'draft') then raise exception 'Unknown status'; end if;
  if p_status in ('suspended', 'rejected') and coalesce(trim(p_reason), '') = '' then raise exception 'Please give a reason. The seller sees it.'; end if;
  v_cap := coalesce((select commission_allowance_override from vendors where id = d.vendor_id), setting_num('commission_allowance_pct'));
  v_pct := coalesce(p_affiliate_pct, d.affiliate_pct, setting_num('default_commission_pct'));
  if v_pct > v_cap then raise exception 'The affiliate rate can be at most % percent, the room built into the price', v_cap; end if;
  if p_status = 'published' then
    if jsonb_array_length(d.dishes) = 0 then raise exception 'Add at least one dish first'; end if;
    update products set commission_type = 'pct', commission_value = v_pct
     where id in (select (x->>'product_id')::uuid from jsonb_array_elements(d.dishes) x) and vendor_id = d.vendor_id;
  end if;
  update meal_deals set status = p_status, affiliate_pct = v_pct,
         rejection_reason = case when p_status in ('suspended', 'rejected') then trim(p_reason) else null end
   where id = p_deal;
  perform log_audit('meal_deal.' || p_status, 'meal_deals', p_deal, jsonb_build_object('status', d.status), jsonb_build_object('status', p_status, 'affiliate_pct', v_pct), p_reason);
end $$;
revoke all on function public.set_meal_deal_status(uuid, text, numeric, text) from public, anon;
grant execute on function public.set_meal_deal_status(uuid, text, numeric, text) to authenticated;

-- What an affiliate earns per lunch on a deal (approved affiliates and staff only).
create or replace function public.meal_deal_affiliate_rate(p_deal uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select case when is_staff() or exists (select 1 from resellers where user_id = auth.uid() and status = 'approved')
              then (select affiliate_pct from meal_deals where id = p_deal and status = 'published') end;
$$;
revoke all on function public.meal_deal_affiliate_rate(uuid) from public, anon;
grant execute on function public.meal_deal_affiliate_rate(uuid) to authenticated;

-- The kitchen's day: how many of each dish, and the drop-offs by delivery time.
create or replace function public.meal_kitchen(p_date date, p_vendor uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v uuid := coalesce(p_vendor, my_vendor_id());
begin
  if v is null or not (is_staff() or v = my_vendor_id()) then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'date', p_date,
    'dishes', coalesce((
      select jsonb_agg(jsonb_build_object('name', name, 'quantity', qty) order by qty desc) from (
        select p.name, sum(i.quantity)::int as qty
        from order_items i join orders o on o.id = i.order_id join products p on p.id = i.product_id
        where o.meal_plan_id is not null and o.needed_by = p_date and i.vendor_id = v
          and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')
        group by p.name) t), '[]'::jsonb),
    'drops', coalesce((
      select jsonb_agg(jsonb_build_object(
        'order_number', o.order_number, 'plan', 'LP' || mp.plan_number, 'name', split_part(mp.customer_name, ' ', 1),
        'workplace', mp.workplace, 'window', mp.delivery_window, 'paid', o.payment_status = 'paid', 'status', o.status,
        'items', (select string_agg(i2.quantity || ' × ' || p2.name, ', ') from order_items i2 join products p2 on p2.id = i2.product_id where i2.order_id = o.id))
        order by mp.delivery_window, mp.workplace)
      from orders o join meal_plans mp on mp.id = o.meal_plan_id
      where o.needed_by = p_date and mp.vendor_id = v and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')), '[]'::jsonb));
end $$;
revoke all on function public.meal_kitchen(date, uuid) from public, anon;
grant execute on function public.meal_kitchen(date, uuid) to authenticated;


-- ============================================================
-- SECTION 26 of 58 — 20261116_traffic_tracking_REVIEW.sql
-- ============================================================
-- 26. Traffic and vehicle interest: who visits, what they look at, what they tap.
--
-- First-party and anonymous. A visitor is a random id kept in their own
-- browser; no name, no phone, no IP address is stored. Only staff can read it.
-- Anyone (signed in or not) can add an event, through one function that
-- checks every field and ignores repeats, so the table cannot be flooded
-- with junk from one browser.

create table if not exists public.traffic_events (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  kind        text not null check (kind in ('visit', 'view', 'whatsapp', 'call', 'enquiry', 'share')),
  path        text,
  product_id  uuid references public.products(id) on delete set null,
  visitor     text not null,
  ref_code    text,
  channel     text,
  from_site   text
);
create index if not exists traffic_events_time on public.traffic_events (created_at desc);
create index if not exists traffic_events_product on public.traffic_events (product_id, created_at desc) where product_id is not null;

alter table public.traffic_events enable row level security;
revoke all on public.traffic_events from anon, authenticated;
drop policy if exists traffic_staff_read on public.traffic_events;
create policy traffic_staff_read on public.traffic_events for select using (public.is_staff());
grant select on public.traffic_events to authenticated;

create or replace function public.track_event(
  p_kind text, p_path text default null, p_product uuid default null, p_visitor text default null,
  p_ref text default null, p_channel text default null, p_from text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v text := left(regexp_replace(coalesce(p_visitor, ''), '[^a-zA-Z0-9-]', '', 'g'), 40);
  k text := lower(coalesce(p_kind, ''));
  pth text := left(regexp_replace(coalesce(p_path, ''), '[?#].*$', ''), 200);
  pid uuid := null;
begin
  if k not in ('visit', 'view', 'whatsapp', 'call', 'enquiry', 'share') or length(v) < 8 then return; end if;
  -- Only published products count, so nothing hidden can be probed.
  if p_product is not null then
    select id into pid from products where id = p_product and status in ('published', 'out_of_stock');
    if pid is null then return; end if;
  end if;
  -- Staff browsing their own site are not visitors.
  if auth.uid() is not null and public.is_staff() then return; end if;
  -- One visit per page and one view per vehicle per visitor every 30 minutes;
  -- taps are kept, but not more than one of a kind per minute.
  if exists (
    select 1 from traffic_events
    where visitor = v and kind = k
      and coalesce(product_id::text, '') = coalesce(pid::text, '')
      and (k not in ('visit') or path = pth)
      and created_at > now() - case when k in ('visit', 'view') then interval '30 minutes' else interval '1 minute' end
  ) then return; end if;
  insert into traffic_events (kind, path, product_id, visitor, ref_code, channel, from_site)
  values (k, nullif(pth, ''), pid, v,
    nullif(left(lower(regexp_replace(coalesce(p_ref, ''), '[^a-zA-Z0-9_-]', '', 'g')), 40), ''),
    nullif(left(lower(regexp_replace(coalesce(p_channel, ''), '[^a-z]', '', 'g')), 20), ''),
    nullif(left(lower(regexp_replace(coalesce(p_from, ''), '^www\.', '')), 80), ''));
end $$;
revoke all on function public.track_event(text, text, uuid, text, text, text, text) from public;
grant execute on function public.track_event(text, text, uuid, text, text, text, text) to anon, authenticated;

-- The numbers, for staff: visitors per day, where they came from, the most
-- visited pages, and every vehicle's views and taps.
create or replace function public.traffic_summary(p_days int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  out jsonb;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  select jsonb_build_object(
    'visitors', (select count(distinct visitor) from traffic_events where created_at >= since),
    'visitors_today', (select count(distinct visitor) from traffic_events where created_at >= date_trunc('day', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka'),
    'page_views', (select count(*) from traffic_events where created_at >= since and kind in ('visit', 'view')),
    'days', coalesce((select jsonb_agg(jsonb_build_object('day', to_char(day, 'YYYY-MM-DD'), 'visitors', n) order by day) from (
        select (created_at at time zone 'Africa/Lusaka')::date as day, count(distinct visitor) as n
        from traffic_events where created_at >= since group by (created_at at time zone 'Africa/Lusaka')::date) x), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(s) from (
        select jsonb_build_object('source', coalesce(channel, from_site, 'direct'), 'visitors', count(distinct visitor)) s
        from traffic_events where created_at >= since and kind = 'visit' group by coalesce(channel, from_site, 'direct') order by count(distinct visitor) desc limit 12) x), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(p) from (
        select jsonb_build_object('path', path, 'visits', count(*), 'visitors', count(distinct visitor)) p
        from traffic_events where created_at >= since and kind = 'visit' and path is not null group by path order by count(*) desc limit 15) x), '[]'::jsonb),
    'vehicles', coalesce((select jsonb_agg(v) from (
        select jsonb_build_object(
          'product_id', pr.id, 'name', pr.name, 'slug', pr.slug, 'price', pr.price, 'status', pr.status,
          'views', count(*) filter (where e.kind = 'view'),
          'visitors', count(distinct e.visitor) filter (where e.kind = 'view'),
          'whatsapp', count(*) filter (where e.kind = 'whatsapp'),
          'calls', count(*) filter (where e.kind = 'call'),
          'enquiries', count(*) filter (where e.kind = 'enquiry'),
          'shares', count(*) filter (where e.kind = 'share'),
          'from_affiliates', count(distinct e.visitor) filter (where e.ref_code is not null)) v
        from products pr left join traffic_events e on e.product_id = pr.id and e.created_at >= since
        where pr.offering_type = 'vehicle' and pr.status in ('published', 'out_of_stock')
        group by pr.id order by count(*) filter (where e.kind = 'view') desc, pr.created_at desc) x), '[]'::jsonb),
    'affiliates', coalesce((select jsonb_agg(a) from (
        select jsonb_build_object('code', ref_code, 'visitors', count(distinct visitor), 'taps', count(*) filter (where kind in ('whatsapp', 'call', 'enquiry'))) a
        from traffic_events where created_at >= since and ref_code is not null group by ref_code order by count(distinct visitor) desc limit 15) x), '[]'::jsonb)
  ) into out;
  return out;
end $$;
revoke all on function public.traffic_summary(int) from public;
grant execute on function public.traffic_summary(int) to authenticated;


-- ============================================================
-- SECTION 27 of 58 — 20261116_lunch_team_discounts_REVIEW.sql
-- ============================================================
-- 27. Lunch plans: team discounts and customer requests.
--
-- A lunch plan can offer a discount when one delivery has several lunches
-- (a manager ordering for the team): for example 5 or more lunches in one
-- day, 5% off that day. ZaMarket sets the tiers and funds them from its own
-- share, so the seller is still paid in full. At most 10% and 4 tiers.
-- Customers can also write a request with their booking; the kitchen and
-- ZaMarket see it and confirm with the customer.

alter table public.meal_deals add column if not exists group_discounts jsonb not null default '[]'::jsonb;
alter table public.meal_plans add column if not exists request text check (request is null or length(request) <= 300);

grant select (group_discounts) on public.meal_deals to anon, authenticated;

-- Only staff may set or change the discount tiers, and they must be sane.
create or replace function public.meal_deals_discount_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare t jsonb; n int := 0;
begin
  if new.group_discounts is distinct from (case when tg_op = 'UPDATE' then old.group_discounts else '[]'::jsonb end) then
    if not is_staff() then raise exception 'Only ZaMarket can set team discounts'; end if;
    if jsonb_typeof(new.group_discounts) <> 'array' then raise exception 'Team discounts must be a list'; end if;
    for t in select * from jsonb_array_elements(new.group_discounts) loop
      n := n + 1;
      if n > 4 then raise exception 'At most 4 team discount levels'; end if;
      if coalesce((t->>'min')::int, 0) < 2 or (t->>'min')::int > 100 then raise exception 'A team discount starts from 2 to 100 lunches'; end if;
      if coalesce((t->>'pct')::numeric, 0) <= 0 or (t->>'pct')::numeric > 10 then raise exception 'A team discount is between 1%% and 10%%'; end if;
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists meal_deals_discount_guard on public.meal_deals;
create trigger meal_deals_discount_guard before insert or update on public.meal_deals
  for each row execute function public.meal_deals_discount_guard();

-- The percentage for a number of lunches in one delivery: the best tier reached.
create or replace function public.meal_group_pct(tiers jsonb, qty int) returns numeric
language sql immutable set search_path = public as $$
  select coalesce(max(least((t->>'pct')::numeric, 10)), 0)
  from jsonb_array_elements(case when jsonb_typeof(tiers) = 'array' then tiers else '[]'::jsonb end) t
  where qty >= (t->>'min')::int;
$$;

create or replace function public.place_meal_plan(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d meal_deals%rowtype;
  plan meal_plans%rowtype;
  day jsonb; it jsonb;
  v_date date; v_today date := lusaka_date(now());
  v_hour int := extract(hour from (now() at time zone 'Africa/Lusaka'))::int;
  v_kind text := coalesce(payload->>'kind', 'week');
  v_window text := payload->>'window';
  w jsonb := coalesce(payload->'workplace', '{}'::jsonb);
  c jsonb := coalesce(payload->'customer', '{}'::jsonb);
  v_workplace text;
  r jsonb; v_total numeric := 0; v_lunches int := 0; v_days int := 0;
  v_district int; v_province int;
  v_ids uuid[];
  v_day_qty int; v_pct numeric; v_sub numeric; v_disc numeric; v_fee numeric; v_saved numeric := 0;
  v_request text := nullif(left(trim(regexp_replace(coalesce(payload->>'request', ''), '\s+', ' ', 'g')), 300), '');
begin
  select * into d from meal_deals where id = (payload->>'deal_id')::uuid and status = 'published';
  if not found then raise exception 'This lunch deal is not available right now'; end if;
  if v_kind not in ('trial', 'week', 'team') then raise exception 'Please choose a trial lunch, a week or a team order'; end if;
  if coalesce(v_window, '') = '' or not (v_window = any(d.delivery_windows)) then raise exception 'Please choose a delivery time'; end if;
  if coalesce(trim(w->>'company'), '') = '' or coalesce(trim(w->>'address'), '') = '' then raise exception 'Please enter your workplace and where to deliver'; end if;
  if jsonb_array_length(coalesce(payload->'days', '[]'::jsonb)) = 0 then raise exception 'Please choose at least one lunch day'; end if;
  if v_kind = 'trial' and jsonb_array_length(payload->'days') > 1 then raise exception 'A trial is one lunch on one day'; end if;
  if jsonb_array_length(payload->'days') > 14 then raise exception 'Please book at most two weeks at a time'; end if;
  select array_agg((x->>'product_id')::uuid) into v_ids from jsonb_array_elements(d.dishes) x;
  select id, province_id into v_district, v_province from districts where name ilike 'Lusaka' and is_local_zone limit 1;
  v_workplace := trim(w->>'company') || coalesce(', ' || nullif(trim(w->>'address'), ''), '');

  insert into meal_plans (deal_id, vendor_id, kind, customer_name, customer_phone, workplace, delivery_window, lunches, total, referral_code, request)
  values (d.id, d.vendor_id, v_kind, trim(c->>'full_name'), norm_phone(c->>'phone'), v_workplace, v_window, 0, 0, nullif(lower(payload->>'referral_code'), ''), v_request)
  returning * into plan;

  for day in select * from jsonb_array_elements(payload->'days') loop
    v_date := (day->>'date')::date;
    if v_date <= v_today then raise exception 'Lunches are ordered at least a day ahead. % is too soon.', to_char(v_date, 'Dy DD Mon'); end if;
    if v_date = v_today + 1 and v_hour >= d.cutoff_hour then
      raise exception 'Orders for tomorrow close at %:00. Please choose % or later.', d.cutoff_hour, to_char(v_today + 2, 'Dy DD Mon');
    end if;
    if jsonb_array_length(coalesce(day->'items', '[]'::jsonb)) = 0 then raise exception 'Please choose a dish for %', to_char(v_date, 'Dy DD Mon'); end if;
    v_day_qty := 0;
    for it in select * from jsonb_array_elements(day->'items') loop
      if not ((it->>'product_id')::uuid = any(v_ids)) then raise exception 'That dish is not part of this lunch deal'; end if;
      if v_kind = 'trial' and coalesce((it->>'quantity')::int, 1) > 1 then raise exception 'A trial is one lunch'; end if;
      v_lunches := v_lunches + greatest(1, coalesce((it->>'quantity')::int, 1));
      v_day_qty := v_day_qty + greatest(1, coalesce((it->>'quantity')::int, 1));
    end loop;

    r := place_order(jsonb_build_object(
      'customer', jsonb_build_object('full_name', c->>'full_name', 'phone', c->>'phone', 'email', c->>'email',
                                     'province_id', v_province, 'district_id', v_district,
                                     'area', w->>'area', 'address', v_workplace,
                                     'instructions', concat_ws(' · ', 'Lunch delivery ' || v_window, nullif(trim(w->>'instructions'), ''))),
      'items', (select jsonb_agg(jsonb_build_object('product_id', x->>'product_id', 'quantity', greatest(1, coalesce((x->>'quantity')::int, 1)),
                                                    'choices', jsonb_build_object('Delivery', v_window))) from jsonb_array_elements(day->'items') x),
      'needed_by', v_date,
      'notes', 'Lunch plan LP' || plan.plan_number || ' · ' || v_window || coalesce(' · Request: ' || v_request, ''),
      'referral_code', payload->>'referral_code', 'campaign_code', payload->>'campaign_code',
      'invite_code', payload->>'invite_code', 'store_ref', payload->>'store_ref', 'source', payload->>'source'));
    update orders set meal_plan_id = plan.id where id = (r->>'order_id')::uuid;
    -- Team discount: the best tier this day's number of lunches reaches.
    -- It comes out of ZaMarket's share (no coupon on the order), so the
    -- seller is still paid in full for every lunch.
    v_pct := meal_group_pct(d.group_discounts, v_day_qty);
    if v_pct > 0 then
      select subtotal, delivery_fee into v_sub, v_fee from orders where id = (r->>'order_id')::uuid;
      v_disc := round(coalesce(v_sub, 0) * v_pct / 100, 2);
      update orders set discount = v_disc, total = greatest(coalesce(v_sub, 0) - v_disc, 0) + coalesce(v_fee, 0) where id = (r->>'order_id')::uuid;
      v_saved := v_saved + v_disc;
      v_total := v_total + greatest(coalesce(v_sub, 0) - v_disc, 0) + coalesce(v_fee, 0);
    else
      v_total := v_total + (r->>'total')::numeric;
    end if;
    v_days := v_days + 1;
  end loop;

  update meal_plans set lunches = v_lunches, total = v_total where id = plan.id;
  perform log_audit('meal_plan.placed', 'meal_plans', plan.id, null, jsonb_build_object('total', v_total, 'days', v_days, 'lunches', v_lunches, 'kind', v_kind));
  return jsonb_build_object('plan_id', plan.id, 'reference', 'LP' || plan.plan_number, 'total', v_total, 'days', v_days, 'lunches', v_lunches, 'saved', v_saved);
end $$;
revoke all on function public.place_meal_plan(jsonb) from public;
grant execute on function public.place_meal_plan(jsonb) to anon, authenticated;

create or replace function public.meal_kitchen(p_date date, p_vendor uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v uuid := coalesce(p_vendor, my_vendor_id());
begin
  if v is null or not (is_staff() or v = my_vendor_id()) then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'date', p_date,
    'dishes', coalesce((
      select jsonb_agg(jsonb_build_object('name', name, 'quantity', qty) order by qty desc) from (
        select p.name, sum(i.quantity)::int as qty
        from order_items i join orders o on o.id = i.order_id join products p on p.id = i.product_id
        where o.meal_plan_id is not null and o.needed_by = p_date and i.vendor_id = v
          and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')
        group by p.name) t), '[]'::jsonb),
    'drops', coalesce((
      select jsonb_agg(jsonb_build_object(
        'order_number', o.order_number, 'plan', 'LP' || mp.plan_number, 'name', split_part(mp.customer_name, ' ', 1),
        'workplace', mp.workplace, 'window', mp.delivery_window, 'request', mp.request, 'paid', o.payment_status = 'paid', 'status', o.status,
        'items', (select string_agg(i2.quantity || ' × ' || p2.name, ', ') from order_items i2 join products p2 on p2.id = i2.product_id where i2.order_id = o.id))
        order by mp.delivery_window, mp.workplace)
      from orders o join meal_plans mp on mp.id = o.meal_plan_id
      where o.needed_by = p_date and mp.vendor_id = v and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')), '[]'::jsonb));
end $$;
revoke all on function public.meal_kitchen(date, uuid) from public, anon;
grant execute on function public.meal_kitchen(date, uuid) to authenticated;


-- ============================================================
-- SECTION 28 of 58 — 20261117_weekly_lunch_REVIEW.sql
-- ============================================================
-- 28. Weekly lunch: lunch-only dishes, paying after the first lunch, no
--     double bookings, and a clearer kitchen.
--
-- · A seller can create dishes that exist only for her lunch plan. They are
--   not shown in the shop, in search or in any product list, and they can
--   only be ordered through a lunch plan.
-- · A lunch plan can let first-time customers pay for the first lunch, then
--   decide on the rest. Only when the seller (or ZaMarket) switches it on.
-- · A booking sent twice (a retry, a double tap) is recorded once.
-- · Customers say how they will pay, where (office or home) and a landmark.

alter table public.products add column if not exists lunch_only boolean not null default false;
alter table public.meal_deals add column if not exists trial_first boolean not null default false;
-- Package discount: booking several days, e.g. 5 or more days (a full
-- week) 5% off. Set by ZaMarket, paid from ZaMarket's share like the team
-- discount. A day gets the larger of the two discounts, never both.
alter table public.meal_deals add column if not exists day_discounts jsonb not null default '[]'::jsonb;
grant select (trial_first, day_discounts) on public.meal_deals to anon, authenticated;

create or replace function public.meal_deals_discount_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare t jsonb; n int;
begin
  if new.group_discounts is distinct from (case when tg_op = 'UPDATE' then old.group_discounts else '[]'::jsonb end)
     or new.day_discounts is distinct from (case when tg_op = 'UPDATE' then old.day_discounts else '[]'::jsonb end) then
    if not is_staff() then raise exception 'Only ZaMarket can set lunch discounts'; end if;
    if jsonb_typeof(new.group_discounts) <> 'array' or jsonb_typeof(new.day_discounts) <> 'array' then raise exception 'Discounts must be a list'; end if;
    n := 0;
    for t in select * from jsonb_array_elements(new.group_discounts) loop
      n := n + 1;
      if n > 4 then raise exception 'At most 4 team discount levels'; end if;
      if coalesce((t->>'min')::int, 0) < 2 or (t->>'min')::int > 100 then raise exception 'A team discount starts from 2 to 100 lunches'; end if;
      if coalesce((t->>'pct')::numeric, 0) <= 0 or (t->>'pct')::numeric > 10 then raise exception 'A discount is between 1%% and 10%%'; end if;
    end loop;
    n := 0;
    for t in select * from jsonb_array_elements(new.day_discounts) loop
      n := n + 1;
      if n > 3 then raise exception 'At most 3 package discount levels'; end if;
      if coalesce((t->>'min')::int, 0) < 2 or (t->>'min')::int > 14 then raise exception 'A package discount starts from 2 to 14 days'; end if;
      if coalesce((t->>'pct')::numeric, 0) <= 0 or (t->>'pct')::numeric > 10 then raise exception 'A discount is between 1%% and 10%%'; end if;
    end loop;
  end if;
  return new;
end $$;

alter table public.meal_plans add column if not exists client_ref text;
alter table public.meal_plans add column if not exists payment_method text check (payment_method is null or payment_method in ('mtn_money', 'airtel_money', 'zamtel_kwacha'));
alter table public.meal_plans add column if not exists pay_mode text not null default 'upfront' check (pay_mode in ('upfront', 'after_first'));
alter table public.meal_plans add column if not exists landmark text check (landmark is null or length(landmark) <= 160);
alter table public.meal_plans add column if not exists place text not null default 'office' check (place in ('office', 'home'));
create unique index if not exists meal_plans_client_ref on public.meal_plans (client_ref) where client_ref is not null;
alter table public.meal_plans drop constraint if exists meal_plans_status_check;
alter table public.meal_plans add constraint meal_plans_status_check check (status in ('awaiting_payment', 'first_paid', 'paid', 'trial_ended', 'cancelled'));

-- The shop's product list leaves lunch-only dishes out (same columns as before).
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
       (select count(*) from product_packages pk where pk.product_id = p.id and pk.active) as package_count
from products p left join vendors v on v.id = p.vendor_id
where p.status in ('published','out_of_stock') and (p.vendor_id is null or v.status = 'approved')
  and not coalesce(p.lunch_only, false);
alter view public_products set (security_invoker = true);
-- Visitors read only granted product columns; the filter above needs this one.
grant select (lunch_only) on public.products to anon, authenticated;
grant select on public_products to anon, authenticated;

-- The lunch page reads its lunch-only dishes from here.
create or replace view public_lunch_dishes as
select p.id, p.name, p.slug, p.description, p.benefits, p.images, p.price, p.status, p.vendor_id, p.fulfilment,
       p.lead_time_days, p.order_days, p.daily_limit, p.offering_type, p.category, p.created_at
from products p join vendors v on v.id = p.vendor_id
where p.lunch_only and p.status in ('published', 'out_of_stock') and v.status = 'approved';
alter view public_lunch_dishes set (security_invoker = true);
grant select on public_lunch_dishes to anon, authenticated;

-- A lunch-only dish can't be put in an ordinary cart.
create or replace function public.lunch_only_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from products where id = new.product_id and lunch_only)
     and coalesce(current_setting('zamarket.meal_plan', true), '') <> 'on' then
    raise exception 'This dish is ordered through the weekly lunch page';
  end if;
  return new;
end $$;
drop trigger if exists lunch_only_guard on public.order_items;
create trigger lunch_only_guard before insert on public.order_items for each row execute function public.lunch_only_guard();

create or replace function public.place_meal_plan(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d meal_deals%rowtype;
  plan meal_plans%rowtype;
  day jsonb; it jsonb;
  v_date date; v_today date := lusaka_date(now());
  v_hour int := extract(hour from (now() at time zone 'Africa/Lusaka'))::int;
  v_kind text := coalesce(payload->>'kind', 'week');
  v_window text := payload->>'window';
  w jsonb := coalesce(payload->'workplace', '{}'::jsonb);
  c jsonb := coalesce(payload->'customer', '{}'::jsonb);
  v_workplace text;
  r jsonb; v_total numeric := 0; v_lunches int := 0; v_days int := 0;
  v_district int; v_province int;
  v_ids uuid[];
  v_day_qty int; v_pct numeric; v_sub numeric; v_disc numeric; v_fee numeric; v_saved numeric := 0;
  v_request text := nullif(left(trim(regexp_replace(coalesce(payload->>'request', ''), '\s+', ' ', 'g')), 300), '');
  v_ref text := nullif(left(regexp_replace(coalesce(payload->>'client_ref', ''), '[^a-zA-Z0-9-]', '', 'g'), 64), '');
  v_method text := nullif(payload->>'payment_method', '');
  v_mode text := case when payload->>'pay_mode' = 'after_first' then 'after_first' else 'upfront' end;
  v_landmark text := nullif(left(trim(coalesce(w->>'landmark', '')), 160), '');
  v_place text := case when w->>'place' = 'home' then 'home' else 'office' end;
  v_first numeric;
  old meal_plans%rowtype;
begin
  -- Lunch-only dishes can be ordered only through a lunch plan (see the
  -- order_items guard); this marks the transaction as one.
  perform set_config('zamarket.meal_plan', 'on', true);

  -- The same booking sent twice (a retry, a double tap) returns the first one.
  if v_ref is not null then
    select * into old from meal_plans where client_ref = v_ref;
    if found then
      return jsonb_build_object('plan_id', old.id, 'reference', 'LP' || old.plan_number, 'total', old.total,
        'days', (select count(*) from orders where meal_plan_id = old.id), 'lunches', old.lunches, 'saved', 0,
        'pay_mode', old.pay_mode, 'first_total', (select total from orders where meal_plan_id = old.id order by needed_by limit 1), 'repeat', true);
    end if;
  end if;
  if v_method is not null and v_method not in ('mtn_money', 'airtel_money', 'zamtel_kwacha') then raise exception 'Please choose MTN, Airtel or Zamtel mobile money'; end if;
  select * into d from meal_deals where id = (payload->>'deal_id')::uuid and status = 'published';
  if not found then raise exception 'This lunch deal is not available right now'; end if;
  if v_kind not in ('trial', 'week', 'team') then raise exception 'Please choose a trial lunch, a week or a team order'; end if;
  if coalesce(v_window, '') = '' or not (v_window = any(d.delivery_windows)) then raise exception 'Please choose a delivery time'; end if;
  if coalesce(trim(w->>'address'), '') = '' then raise exception 'Please enter where to deliver'; end if;
  if v_place = 'office' and coalesce(trim(w->>'company'), '') = '' then raise exception 'Please enter your workplace'; end if;
  if jsonb_array_length(coalesce(payload->'days', '[]'::jsonb)) = 0 then raise exception 'Please choose at least one lunch day'; end if;
  if v_kind = 'trial' and jsonb_array_length(payload->'days') > 1 then raise exception 'A trial is one lunch on one day'; end if;
  if jsonb_array_length(payload->'days') > 14 then raise exception 'Please book at most two weeks at a time'; end if;
  select array_agg((x->>'product_id')::uuid) into v_ids from jsonb_array_elements(d.dishes) x;
  select id, province_id into v_district, v_province from districts where name ilike 'Lusaka' and is_local_zone limit 1;
  v_workplace := concat_ws(', ', nullif(trim(w->>'company'), ''), nullif(trim(w->>'address'), ''));
  -- "Try first, pay for the rest after": only where the seller allows it, for
  -- more than one day, and only for someone who has not booked with this
  -- seller before.
  if v_mode = 'after_first' then
    if not d.trial_first then raise exception 'This lunch plan is paid upfront'; end if;
    if jsonb_array_length(payload->'days') < 2 then v_mode := 'upfront'; end if;
    if exists (select 1 from meal_plans where vendor_id = d.vendor_id and customer_phone = norm_phone(c->>'phone') and status <> 'cancelled') then
      raise exception 'Paying after the first lunch is for first orders. Welcome back! Please choose to pay upfront.';
    end if;
  end if;

  insert into meal_plans (deal_id, vendor_id, kind, customer_name, customer_phone, workplace, delivery_window, lunches, total, referral_code, request,
                          client_ref, payment_method, pay_mode, landmark, place)
  values (d.id, d.vendor_id, v_kind, trim(c->>'full_name'), norm_phone(c->>'phone'), v_workplace, v_window, 0, 0, nullif(lower(payload->>'referral_code'), ''), v_request,
          v_ref, v_method, v_mode, v_landmark, v_place)
  returning * into plan;

  for day in select * from jsonb_array_elements(payload->'days') loop
    v_date := (day->>'date')::date;
    if v_date <= v_today then raise exception 'Lunches are ordered at least a day ahead. % is too soon.', to_char(v_date, 'Dy DD Mon'); end if;
    if v_date = v_today + 1 and v_hour >= d.cutoff_hour then
      raise exception 'Orders for tomorrow close at %:00. Please choose % or later.', d.cutoff_hour, to_char(v_today + 2, 'Dy DD Mon');
    end if;
    if jsonb_array_length(coalesce(day->'items', '[]'::jsonb)) = 0 then raise exception 'Please choose a dish for %', to_char(v_date, 'Dy DD Mon'); end if;
    v_day_qty := 0;
    for it in select * from jsonb_array_elements(day->'items') loop
      if not ((it->>'product_id')::uuid = any(v_ids)) then raise exception 'That dish is not part of this lunch deal'; end if;
      if v_kind = 'trial' and coalesce((it->>'quantity')::int, 1) > 1 then raise exception 'A trial is one lunch'; end if;
      v_lunches := v_lunches + greatest(1, coalesce((it->>'quantity')::int, 1));
      v_day_qty := v_day_qty + greatest(1, coalesce((it->>'quantity')::int, 1));
    end loop;

    r := place_order(jsonb_build_object(
      'customer', jsonb_build_object('full_name', c->>'full_name', 'phone', c->>'phone', 'email', c->>'email',
                                     'province_id', v_province, 'district_id', v_district,
                                     'area', w->>'area', 'address', v_workplace,
                                     'instructions', concat_ws(' · ', 'Lunch delivery ' || v_window, 'Landmark: ' || v_landmark, nullif(trim(w->>'instructions'), ''))),
      'items', (select jsonb_agg(jsonb_build_object('product_id', x->>'product_id', 'quantity', greatest(1, coalesce((x->>'quantity')::int, 1)),
                                                    'choices', jsonb_build_object('Delivery', v_window))) from jsonb_array_elements(day->'items') x),
      'needed_by', v_date,
      'notes', 'Lunch plan LP' || plan.plan_number || ' · ' || v_window || coalesce(' · Request: ' || v_request, ''),
      'referral_code', payload->>'referral_code', 'campaign_code', payload->>'campaign_code',
      'invite_code', payload->>'invite_code', 'store_ref', payload->>'store_ref', 'source', payload->>'source'));
    update orders set meal_plan_id = plan.id where id = (r->>'order_id')::uuid;
    -- Team discount: the best tier this day's number of lunches reaches.
    -- It comes out of ZaMarket's share (no coupon on the order), so the
    -- seller is still paid in full for every lunch.
    v_pct := greatest(meal_group_pct(d.group_discounts, v_day_qty),
                      meal_group_pct(d.day_discounts, jsonb_array_length(payload->'days')));
    if v_pct > 0 then
      select subtotal, delivery_fee into v_sub, v_fee from orders where id = (r->>'order_id')::uuid;
      v_disc := round(coalesce(v_sub, 0) * v_pct / 100, 2);
      update orders set discount = v_disc, total = greatest(coalesce(v_sub, 0) - v_disc, 0) + coalesce(v_fee, 0) where id = (r->>'order_id')::uuid;
      v_saved := v_saved + v_disc;
      v_total := v_total + greatest(coalesce(v_sub, 0) - v_disc, 0) + coalesce(v_fee, 0);
    else
      v_total := v_total + (r->>'total')::numeric;
    end if;
    v_days := v_days + 1;
  end loop;

  update meal_plans set lunches = v_lunches, total = v_total where id = plan.id;
  perform log_audit('meal_plan.placed', 'meal_plans', plan.id, null, jsonb_build_object('total', v_total, 'days', v_days, 'lunches', v_lunches, 'kind', v_kind));
  return jsonb_build_object('plan_id', plan.id, 'reference', 'LP' || plan.plan_number, 'total', v_total, 'days', v_days, 'lunches', v_lunches, 'saved', v_saved, 'pay_mode', v_mode,
    'first_total', (select total from orders where meal_plan_id = plan.id order by needed_by limit 1));
end $$;
revoke all on function public.place_meal_plan(jsonb) from public;
grant execute on function public.place_meal_plan(jsonb) to anon, authenticated;

-- Payment. Upfront: one confirmation pays every day. Pay after the first
-- lunch: the first confirmation pays the first day only; the second pays
-- the rest. Nothing is marked paid until ZaMarket has the money.
create or replace function public.confirm_meal_plan_payment(p_plan uuid, p_method text, p_reference text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o record; mp meal_plans%rowtype; v_first boolean;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  select * into mp from meal_plans where id = p_plan for update;
  if not found or mp.status not in ('awaiting_payment', 'first_paid') then raise exception 'This plan is not waiting for payment'; end if;
  v_first := mp.pay_mode = 'after_first' and mp.status = 'awaiting_payment';
  for o in select id, total, status from orders where meal_plan_id = p_plan and payment_status not in ('paid', 'refunded') and status not in ('cancelled', 'fraud_review')
           order by needed_by limit case when v_first then 1 else null end loop
    if o.status = 'pending' and order_transition_allowed('pending', 'confirmed') then
      perform set_order_status(o.id, 'confirmed', 'Lunch plan confirmed with the customer');
    end if;
    perform record_payment(o.id, p_method, o.total, p_reference);
  end loop;
  update meal_plans set status = case when v_first then 'first_paid' else 'paid' end where id = p_plan;
  perform log_audit(case when v_first then 'meal_plan.first_paid' else 'meal_plan.paid' end, 'meal_plans', p_plan, null, jsonb_build_object('method', p_method, 'reference', p_reference));
end $$;
revoke all on function public.confirm_meal_plan_payment(uuid, text, text) from public, anon;
grant execute on function public.confirm_meal_plan_payment(uuid, text, text) to authenticated;

-- The customer tried the first lunch and did not continue: the unpaid days
-- are cancelled, nothing else changes.
create or replace function public.end_meal_plan_after_first(p_plan uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  if not exists (select 1 from meal_plans where id = p_plan and status = 'first_paid') then raise exception 'Only a plan whose first lunch is paid can end here'; end if;
  for o in select id from orders where meal_plan_id = p_plan and payment_status not in ('paid', 'refunded') and status not in ('cancelled', 'fraud_review') loop
    perform set_order_status(o.id, 'cancelled', coalesce(nullif(trim(p_reason), ''), 'Customer did not continue after the first lunch'));
  end loop;
  update meal_plans set status = 'trial_ended' where id = p_plan;
  perform log_audit('meal_plan.trial_ended', 'meal_plans', p_plan, null, null, p_reason);
end $$;
revoke all on function public.end_meal_plan_after_first(uuid, text) from public, anon;
grant execute on function public.end_meal_plan_after_first(uuid, text) to authenticated;

-- Publishing a lunch plan also puts its lunch-only dishes live (still hidden
-- from the shop); holding it takes them back to review.
create or replace function public.meal_deal_dishes_follow() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    update products set status = (case when new.status = 'published' then 'published' else 'submitted' end)::product_status
     where lunch_only and vendor_id = new.vendor_id
       and id in (select (x->>'product_id')::uuid from jsonb_array_elements(new.dishes) x)
       and (new.status = 'published' or status = 'published');
  end if;
  return new;
end $$;
drop trigger if exists meal_deal_dishes_follow on public.meal_deals;
create trigger meal_deal_dishes_follow after update of status on public.meal_deals for each row execute function public.meal_deal_dishes_follow();

-- How many lunches each day for the next two weeks, for the kitchen.
create or replace function public.meal_kitchen_days(p_vendor uuid default null, p_days int default 14)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v uuid := coalesce(p_vendor, my_vendor_id());
begin
  if v is null or not (is_staff() or v = my_vendor_id()) then raise exception 'Not allowed'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('date', d, 'lunches', coalesce(t.q, 0), 'paid', coalesce(t.paid, 0)) order by d)
    from generate_series(lusaka_date(now()), lusaka_date(now()) + least(greatest(p_days, 1), 31) - 1, interval '1 day') g(d)
    left join (
      select o.needed_by, sum(i.quantity)::int as q, sum(i.quantity) filter (where o.payment_status = 'paid')::int as paid
      from orders o join order_items i on i.order_id = o.id and i.vendor_id = v
      where o.meal_plan_id is not null and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')
      group by o.needed_by) t on t.needed_by = g.d::date), '[]'::jsonb);
end $$;
revoke all on function public.meal_kitchen_days(uuid, int) from public, anon;
grant execute on function public.meal_kitchen_days(uuid, int) to authenticated;

create or replace function public.meal_kitchen(p_date date, p_vendor uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v uuid := coalesce(p_vendor, my_vendor_id());
begin
  if v is null or not (is_staff() or v = my_vendor_id()) then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'date', p_date,
    'dishes', coalesce((
      select jsonb_agg(jsonb_build_object('name', name, 'quantity', qty) order by qty desc) from (
        select p.name, sum(i.quantity)::int as qty
        from order_items i join orders o on o.id = i.order_id join products p on p.id = i.product_id
        where o.meal_plan_id is not null and o.needed_by = p_date and i.vendor_id = v
          and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')
        group by p.name) t), '[]'::jsonb),
    'drops', coalesce((
      select jsonb_agg(jsonb_build_object(
        'order_number', o.order_number, 'plan', 'LP' || mp.plan_number, 'name', split_part(mp.customer_name, ' ', 1),
        'workplace', mp.workplace, 'window', mp.delivery_window, 'request', mp.request,
        'landmark', mp.landmark, 'order_id', o.id,
        'item_ids', (select jsonb_agg(i3.id) from order_items i3 where i3.order_id = o.id and i3.vendor_id = v),
        'kitchen', (select min(i4.vendor_status) from order_items i4 where i4.order_id = o.id and i4.vendor_id = v), 'paid', o.payment_status = 'paid', 'status', o.status,
        'items', (select string_agg(i2.quantity || ' × ' || p2.name, ', ') from order_items i2 join products p2 on p2.id = i2.product_id where i2.order_id = o.id))
        order by mp.delivery_window, mp.workplace)
      from orders o join meal_plans mp on mp.id = o.meal_plan_id
      where o.needed_by = p_date and mp.vendor_id = v and o.status not in ('cancelled', 'refunded', 'returned', 'fraud_review')), '[]'::jsonb));
end $$;
revoke all on function public.meal_kitchen(date, uuid) from public, anon;
grant execute on function public.meal_kitchen(date, uuid) to authenticated;


-- ============================================================
-- SECTION 29 of 58 — 20261118a_numbers_stock_REVIEW.sql
-- ============================================================
-- 29. Honest numbers and quieter stock alerts. (Section 30 adds the alerts.)
--
-- · Visits, views and blog numbers no longer count ZaMarket staff or
--   affiliates, or a seller looking at their own shop. A seller reading
--   another shop or the blog still counts.
-- · The visitors page also shows where people drop off: visited → looked at
--   a product → added to cart → opened checkout → ordered.
-- · Vehicles, and anything ZaMarket sells for somebody else, are not ZaMarket
--   stock: no "running out of stock" alerts, not in stock value.
-- · Phone alerts for everything in the bell (not only new orders), and
--   emails for the moments that matter: affiliate or seller approved, an
--   order for a seller to prepare, a payout paid.

-- ---- People who are not visitors ------------------------------------------
create or replace function public.is_insider() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'ops', 'finance', 'delivery', 'marketing', 'reseller') from profiles where id = auth.uid()), false);
$$;
grant execute on function public.is_insider() to anon, authenticated;

alter table public.traffic_events drop constraint if exists traffic_events_kind_check;
alter table public.traffic_events add constraint traffic_events_kind_check
  check (kind in ('visit', 'view', 'whatsapp', 'call', 'enquiry', 'share', 'product', 'cart', 'checkout', 'order'));

create or replace function public.track_event(
  p_kind text, p_path text default null, p_product uuid default null, p_visitor text default null,
  p_ref text default null, p_channel text default null, p_from text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v text := left(regexp_replace(coalesce(p_visitor, ''), '[^a-zA-Z0-9-]', '', 'g'), 40);
  k text := lower(coalesce(p_kind, ''));
  pth text := left(regexp_replace(coalesce(p_path, ''), '[?#].*$', ''), 200);
  pid uuid := null;
  my_vendor uuid;
  my_slug text;
begin
  if k not in ('visit', 'view', 'whatsapp', 'call', 'enquiry', 'share', 'product', 'cart', 'checkout', 'order') or length(v) < 8 then return; end if;
  if p_product is not null then
    select id into pid from products where id = p_product and status in ('published', 'out_of_stock');
    if pid is null then return; end if;
  end if;
  if auth.uid() is not null then
    -- ZaMarket's team and affiliates are never counted.
    if public.is_insider() then return; end if;
    -- A seller is not a visitor of their own shop or products.
    my_vendor := my_vendor_id();
    if my_vendor is not null then
      select slug into my_slug from vendors where id = my_vendor;
      if (pid is not null and exists (select 1 from products where id = pid and vendor_id = my_vendor))
         or (my_slug is not null and (pth = '/' || my_slug or pth like '/' || my_slug || '/%')) then return; end if;
    end if;
  end if;
  if exists (
    select 1 from traffic_events
    where visitor = v and kind = k
      and coalesce(product_id::text, '') = coalesce(pid::text, '')
      and (k <> 'visit' or path = pth)
      and created_at > now() - case when k in ('visit', 'view', 'product') then interval '30 minutes' else interval '1 minute' end
  ) then return; end if;
  insert into traffic_events (kind, path, product_id, visitor, ref_code, channel, from_site)
  values (k, nullif(pth, ''), pid, v,
    nullif(left(lower(regexp_replace(coalesce(p_ref, ''), '[^a-zA-Z0-9_-]', '', 'g')), 40), ''),
    nullif(left(lower(regexp_replace(coalesce(p_channel, ''), '[^a-z]', '', 'g')), 20), ''),
    nullif(left(lower(regexp_replace(coalesce(p_from, ''), '^www\.', '')), 80), ''));
end $$;
revoke all on function public.track_event(text, text, uuid, text, text, text, text) from public;
grant execute on function public.track_event(text, text, uuid, text, text, text, text) to anon, authenticated;

create or replace function public.traffic_summary(p_days int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  out jsonb;
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  select jsonb_build_object(
    'visitors', (select count(distinct visitor) from traffic_events where created_at >= since),
    'visitors_today', (select count(distinct visitor) from traffic_events where created_at >= date_trunc('day', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka'),
    'page_views', (select count(*) from traffic_events where created_at >= since and kind in ('visit', 'view')),
    'days', coalesce((select jsonb_agg(jsonb_build_object('day', to_char(day, 'YYYY-MM-DD'), 'visitors', n) order by day) from (
        select (created_at at time zone 'Africa/Lusaka')::date as day, count(distinct visitor) as n
        from traffic_events where created_at >= since group by (created_at at time zone 'Africa/Lusaka')::date) x), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(s) from (
        select jsonb_build_object('source', coalesce(channel, from_site, 'direct'), 'visitors', count(distinct visitor)) s
        from traffic_events where created_at >= since and kind = 'visit' group by coalesce(channel, from_site, 'direct') order by count(distinct visitor) desc limit 12) x), '[]'::jsonb),
    'pages', coalesce((select jsonb_agg(p) from (
        select jsonb_build_object('path', path, 'visits', count(*), 'visitors', count(distinct visitor)) p
        from traffic_events where created_at >= since and kind = 'visit' and path is not null group by path order by count(*) desc limit 15) x), '[]'::jsonb),
    'vehicles', coalesce((select jsonb_agg(v) from (
        select jsonb_build_object(
          'product_id', pr.id, 'name', pr.name, 'slug', pr.slug, 'price', pr.price, 'status', pr.status,
          'views', count(*) filter (where e.kind = 'view'),
          'visitors', count(distinct e.visitor) filter (where e.kind = 'view'),
          'whatsapp', count(*) filter (where e.kind = 'whatsapp'),
          'calls', count(*) filter (where e.kind = 'call'),
          'enquiries', count(*) filter (where e.kind = 'enquiry'),
          'shares', count(*) filter (where e.kind = 'share'),
          'from_affiliates', count(distinct e.visitor) filter (where e.ref_code is not null)) v
        from products pr left join traffic_events e on e.product_id = pr.id and e.created_at >= since
        where pr.offering_type = 'vehicle' and pr.status in ('published', 'out_of_stock')
        group by pr.id order by count(*) filter (where e.kind = 'view') desc, pr.created_at desc) x), '[]'::jsonb),
    -- Where people drop off: of the visitors in the period, how many looked at
    -- a product or vehicle, added to a cart, opened checkout, ordered.
    'funnel', jsonb_build_object(
      'visited', (select count(distinct visitor) from traffic_events where created_at >= since),
      'viewed', (select count(distinct visitor) from traffic_events where created_at >= since and kind in ('product', 'view')),
      'carted', (select count(distinct visitor) from traffic_events where created_at >= since and kind = 'cart'),
      'checkout', (select count(distinct visitor) from traffic_events where created_at >= since and kind = 'checkout'),
      'ordered', (select count(distinct visitor) from traffic_events where created_at >= since and kind in ('order', 'enquiry'))),
    'products', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('product_id', pr.id, 'name', pr.name, 'slug', pr.slug, 'price', pr.price,
          'views', count(*) filter (where e.kind = 'product'), 'visitors', count(distinct e.visitor) filter (where e.kind = 'product'),
          'carts', count(distinct e.visitor) filter (where e.kind = 'cart')) x
        from traffic_events e join products pr on pr.id = e.product_id
        where e.created_at >= since and e.kind in ('product', 'cart') and pr.offering_type is distinct from 'vehicle'
        group by pr.id order by count(*) filter (where e.kind = 'product') desc limit 15) z), '[]'::jsonb),
    'affiliates', coalesce((select jsonb_agg(a) from (
        select jsonb_build_object('code', ref_code, 'visitors', count(distinct visitor), 'taps', count(*) filter (where kind in ('whatsapp', 'call', 'enquiry'))) a
        from traffic_events where created_at >= since and ref_code is not null group by ref_code order by count(distinct visitor) desc limit 15) x), '[]'::jsonb)
  ) into out;
  return out;
end $$;
revoke all on function public.traffic_summary(int) from public;
grant execute on function public.traffic_summary(int) to authenticated;

-- Shop and product counters: same rule.
create or replace function track_hit(p_kind text, p_vendor uuid default null, p_product uuid default null, p_code text default null)
returns void language plpgsql security definer set search_path = public as $$
declare rid uuid;
begin
  if p_kind not in ('store_view', 'product_view', 'affiliate_click') then return; end if;
  -- The team, affiliates, and a seller looking at their own shop are not visitors.
  if auth.uid() is not null and (public.is_insider() or (p_vendor is not null and p_vendor = my_vendor_id())) then return; end if;
  if coalesce(p_code, '') <> '' then select id into rid from resellers where code = lower(p_code); end if;
  insert into link_hits (kind, day, vendor_id, product_id, reseller_id, hits)
  values (p_kind, lusaka_date(now()), p_vendor, p_product, rid, 1)
  on conflict (kind, day, coalesce(vendor_id, '00000000-0000-0000-0000-000000000000'::uuid),
               coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid),
               coalesce(reseller_id, '00000000-0000-0000-0000-000000000000'::uuid))
  do update set hits = link_hits.hits + 1;
end $$;

-- Blog reads: the team and affiliates reading or sharing a post are not readers.
create or replace function post_read(p_slug text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and public.is_insider() then return; end if;
  update posts set views = views + 1 where slug = p_slug and status = 'published';
end $$;
grant execute on function post_read(text) to anon, authenticated;

create or replace function public.journal_track_event(p_slug text, p_event text, p_visitor uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  if p_visitor is null or p_event not in ('engaged_read', 'product_click', 'share_click') then return false; end if;
  if auth.uid() is not null and public.is_insider() then return false; end if;
  select id into pid from public.posts where slug = p_slug and status = 'published';
  if pid is null then return false; end if;
  insert into public.journal_events(post_id, event_type, visitor_token)
  values (pid, p_event, p_visitor) on conflict do nothing;
  return true;
end $$;
revoke all on function public.journal_track_event(text, text, uuid) from public;
grant execute on function public.journal_track_event(text, text, uuid) to anon, authenticated;

-- The share taps recorded so far were the founder testing the button.
do $$ begin
  if to_regclass('public.journal_events') is not null then delete from public.journal_events where event_type = 'share_click'; end if;
end $$;

-- ---- Stock that is not ours ------------------------------------------------
-- Whose goods these are when ZaMarket sells them for somebody else (for
-- example a dealer's vehicles). Private; buyers never see it.
alter table public.products add column if not exists third_party_owner text check (third_party_owner is null or length(third_party_owner) <= 120);
alter table public.products add column if not exists lunch_only boolean not null default false;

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

create or replace function dashboard_summary(p_from date default (current_date - 30), p_to date default current_date) returns jsonb
language sql stable security definer set search_path = public as $$
  with guard as (select is_staff() as ok),
  o as (
    select * from orders where lusaka_date(created_at) between p_from and p_to and status not in ('cancelled','fraud_review')
  ), items as (
    select oi.*, p.owner_type from order_items oi join o on o.id = oi.order_id join products p on p.id = oi.product_id
  )
  select case when not (select ok from guard) then null else jsonb_build_object(
    'orders', (select count(*) from o),
    'completed', (select count(*) from o where status = 'completed'),
    'revenue', (select coalesce(sum(subtotal),0) from o),
    'revenue_completed', (select coalesce(sum(subtotal),0) from o where status = 'completed'),
    'cogs', (select coalesce(sum(unit_cost_snapshot * quantity),0) from items where owner_type = 'founder'),
    'marketplace_fees', (select coalesce(sum(marketplace_fee),0) from settlements s join o on o.id = s.order_id where s.status <> 'cancelled'),
    'commissions', (select coalesce(sum(amount),0) from commissions c join o on o.id = c.order_id where c.status not in ('rejected','reversed')),
    'delivery_costs', (select coalesce(sum(greatest(d.delivery_cost + d.fuel_cost,
                          case when d.delivery_cost + d.fuel_cost > 0 then 0 else setting_num('assumed_delivery_cost') end)), 0)
                        from deliveries d join o on o.id = d.order_id),
    'delivery_income', (select coalesce(sum(delivery_fee),0) from o),
    'ad_spend', (select coalesce(sum(amount),0) from marketing_spend where spent_on between p_from and p_to),
    'expenses', (select coalesce(sum(amount),0) from expenses where spent_on between p_from and p_to),
    'pending_orders', (select count(*) from orders where status = 'pending'),
    'pending_deliveries', (select count(*) from orders where status in ('processing','ready_for_dispatch','out_for_delivery')),
    'pending_payments', (select coalesce(sum(total),0) from orders where payment_status = 'pending' and status not in ('cancelled','fraud_review')),
    'commissions_owed', (select coalesce(sum(amount),0) from commissions where status in ('verified','approved')),
    'vendor_payables', (select coalesce(sum(net_payable),0) from settlements where status in ('eligible','approved')),
    'inventory_value', (select coalesce(sum(stock_available * product_effective_cost(p)),0) from products p where owner_type = 'founder' and p.offering_type is distinct from 'vehicle' and p.third_party_owner is null),
    'low_stock', (select count(*) from products where owner_type = 'founder' and status in ('published','out_of_stock') and stock_available <= 3 and offering_type is distinct from 'vehicle' and third_party_owner is null and not lunch_only),
    'waiting_demand', (select count(*) from stock_requests where not fulfilled),
    'contributions', (select coalesce(sum(amount),0) from founder_contributions),
    'withdrawals', (select coalesce(sum(amount),0) from founder_withdrawals),
    'refund_count', (select count(*) from orders where lusaka_date(created_at) between p_from and p_to and status in ('refunded','returned')),
    'cod_failed', (select count(*) from orders where lusaka_date(created_at) between p_from and p_to and status in ('failed_delivery','customer_unreachable'))
  ) end;
$$;



-- ============================================================
-- SECTION 30 of 58 — 20261118b_alerts_emails_REVIEW.sql
-- ============================================================
-- 30. Alerts that reach you: phone alerts for everything in the bell, and emails.
--     Run after section 29.

-- ---- Alerts ------------------------------------------------------------------
-- What the bell shows a given person, for the alert sender (service key only).
create or replace function public.action_center_for(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  return action_center();
end $$;
revoke all on function public.action_center_for(uuid) from public, anon, authenticated;

-- What each person was last alerted about, so only new things alert.
create table if not exists public.alert_state (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  counts jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.alert_state enable row level security;
revoke all on public.alert_state from anon, authenticated;

-- Each person's email choice. Phone alerts are per device (push_subscriptions).
create table if not exists public.alert_prefs (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  email boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.alert_prefs enable row level security;
drop policy if exists alert_prefs_own on public.alert_prefs;
create policy alert_prefs_own on public.alert_prefs for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update on public.alert_prefs to authenticated;

-- Emails waiting to be sent. Filled by the database when something happens;
-- sent by the site every couple of minutes.
create table if not exists public.email_outbox (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  to_email text not null,
  kind text not null,
  subject text not null,
  body text not null,
  link text,
  sent_at timestamptz,
  attempts int not null default 0,
  error text
);
create index if not exists email_outbox_pending on public.email_outbox (created_at) where sent_at is null;
alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from anon, authenticated;

create or replace function public.queue_email(p_to text, p_kind text, p_subject text, p_body text, p_link text default null, p_user uuid default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(trim(p_to), '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return; end if;
  if p_user is not null and exists (select 1 from alert_prefs where user_id = p_user and not email) then return; end if;
  insert into email_outbox (to_email, kind, subject, body, link) values (lower(trim(p_to)), p_kind, p_subject, p_body, p_link);
end $$;
revoke all on function public.queue_email(text, text, text, text, text, uuid) from public, anon, authenticated;

create or replace function public.email_on_reseller() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform queue_email(coalesce(nullif(new.email, ''), (select email from profiles where id = new.user_id)), 'affiliate_approved',
      'You are now a ZaMarket affiliate',
      'Hello ' || coalesce(nullif(split_part(coalesce(new.full_name, ''), ' ', 1), ''), 'there') || E',\n\nYour application has been approved. Your affiliate code is ' || coalesce(new.code, '') ||
      E'.\n\nSign in to see products to promote, make posters with your own link, and start the Academy. You earn when a buyer you bring completes an order.',
      '/sell', new.user_id);
  end if;
  return new;
end $$;
drop trigger if exists email_on_reseller on public.resellers;
create trigger email_on_reseller after update of status on public.resellers for each row execute function public.email_on_reseller();

create or replace function public.email_on_vendor() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform queue_email(coalesce(nullif(new.email, ''), (select email from profiles where id = new.user_id)), 'vendor_approved',
      'Your shop on ZaMarket is approved',
      'Hello ' || coalesce(nullif(split_part(coalesce(new.owner_name, ''), ' ', 1), ''), new.business_name) ||
      E',\n\n' || new.business_name || E' is approved on ZaMarket. Sign in to add your products; we check each one before it goes live.',
      '/vendor', new.user_id);
  end if;
  return new;
end $$;
drop trigger if exists email_on_vendor on public.vendors;
create trigger email_on_vendor after update of status on public.vendors for each row execute function public.email_on_vendor();

-- A seller is told when an order is confirmed and theirs to prepare.
create or replace function public.email_on_order_confirmed() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if new.status = 'confirmed' and old.status is distinct from 'confirmed' then
    for r in
      select v.id, v.user_id, coalesce(nullif(v.email, ''), p.email) as email,
             string_agg(i.quantity || ' × ' || coalesce(pr.name, 'item'), ', ') as items
      from order_items i join vendors v on v.id = i.vendor_id
      left join profiles p on p.id = v.user_id left join products pr on pr.id = i.product_id
      where i.order_id = new.id group by v.id, v.user_id, v.email, p.email
    loop
      perform queue_email(r.email, 'vendor_order',
        'New order to prepare · #' || new.order_number,
        E'Hello,\n\nOrder #' || new.order_number || ' is confirmed and ready for you to prepare: ' || r.items || '.' ||
        case when new.needed_by is not null then E'\nNeeded on ' || to_char(new.needed_by, 'Dy DD Mon') || '.' else '' end ||
        E'\n\nOpen your orders to mark it as being prepared and ready.',
        '/vendor/orders', r.user_id);
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists email_on_order_confirmed on public.orders;
create trigger email_on_order_confirmed after update of status on public.orders for each row execute function public.email_on_order_confirmed();

create or replace function public.email_on_payout() returns trigger
language plpgsql security definer set search_path = public as $$
declare who_email text; who uuid; who_name text;
begin
  if new.status = 'paid' and old.status is distinct from 'paid' then
    if new.payee_type = 'reseller' then
      select coalesce(nullif(r.email, ''), p.email), r.user_id, r.full_name into who_email, who, who_name
        from resellers r left join profiles p on p.id = r.user_id where r.id = new.reseller_id;
    else
      select coalesce(nullif(v.email, ''), p.email), v.user_id, v.business_name into who_email, who, who_name
        from vendors v left join profiles p on p.id = v.user_id where v.id = new.vendor_id;
    end if;
    perform queue_email(who_email, 'payout_paid', 'Your payout has been sent',
      'Hello ' || coalesce(nullif(split_part(coalesce(who_name, ''), ' ', 1), ''), 'there') || E',\n\nWe have sent your payout of K' || to_char(new.amount, 'FM999,999,990.00') ||
      coalesce(' by ' || replace(new.method, '_', ' '), '') || E'. Thank you for working with ZaMarket.',
      case when new.payee_type = 'reseller' then '/sell/commissions' else '/vendor/payouts' end, who);
  end if;
  return new;
end $$;
drop trigger if exists email_on_payout on public.payouts;
create trigger email_on_payout after update of status on public.payouts for each row execute function public.email_on_payout();

-- The alert sender reads these with the service key.
grant select, insert, update on public.alert_state, public.email_outbox to service_role;
grant usage, select on sequence public.email_outbox_id_seq to service_role;
grant execute on function public.action_center_for(uuid) to service_role;

-- ============================================================
-- SECTION 31 of 58 — 20261118c_lunch_reviews_REVIEW.sql
-- ============================================================
-- 31. Weekly lunch: customer messages (WhatsApp screenshots) kept apart from
--     kitchen photos, shown whole in their own section, never on posters.
--     Run after section 30. Safe to run more than once.

alter table public.meal_deals add column if not exists review_images text[] not null default '{}';
grant select (review_images) on public.meal_deals to anon, authenticated;

-- ============================================================
-- SECTION 32 of 58 — 20261119a_video_sounds_REVIEW.sql
-- ============================================================
-- 32. Video maker: your background sounds (nasheeds), kept online so they
--     show on every phone you sign in on. A PRIVATE folder: only the team
--     (staff and marketing) can list, play, add or remove them; never public.
--     Run after section 31. Safe to run more than once.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('video-sounds', 'video-sounds', false, 31457280,
  array['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm', 'audio/opus', 'audio/flac'])
on conflict (id) do update set
  public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "zm video sounds team read" on storage.objects;
create policy "zm video sounds team read" on storage.objects
for select to authenticated
using (bucket_id = 'video-sounds' and (public.is_staff() or public.can_market()));

drop policy if exists "zm video sounds team add" on storage.objects;
create policy "zm video sounds team add" on storage.objects
for insert to authenticated
with check (bucket_id = 'video-sounds' and (public.is_staff() or public.can_market()));

drop policy if exists "zm video sounds team remove" on storage.objects;
create policy "zm video sounds team remove" on storage.objects
for delete to authenticated
using (bucket_id = 'video-sounds' and (public.is_staff() or public.can_market()));

-- ============================================================
-- SECTION 33 of 58 — 20261119b_store_requests_REVIEW.sql
-- ============================================================
-- 33. Requests from a seller's store: "Can I have lunch on Saturday too?",
--     an event order, something not on the shop. The customer leaves a name,
--     a phone and what they need; it becomes a lead for the team (with the
--     seller attached), the full request in its history, and the team
--     answers on WhatsApp or by phone. At most 3 requests an hour per phone.
--     Run after section 32. Safe to run more than once.

create or replace function submit_store_request(payload jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v vendors%rowtype;
  v_name text := left(trim(coalesce(payload->>'name', '')), 80);
  v_phone text := norm_phone(payload->>'phone');
  v_what text := left(trim(coalesce(payload->>'what', '')), 600);
  v_when text := left(trim(coalesce(payload->>'when', '')), 80);
  v_kind text := case payload->>'kind' when 'extra_day' then 'Extra lunch day' when 'event' then 'Event or group order' when 'special' then 'Special order' else 'Request' end;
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
  insert into lead_activities (lead_id, kind, note)
  values (v_lead, 'note', left('Request (' || v_kind || ') for ' || v.business_name || coalesce(', wanted ' || nullif(v_when, ''), '') || ': ' || v_what || '. Reply by ' || v_reply || '.', 1000));
  return jsonb_build_object('reference', 'R' || right(replace(v_lead::text, '-', ''), 6));
end $$;

revoke all on function submit_store_request(jsonb) from public;
grant execute on function submit_store_request(jsonb) to anon, authenticated;

-- ============================================================
-- SECTION 34 of 58 — 20261120a_find_customers_REVIEW.sql
-- ============================================================
-- 34. Find customers: offices for the weekly lunch, people you know,
-- referrals, and a weekly report for each seller.
--
-- Uses the existing leads table (and its activity log, owners and follow-up
-- dates). A lead now says which list it belongs to (office, warm, referral),
-- the company or office name, the person to ask for, who referred them, and
-- when a referral reward was given. Nothing is deleted.

alter table public.leads add column if not exists list text;
alter table public.leads add column if not exists company text;
alter table public.leads add column if not exists contact_name text;
alter table public.leads add column if not exists referred_by text;
alter table public.leads add column if not exists reward_given_at timestamptz;
alter table public.leads drop constraint if exists leads_list_check;
alter table public.leads add constraint leads_list_check check (list is null or list in ('office', 'warm', 'referral'));
create index if not exists leads_list on public.leads (list, stage, next_follow_up);

-- A seller's numbers for the last few days, for staff to send them: how many
-- people saw their products, tapped to ask, shared, asked, ordered, and (for a
-- lunch seller) booked. Staff only; it returns counts, never customers.
create or replace function public.seller_report(p_vendor uuid, p_days int default 7)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 7), 90)));
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  return jsonb_build_object(
    'days', greatest(1, least(coalesce(p_days, 7), 90)),
    'views', (select count(*) from traffic_events t join products p on p.id = t.product_id
              where p.vendor_id = p_vendor and t.kind = 'view' and t.created_at >= since),
    'people', (select count(distinct t.visitor) from traffic_events t join products p on p.id = t.product_id
              where p.vendor_id = p_vendor and t.created_at >= since),
    'taps', (select count(*) from traffic_events t join products p on p.id = t.product_id
              where p.vendor_id = p_vendor and t.kind in ('whatsapp', 'call', 'enquiry') and t.created_at >= since),
    'shares', (select count(*) from traffic_events t join products p on p.id = t.product_id
              where p.vendor_id = p_vendor and t.kind = 'share' and t.created_at >= since),
    'lunch_views', (select count(*) from traffic_events t join meal_deals d on t.path = '/lunch/' || d.slug
              where d.vendor_id = p_vendor and t.created_at >= since),
    'enquiries', (select count(*) from leads where vendor_id = p_vendor and created_at >= since),
    'orders', (select count(distinct oi.order_id) from order_items oi join orders o on o.id = oi.order_id
              where oi.vendor_id = p_vendor and o.created_at >= since
                and o.status not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review')),
    'lunch_bookings', (select count(*) from meal_plans where vendor_id = p_vendor and created_at >= since and status <> 'cancelled'),
    'lunches', (select coalesce(sum(lunches), 0) from meal_plans where vendor_id = p_vendor and created_at >= since and status <> 'cancelled'),
    'top', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
              select p.name, count(*) as views from traffic_events t join products p on p.id = t.product_id
              where p.vendor_id = p_vendor and t.kind = 'view' and t.created_at >= since
              group by p.name order by count(*) desc limit 3) x)
  );
end $$;
revoke all on function public.seller_report(uuid, int) from public;
grant execute on function public.seller_report(uuid, int) to authenticated;

-- ============================================================
-- SECTION 35 of 58 — 20261120b_growth_numbers_REVIEW.sql
-- ============================================================
-- 35. Real numbers: the whole road from a visit to money, for staff.
--
-- How many people visited, looked at a product, tapped to ask, became a lead,
-- were contacted, ordered and paid, and how much was sold (shop orders and
-- weekly lunch), for the last few days; where they came from; and week by
-- week for the last 8 weeks. Counts and totals only, never a customer.

create or replace function public.growth_numbers(p_days int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d int := greatest(1, least(coalesce(p_days, 30), 365));
  since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  bad text[] := array['cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'];
begin
  if not public.is_staff() then raise exception 'Staff only'; end if;
  return jsonb_build_object(
    'days', d,
    'visitors', (select count(distinct visitor) from traffic_events where created_at >= since),
    'viewers', (select count(distinct visitor) from traffic_events where kind = 'view' and created_at >= since),
    'askers', (select count(distinct visitor) from traffic_events where kind in ('whatsapp', 'call', 'enquiry') and created_at >= since),
    'leads', (select count(*) from leads where created_at >= since),
    'contacted', (select count(distinct lead_id) from lead_activities where created_at >= since and kind <> 'system'),
    'conversations', (select count(*) from lead_activities where created_at >= since and kind in ('call', 'whatsapp', 'in_person', 'sms', 'dm')),
    'won', (select count(*) from leads where stage = 'won' and updated_at >= since),
    'orders', (select count(*) from orders where created_at >= since and status::text <> all (bad)),
    'paid_orders', (select count(*) from orders where created_at >= since and status::text <> all (bad)
                     and (payment_status::text = 'paid' or status::text in ('delivered', 'completed'))),
    'sales', (select coalesce(sum(total), 0) from orders where created_at >= since and status::text <> all (bad)
                     and (payment_status::text = 'paid' or status::text in ('delivered', 'completed'))),
    'lunch_bookings', (select count(*) from meal_plans where created_at >= since and status <> 'cancelled'),
    'lunch_paid', (select coalesce(sum(total), 0) from meal_plans where created_at >= since and status = 'paid'),
    'channels', (select coalesce(jsonb_agg(c order by c->>'channel'), '[]'::jsonb) from (
        select jsonb_build_object('channel', ch,
          'visitors', (select count(distinct visitor) from traffic_events where created_at >= since and coalesce(channel, 'direct') = ch),
          'leads', (select count(*) from leads where created_at >= since and coalesce(channel, 'other') = ch),
          'orders', (select count(*) from orders where created_at >= since and status::text <> all (bad) and coalesce(source, 'organic') = ch)) as c
        from (select distinct coalesce(channel, 'direct') as ch from traffic_events where created_at >= since
              union select distinct coalesce(channel, 'other') from leads where created_at >= since
              union select distinct coalesce(source, 'organic') from orders where created_at >= since) x) y),
    'weeks', (select coalesce(jsonb_agg(w order by w->>'week'), '[]'::jsonb) from (
        select jsonb_build_object('week', to_char(wk, 'YYYY-MM-DD'),
          'visitors', (select count(distinct visitor) from traffic_events where created_at >= wk and created_at < wk + interval '7 days'),
          'leads', (select count(*) from leads where created_at >= wk and created_at < wk + interval '7 days'),
          'orders', (select count(*) from orders where created_at >= wk and created_at < wk + interval '7 days' and status::text <> all (bad)),
          'sales', (select coalesce(sum(total), 0) from orders where created_at >= wk and created_at < wk + interval '7 days' and status::text <> all (bad)
                     and (payment_status::text = 'paid' or status::text in ('delivered', 'completed')))
                   + (select coalesce(sum(total), 0) from meal_plans where created_at >= wk and created_at < wk + interval '7 days' and status = 'paid')) as w
        from generate_series(date_trunc('week', now()) - interval '7 weeks', date_trunc('week', now()), interval '7 days') wk) z)
  );
end $$;
revoke all on function public.growth_numbers(int) from public;
grant execute on function public.growth_numbers(int) to authenticated;

-- ============================================================
-- SECTION 36 of 58 — 20261120c_meta_pixel_REVIEW.sql
-- ============================================================
-- 36. Meta Pixel (Facebook and Instagram ads), off until you paste an ID.
--
-- Adds a meta_pixel_id setting (empty = nothing from Facebook is loaded) and
-- lets visitors who are not signed in read the two tracking IDs, so the
-- Pixel and Google Analytics also work for shoppers, not only for people
-- who are signed in. Both IDs are public by nature (they appear in the page
-- for every visitor); no secret, price rule or customer detail is opened.

insert into settings (key, value, description) values
  ('meta_pixel_id', '""', 'Meta Pixel ID (numbers only, from Meta Events Manager). Leave empty and nothing from Facebook is loaded.')
on conflict (key) do nothing;

select ensure_policy('read_settings', 'settings', 'select',
  'key like ''company_%'' or key like ''social_%'' or key in (''local_delivery_fee'',''currency'',''delivery_included'',''departments'',''reseller_terms'',''vendor_terms'',''verification_on'',''analytics_id'',''meta_pixel_id'') or (auth.uid() is not null and key <> ''founder_emails'') or is_founder()');


-- ============================================================
-- SECTION 37 of 58 — 20261121a_no_trip_REVIEW.sql
-- ============================================================
-- 37. Deliveries that cost nothing.
--
-- When a customer comes to you and nothing was spent on a trip, the order can
-- now say so ("collected, no trip"). Profit and the delivery fund then stop
-- assuming a trip cost for it. Orders with a delivery and no cost recorded
-- still assume the cost in Setup, as before. Nothing is deleted.

-- What a delivery cost us: the real cost when recorded; nothing when the
-- customer collected; otherwise the assumed cost from Setup.
create or replace function order_delivery_cost(p_order uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when coalesce(sum(d.delivery_cost + d.fuel_cost), 0) > 0 then coalesce(sum(d.delivery_cost + d.fuel_cost), 0)
    when (select collection from orders where id = p_order) then 0
    when count(d.*) = 0 then 0
    else count(d.*) * coalesce(setting_num('assumed_delivery_cost'), 0) end
  from deliveries d where d.order_id = p_order;
$$;

create or replace function order_profit(p_order uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case when auth.uid() is not null and not is_staff() then null else o.subtotal + o.delivery_fee
    - coalesce((select sum(oi.unit_cost_snapshot * oi.quantity) from order_items oi join products p on p.id = oi.product_id
                where oi.order_id = o.id and p.owner_type = 'founder'), 0)
    - coalesce((select sum(net_payable) from settlements st where st.order_id = o.id and st.status <> 'cancelled'), 0)
    - coalesce((select sum(amount) from commissions c where c.order_id = o.id and c.status not in ('rejected','reversed')), 0)
    - order_delivery_cost(o.id) end
  from orders o where o.id = p_order;
$$;

-- Mark an order as collected by the customer: no trip, no trip cost. Works on
-- completed orders too, because that is usually when you notice. The amount
-- the customer paid is not changed; for an order still open, use the normal
-- delivery/collection switch so the delivery fee comes off as well.
create or replace function set_no_trip(p_order uuid, p_no_trip boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare o orders%rowtype;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  select * into o from orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status not in ('completed', 'delivered') then
    perform set_collection(p_order, p_no_trip, p_reason);
    return;
  end if;
  perform set_config('zm.order_fn', 'on', true);
  update orders set collection = p_no_trip where id = p_order;
  perform set_config('zm.order_fn', 'off', true);
  perform log_audit(case when p_no_trip then 'order.no_trip' else 'order.trip' end, 'orders', p_order,
    jsonb_build_object('collection', o.collection), jsonb_build_object('collection', p_no_trip), p_reason);
end $$;
grant execute on function set_no_trip(uuid, boolean, text) to authenticated;

create or replace function dashboard_summary(p_from date default (current_date - 30), p_to date default current_date) returns jsonb
language sql stable security definer set search_path = public as $$
  with guard as (select is_staff() as ok),
  o as (
    select * from orders where lusaka_date(created_at) between p_from and p_to and status not in ('cancelled','fraud_review')
  ), items as (
    select oi.*, p.owner_type from order_items oi join o on o.id = oi.order_id join products p on p.id = oi.product_id
  )
  select case when not (select ok from guard) then null else jsonb_build_object(
    'orders', (select count(*) from o),
    'completed', (select count(*) from o where status = 'completed'),
    'revenue', (select coalesce(sum(subtotal),0) from o),
    'revenue_completed', (select coalesce(sum(subtotal),0) from o where status = 'completed'),
    'cogs', (select coalesce(sum(unit_cost_snapshot * quantity),0) from items where owner_type = 'founder'),
    'marketplace_fees', (select coalesce(sum(marketplace_fee),0) from settlements s join o on o.id = s.order_id where s.status <> 'cancelled'),
    'commissions', (select coalesce(sum(amount),0) from commissions c join o on o.id = c.order_id where c.status not in ('rejected','reversed')),
    'delivery_costs', (select coalesce(sum(order_delivery_cost(o.id)), 0) from o where exists (select 1 from deliveries d where d.order_id = o.id)),
    'delivery_income', (select coalesce(sum(delivery_fee),0) from o),
    -- Completed orders only, so these lines add up to the profit shown.
    'done_delivery_income', (select coalesce(sum(delivery_fee),0) from o where status = 'completed'),
    'done_cogs', (select coalesce(sum(unit_cost_snapshot * quantity),0) from items i join o on o.id = i.order_id where o.status = 'completed' and i.owner_type = 'founder'),
    'done_vendor_payouts', (select coalesce(sum(net_payable),0) from settlements s join o on o.id = s.order_id where s.status <> 'cancelled' and o.status = 'completed'),
    'done_commissions', (select coalesce(sum(amount),0) from commissions c join o on o.id = c.order_id where c.status not in ('rejected','reversed') and o.status = 'completed'),
    'done_delivery_costs', (select coalesce(sum(order_delivery_cost(o.id)),0) from o where status = 'completed'),
    'orders_profit', (select coalesce(sum(order_profit(o.id)),0) from o where status = 'completed'),
    'ad_spend', (select coalesce(sum(amount),0) from marketing_spend where spent_on between p_from and p_to),
    'expenses', (select coalesce(sum(amount),0) from expenses where spent_on between p_from and p_to),
    'pending_orders', (select count(*) from orders where status = 'pending'),
    'pending_deliveries', (select count(*) from orders where status in ('processing','ready_for_dispatch','out_for_delivery')),
    'pending_payments', (select coalesce(sum(total),0) from orders where payment_status = 'pending' and status not in ('cancelled','fraud_review')),
    'commissions_owed', (select coalesce(sum(amount),0) from commissions where status in ('pending','verified','approved')),
    'vendor_payables', (select coalesce(sum(net_payable),0) from settlements where status in ('pending','eligible','approved')),
    'inventory_value', (select coalesce(sum(stock_available * product_effective_cost(p)),0) from products p where owner_type = 'founder' and p.offering_type is distinct from 'vehicle' and p.third_party_owner is null),
    'low_stock', (select count(*) from products where owner_type = 'founder' and status in ('published','out_of_stock') and stock_available <= 3 and offering_type is distinct from 'vehicle' and third_party_owner is null and not lunch_only),
    'waiting_demand', (select count(*) from stock_requests where not fulfilled),
    'contributions', (select coalesce(sum(amount),0) from founder_contributions),
    'withdrawals', (select coalesce(sum(amount),0) from founder_withdrawals),
    'refund_count', (select count(*) from orders where lusaka_date(created_at) between p_from and p_to and status in ('refunded','returned')),
    'cod_failed', (select count(*) from orders where lusaka_date(created_at) between p_from and p_to and status in ('failed_delivery','customer_unreachable'))
  ) end;
$$;

create or replace function losing_orders(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(x order by (x->>'profit')::numeric) from (
    select jsonb_build_object(
      'id', o.id, 'order_number', o.order_number, 'date', lusaka_date(o.completed_at),
      'customer', c.full_name, 'total', o.total, 'profit', round(order_profit(o.id), 2),
      'delivery_charged', o.delivery_fee,
      'delivery_cost', order_delivery_cost(o.id),
      'commission', coalesce((select sum(amount) from commissions cm where cm.order_id = o.id and cm.status <> 'rejected'), 0),
      'discount', greatest(0, coalesce((select sum(i.quantity * coalesce(nullif(p.normal_price, 0), i.unit_price)) - sum(i.line_total)
                       from order_items i join products p on p.id = i.product_id where i.order_id = o.id), 0))
    ) as x
    from orders o left join customers c on c.id = o.customer_id
    where o.status = 'completed' and lusaka_date(o.completed_at) between p_from and p_to
      and order_profit(o.id) < 0) t), '[]');
end $$;


-- ============================================================
-- SECTION 38 of 58 — 20261121b_shop_anon_fix_REVIEW.sql
-- ============================================================
-- 38. URGENT: the shop failed to load for everyone not signed in.
--
-- The shop's product list (public_products) hides lunch-only dishes using
-- products.lunch_only. Visitors who are not signed in may only read the
-- product columns they were granted, and lunch_only was never granted, so
-- the database refused the whole list ("permission denied", Ref 42501).
-- Signed-in staff were unaffected. lunch_only says nothing private.
grant select (lunch_only) on public.products to anon, authenticated;


-- ============================================================
-- SECTION 39 of 58 — 20261129a_apply_without_account_REVIEW.sql
-- ============================================================
-- 39. Apply without signing in first.
--
-- Affiliate and seller applications used to need a Google sign-in before
-- anything was saved. Facebook and Instagram open links in their own
-- browser, where Google refuses to sign anyone in, so people who came from an
-- advert filled in the form and then hit a wall. Now the application is saved
-- at once as a lead (name, phone, area, what they want), it shows in Leads
-- and Today's tasks to call back today, and you get an email. The Google
-- login is made later, after approval, in a normal browser.
create or replace function public.apply_without_account(p_kind text, p_name text, p_phone text, p_area text,
  p_details text default null, p_source text default null, p_campaign text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v uuid; who text; tell text;
begin
  if p_kind not in ('reseller', 'vendor') then return false; end if;
  if length(norm_phone(p_phone)) < 10 or length(trim(coalesce(p_name, ''))) < 2 then return false; end if;
  who := case when p_kind = 'vendor' then 'seller' else 'affiliate' end;
  -- One application per phone every 10 minutes is plenty.
  if exists (select 1 from leads where phone = norm_phone(p_phone) and source = who || '_application' and created_at > now() - interval '10 minutes') then return true; end if;
  v := upsert_lead(left(trim(p_name), 80), p_phone,
    case when lower(coalesce(p_source, '')) ~ '(facebook|instagram|meta|fb|ig|ad)' then 'paid' else 'organic' end,
    left('Wants to become a ZaMarket ' || who || coalesce(' · ' || nullif(trim(p_area), ''), '') || coalesce(' · ' || nullif(trim(p_details), ''), '')
      || coalesce(' · from ' || nullif(trim(p_source), ''), '') || coalesce(' / ' || nullif(trim(p_campaign), ''), ''), 300),
    null, null, null, null, null, who || '_application');
  if v is null then return false; end if;
  update leads set area = coalesce(nullif(left(trim(p_area), 80), ''), area), next_follow_up = current_date, updated_at = now() where id = v;
  -- Tell the team at once, by email, if an alert address is set.
  select nullif(trim(both '"' from value::text), '') into tell from settings where key = 'alert_email';
  if tell is not null then
    perform queue_email(tell, 'application',
      'New ' || who || ' application: ' || left(trim(p_name), 60),
      E'Name: ' || left(trim(p_name), 80) || E'\nPhone: ' || norm_phone(p_phone) || E'\nArea: ' || coalesce(nullif(trim(p_area), ''), '-')
        || coalesce(E'\nAbout: ' || nullif(left(trim(p_details), 200), ''), '') || coalesce(E'\nCame from: ' || nullif(trim(p_source), ''), '')
        || E'\n\nCall or WhatsApp them today. They are in Leads.',
      '/admin/leads');
  end if;
  return true;
end $$;
revoke all on function public.apply_without_account(text, text, text, text, text, text, text) from public;
grant execute on function public.apply_without_account(text, text, text, text, text, text, text) to anon, authenticated;

-- ============================================================
-- SECTION 40 of 58 — 20261129b_one_application_per_person_REVIEW.sql
-- ============================================================
-- 40. One application per person.
-- After signing in with Google, the application page could send the same
-- application twice, so one person showed up as two affiliates (two alerts,
-- two rows). With two rows the dashboard could not tell which one was theirs,
-- and suspending one could lock them out.
-- This keeps one row per person (the approved one, or the one people have
-- already used: link visits, orders, coupons; otherwise the oldest), removes
-- untouched extra copies, and detaches any used copy from the account
-- (marked terminated, its history kept). Then the database refuses a second
-- application from the same account.
-- Safe to re-run.
-- ============================================================

do $$
declare r record;
begin
  for r in
    select id, used from (
      select x.id,
        (exists (select 1 from link_hits h where h.reseller_id = x.id) or exists (select 1 from orders o where o.reseller_id = x.id)) as used,
        row_number() over (partition by x.user_id order by (x.status = 'approved') desc,
          (exists (select 1 from link_hits h where h.reseller_id = x.id) or exists (select 1 from orders o where o.reseller_id = x.id)) desc,
          (x.code is not null) desc, x.created_at) as n
      from resellers x where x.user_id is not null
    ) d where n > 1
  loop
    begin
      if r.used then raise sqlstate '23503'; end if;
      delete from resellers where id = r.id;
    exception when foreign_key_violation then
      update resellers set user_id = null, status = 'terminated' where id = r.id;
    end;
  end loop;

  for r in
    select id from (
      select x.id, row_number() over (partition by x.user_id order by (x.status = 'approved') desc,
          (exists (select 1 from products p where p.vendor_id = x.id)) desc, x.created_at) as n
      from vendors x where x.user_id is not null
    ) d where n > 1
  loop
    begin
      delete from vendors where id = r.id;
    exception when foreign_key_violation then
      update vendors set user_id = null, status = 'terminated' where id = r.id;
    end;
  end loop;
end $$;

create unique index if not exists resellers_one_per_user on resellers (user_id) where user_id is not null;
create unique index if not exists vendors_one_per_user on vendors (user_id) where user_id is not null;

-- Whoever is signed in always gets their approved row first.
create or replace function my_reseller_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from resellers where user_id = auth.uid() order by (status = 'approved') desc, created_at limit 1;
$$;
create or replace function my_vendor_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from vendors where user_id = auth.uid() order by (status = 'approved') desc, created_at limit 1;
$$;

-- ============================================================
-- SECTION 41 of 58 — 20261129c_affiliate_credit_everywhere_REVIEW.sql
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

-- ============================================================
-- SECTION 42 of 58 — 20261129d_fix_save_coupon_REVIEW.sql
-- ============================================================
-- 42. Coupons can be created again.
-- Saving a new coupon failed with "column reference id is ambiguous": the
-- function had a variable called id, the same name as the coupons column.
-- Only the variable is renamed; everything else is unchanged. An old,
-- unused copy of coupon_check (without the phone) is removed so a code is
-- always checked one way.
-- Safe to re-run.
-- ============================================================

create or replace function public.save_coupon(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v uuid := my_vendor_id();
  c coupons%rowtype;
  cid uuid := nullif(payload->>'id', '')::uuid;
  funder text := coalesce(payload->>'funded_by',
                          case when my_vendor_id() is not null then 'vendor' else 'marketplace' end);
  vend uuid := nullif(payload->>'vendor_id', '')::uuid;
  new_status text;
  acked timestamptz;
begin
  if not (is_staff() or v is not null) then raise exception 'Not allowed'; end if;
  if not is_staff() then
    -- a vendor cannot spend the marketplace's money, nor another vendor's
    funder := 'vendor';
    vend := v;
  end if;
  if funder = 'vendor' and vend is null then raise exception 'Say which seller is funding this discount'; end if;
  if coalesce((payload->>'value')::numeric, 0) <= 0 then raise exception 'The discount must be more than zero'; end if;
  if coalesce(payload->>'kind', 'pct') = 'pct' and (payload->>'value')::numeric > 90 then
    raise exception 'A percentage discount cannot be more than 90%%';
  end if;

  -- A seller funding their own coupon has agreed to it by making it. A coupon
  -- the founder writes against a seller's money has not been agreed yet, so it
  -- waits for that seller to accept before any customer can use it.
  if funder = 'vendor' and v is distinct from vend then
    new_status := 'awaiting_vendor';
    acked := null;
  else
    new_status := coalesce(payload->>'status', 'active');
    acked := case when funder = 'vendor' then now() else null end;
  end if;

  if cid is null then
    insert into coupons (code, description, kind, value, funded_by, vendor_id, product_id,
                         min_order, max_discount, starts_at, expires_at, usage_limit,
                         per_customer_limit, status, created_by, vendor_ack_at)
    values (upper(trim(payload->>'code')), nullif(trim(payload->>'description'), ''),
            coalesce(payload->>'kind', 'pct'), (payload->>'value')::numeric, funder, vend,
            nullif(payload->>'product_id', '')::uuid,
            coalesce((payload->>'min_order')::numeric, 0),
            nullif(payload->>'max_discount', '')::numeric,
            coalesce((payload->>'starts_at')::timestamptz, now()),
            nullif(payload->>'expires_at', '')::timestamptz,
            nullif(payload->>'usage_limit', '')::int,
            coalesce((payload->>'per_customer_limit')::int, 1),
            new_status, auth.uid(), acked)
    returning coupons.id into cid;
  else
    select * into c from coupons where coupons.id = cid;
    if not found then raise exception 'Coupon not found'; end if;
    if not is_staff() and c.vendor_id is distinct from v then raise exception 'Not allowed'; end if;
    update coupons set
      description = nullif(trim(payload->>'description'), ''),
      kind = coalesce(payload->>'kind', coupons.kind),
      value = coalesce((payload->>'value')::numeric, coupons.value),
      min_order = coalesce((payload->>'min_order')::numeric, coupons.min_order),
      max_discount = nullif(payload->>'max_discount', '')::numeric,
      expires_at = nullif(payload->>'expires_at', '')::timestamptz,
      usage_limit = nullif(payload->>'usage_limit', '')::int,
      per_customer_limit = coalesce((payload->>'per_customer_limit')::int, coupons.per_customer_limit),
      -- a coupon still waiting on its funder cannot be switched on from here
      status = case when coupons.status = 'awaiting_vendor' then coupons.status
                    else coalesce(payload->>'status', coupons.status) end
     where coupons.id = cid;
  end if;

  select * into c from coupons where coupons.id = cid;
  perform log_audit('coupon.save', 'coupons', c.id, null, to_jsonb(c));
  return to_jsonb(c);
end $$;

grant execute on function public.save_coupon(jsonb) to authenticated;

drop function if exists public.coupon_check(text, numeric, uuid);


-- ============================================================
-- SECTION 43 of 58 — 20261130a_affiliate_videos_REVIEW.sql
-- ============================================================
-- ============================================================
-- 43. Affiliates make their own videos.
-- An approved affiliate can use the video maker for any LIVE product, car or
-- lunch plan, with their own link (the AI helps write and match photos, with
-- a daily limit). The AI voice stays with the team: an affiliate asks for it
-- with a request, and the founder makes it. Requests also email the founder.
-- Sellers are not given the video maker.
-- Also: the video helpers added lately (the cook's words, car facts, car
-- lines) are allowed for the team again.
-- Safe to re-run.
-- ============================================================

alter table public.ai_assist_uses drop constraint if exists ai_assist_uses_task_check;
alter table public.ai_assist_uses add constraint ai_assist_uses_task_check check (task in ('lead', 'listing', 'voice', 'video'));

drop function if exists public.claim_ai_assist(text);
create or replace function public.claim_ai_assist(p_task text, p_item uuid default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); staff boolean; a uuid; per_hour int := 12; per_day int := 30;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  staff := is_staff() or can_market();
  a := my_reseller_id();
  if p_task in ('lead', 'voice') then
    if not staff then raise exception 'Marketing permission required' using errcode = '42501'; end if;
  elsif p_task = 'listing' then
    if not (staff or exists (select 1 from vendors where user_id = uid and status = 'approved')) then
      raise exception 'Only sellers and staff can use this' using errcode = '42501';
    end if;
  elsif p_task = 'video' then
    -- The team: anything. An affiliate: only a live product, car or lunch plan.
    if not staff then
      if a is null or not exists (select 1 from resellers where id = a and status = 'approved') then
        raise exception 'Only approved affiliates can make videos' using errcode = '42501';
      end if;
      if p_item is null or not (exists (select 1 from products where id = p_item and status = 'published')
                                or exists (select 1 from meal_deals where id = p_item and status = 'published')) then
        raise exception 'Videos can only be made of live listings' using errcode = '42501';
      end if;
      per_hour := 30; per_day := 80;
    end if;
  else
    raise exception 'Unknown task';
  end if;
  perform pg_advisory_xact_lock(hashtext('assist:' || uid::text));
  if staff then per_hour := 60; per_day := 300; end if;
  if (select count(*) from ai_assist_uses where user_id = uid and created_at >= now() - interval '1 hour') >= per_hour
     or (select count(*) from ai_assist_uses where user_id = uid and created_at >= now() - interval '1 day') >= per_day then
    return false;
  end if;
  insert into ai_assist_uses (user_id, task) values (uid, p_task);
  return true;
end $$;
revoke all on function public.claim_ai_assist(text, uuid) from public, anon;
grant execute on function public.claim_ai_assist(text, uuid) to authenticated;

-- An affiliate's request to the team: "read my video with the AI voice", or
-- "make a video of this for me".
create table if not exists public.video_requests (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid references vendors(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  deal_id uuid references meal_deals(id) on delete set null,
  kind text not null default 'ai_voice' check (kind in ('ai_voice', 'video')),
  note text,
  status text not null default 'open' check (status in ('open', 'done', 'declined')),
  reply text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  done_at timestamptz
);
-- Who asked: an affiliate (a first version of this section had sellers).
alter table public.video_requests add column if not exists reseller_id uuid references resellers(id) on delete cascade;
alter table public.video_requests alter column vendor_id drop not null;
create index if not exists video_requests_open_idx on public.video_requests(status, created_at desc);
alter table public.video_requests enable row level security;
revoke all on public.video_requests from anon;
grant select on public.video_requests to authenticated;
drop policy if exists video_requests_read on public.video_requests;
create policy video_requests_read on public.video_requests for select to authenticated
  using (is_staff() or can_market() or reseller_id = my_reseller_id());

create or replace function public.request_video(p_kind text, p_product uuid default null, p_deal uuid default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare a uuid := my_reseller_id(); r uuid; tell text; what text; who text;
begin
  if a is null or not exists (select 1 from resellers where id = a and status = 'approved') then raise exception 'Only approved affiliates can ask for this' using errcode = '42501'; end if;
  if p_kind not in ('ai_voice', 'video') then raise exception 'Unknown request'; end if;
  if p_product is null and p_deal is null then raise exception 'Pick a listing first'; end if;
  if p_product is not null and not exists (select 1 from products where id = p_product and status = 'published') then raise exception 'This listing is not live' using errcode = '42501'; end if;
  if p_deal is not null and not exists (select 1 from meal_deals where id = p_deal and status = 'published') then raise exception 'This lunch plan is not live' using errcode = '42501'; end if;
  if (select count(*) from video_requests where reseller_id = a and status = 'open') >= 10 then raise exception 'You already have 10 requests waiting. We will get to them soon.'; end if;
  insert into video_requests (reseller_id, product_id, deal_id, kind, note)
  values (a, p_product, p_deal, p_kind, nullif(left(trim(coalesce(p_note, '')), 400), '')) returning id into r;
  select coalesce((select name from products where id = p_product), (select title from meal_deals where id = p_deal), 'a listing') into what;
  select coalesce(nullif(trim(full_name), ''), 'An affiliate') into who from resellers where id = a;
  select nullif(trim(both '"' from value::text), '') into tell from settings where key = 'alert_email';
  if tell is not null then
    perform queue_email(tell, 'video_request',
      who || ' asks for ' || case when p_kind = 'ai_voice' then 'an AI voice-over' else 'a video' end,
      who || ' asks for ' || case when p_kind = 'ai_voice' then 'the AI voice on a video of ' else 'a video of ' end || what || '.'
        || coalesce(E'\nNote: ' || nullif(trim(p_note), ''), '') || E'\n\nOpen the video maker to see it.',
      '/admin/videos');
  end if;
  return r;
end $$;
revoke all on function public.request_video(text, uuid, uuid, text) from public, anon;
grant execute on function public.request_video(text, uuid, uuid, text) to authenticated;

create or replace function public.answer_video_request(p_id uuid, p_status text, p_reply text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_status not in ('open', 'done', 'declined') then raise exception 'Unknown status'; end if;
  update video_requests set status = p_status, reply = nullif(left(trim(coalesce(p_reply, '')), 400), ''),
    done_at = case when p_status = 'open' then null else now() end where id = p_id;
end $$;
revoke all on function public.answer_video_request(uuid, text, text) from public, anon;
grant execute on function public.answer_video_request(uuid, text, text) to authenticated;


-- ============================================================
-- SECTION 44 of 58 — 20261201a_find_my_car_REVIEW.sql
-- ============================================================
-- ============================================================
-- 44. Find my car / Find my product: buyers say what they want, and are told
-- when it comes in.
-- A buyer describes the car (make, model, budget, year…) or the product they
-- want. They see what already matches straight away. If nothing does, the
-- request is kept as demand, and every time a car or product is published (or
-- its price drops, or it is back in stock) it is checked against the waiting
-- requests. A match goes on the founder's list (and phone alert) with a ready
-- WhatsApp message, and an email to the buyer if they gave one.
-- Rule-based and explained: every match says why. Never shows an unavailable
-- item, and says plainly when something is over the buyer's budget.
-- Only about the request itself; the buyer can stop it from the email.
-- Also: a small log of the automatic jobs (expiring old requests, a safety
-- re-check), so you can see they run while you are offline.
-- Safe to re-run.
-- ============================================================

create table if not exists public.buyer_requests (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default substr(md5(random()::text || clock_timestamp()::text), 1, 10),
  kind text not null check (kind in ('car', 'product')),
  lead_id uuid references leads(id) on delete set null,
  name text, phone text not null, email text,
  wants text,
  make text, model text, body text, year_min int, budget_max numeric, fuel text, transmission text,
  category text, location text,
  timeframe text check (timeframe in ('now', 'month', 'quarter', 'looking')),
  notify boolean not null default true,
  ref text, landing text,
  status text not null default 'open' check (status in ('open', 'fulfilled', 'closed', 'expired')),
  note text,
  seen_at timestamptz,
  expires_at timestamptz not null default now() + interval '90 days',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists buyer_requests_open on public.buyer_requests (status, created_at desc);
create index if not exists buyer_requests_phone on public.buyer_requests (phone);

create table if not exists public.buyer_matches (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references buyer_requests(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  score int not null default 0,
  reasons text[] not null default '{}',
  over_budget numeric,
  price numeric,
  shown_at_request boolean not null default false,
  status text not null default 'new' check (status in ('new', 'sent', 'dismissed')),
  emailed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (request_id, product_id)
);
create index if not exists buyer_matches_new on public.buyer_matches (status, created_at desc);

create table if not exists public.automation_runs (
  id bigserial primary key,
  job text not null,
  ok boolean not null,
  detail jsonb,
  ms int,
  ran_at timestamptz not null default now()
);
create index if not exists automation_runs_job on public.automation_runs (job, ran_at desc);

alter table public.buyer_requests enable row level security;
alter table public.buyer_matches enable row level security;
alter table public.automation_runs enable row level security;
revoke all on public.buyer_requests, public.buyer_matches, public.automation_runs from anon;
grant select on public.buyer_requests, public.buyer_matches, public.automation_runs to authenticated;
drop policy if exists buyer_requests_staff on public.buyer_requests;
create policy buyer_requests_staff on public.buyer_requests for select to authenticated using (is_staff() or can_market());
drop policy if exists buyer_matches_staff on public.buyer_matches;
create policy buyer_matches_staff on public.buyer_matches for select to authenticated using (is_staff() or can_market());
drop policy if exists automation_runs_staff on public.automation_runs;
create policy automation_runs_staff on public.automation_runs for select to authenticated using (is_staff() or can_market());

-- Words that say nothing about the product.
create or replace function public.buyer_words(p text) returns text[]
language sql immutable as $$
  select coalesce(array_agg(distinct w), '{}') from regexp_split_to_table(lower(coalesce(p, '')), '[^a-z0-9]+') w
  where length(w) >= 3 and w not in ('the','and','for','with','want','need','looking','buy','new','used','good','nice','cheap','one','any','some','please','lusaka','zambia','that','this','from','who','can','have','under','price','budget','kwacha','sale','sell','find','me','my');
$$;

-- Does this live listing fit this request? Mandatory things first; the rest add points.
-- Returns null when it does not fit.
create or replace function public.buyer_fit(q buyer_requests, p products)
returns jsonb language plpgsql stable set search_path = public as $$
declare v jsonb := coalesce(p.page->'vehicle', '{}'); nm text := lower(coalesce(p.name, '')); txt text;
  reasons text[] := '{}'; score int := 50; yr int; over numeric := null; ws text[]; hit int := 0; inname int := 0; w text;
  money text := 'K' || to_char(p.price, 'FM999,999,999');
begin
  -- live, sellable, from an approved seller, in stock where stock is counted
  if p.status <> 'published' or coalesce(p.lunch_only, false) then return null; end if;
  if p.vendor_id is not null and not exists (select 1 from vendors where id = p.vendor_id and status = 'approved') then return null; end if;
  if coalesce(p.tracks_stock, false) and p.fulfilment = 'in_stock' and coalesce(p.stock_available, 0) <= 0 then return null; end if;
  if p.price is null or p.price <= 0 then return null; end if;

  if q.kind = 'car' then
    if p.offering_type is distinct from 'vehicle' then return null; end if;
    if coalesce(q.make, '') <> '' then
      if not (lower(coalesce(v->>'make', '')) = lower(q.make) or nm like '%' || lower(q.make) || '%') then return null; end if;
    end if;
    if coalesce(q.model, '') <> '' then
      if not (lower(coalesce(v->>'model', '')) like '%' || lower(q.model) || '%' or nm like '%' || lower(q.model) || '%') then return null; end if;
    end if;
    if coalesce(q.make, '') <> '' or coalesce(q.model, '') <> '' then reasons := reasons || trim(coalesce(nullif(v->>'make', ''), initcap(q.make), '') || ' ' || coalesce(nullif(v->>'model', ''), initcap(coalesce(q.model, '')))); end if;
    -- a body type is required when it is all they named
    if coalesce(q.body, '') <> '' then
      if lower(coalesce(v->>'body', '')) like lower(split_part(q.body, ' ', 1)) || '%' then score := score + 10; reasons := reasons || (v->>'body');
      elsif coalesce(q.make, '') = '' and coalesce(q.model, '') = '' then return null; end if;
    end if;
    yr := coalesce(nullif(regexp_replace(coalesce(v->>'year', ''), '[^0-9]', '', 'g'), '')::int, nullif(substring(nm from '(19[89][0-9]|20[0-4][0-9])'), '')::int);
    if q.year_min is not null then
      if yr is null then reasons := reasons || 'Year not stated, ask the seller';
      elsif yr < q.year_min then return null;
      else score := score + 10; reasons := reasons || (yr || ' (you said ' || q.year_min || ' or newer)'); end if;
    elsif yr is not null then reasons := reasons || yr::text; end if;
    if coalesce(q.fuel, '') <> '' and lower(coalesce(v->>'fuel', '')) = lower(q.fuel) then score := score + 5; reasons := reasons || (v->>'fuel'); end if;
    if coalesce(q.transmission, '') <> '' and lower(coalesce(v->>'transmission', '')) = lower(q.transmission) then score := score + 5; reasons := reasons || (v->>'transmission'); end if;
    if coalesce(q.location, '') <> '' and lower(coalesce(v->>'location', p.page->>'location_text', '')) like '%' || lower(q.location) || '%' then score := score + 5; reasons := reasons || ('In ' || q.location); end if;
  else
    if p.offering_type = 'vehicle' then return null; end if;
    ws := buyer_words(coalesce(q.wants, '') || ' ' || coalesce(q.category, ''));
    if coalesce(array_length(ws, 1), 0) = 0 then return null; end if;
    txt := nm || ' ' || lower(coalesce(p.category, '')) || ' ' || lower(coalesce(p.description, ''));
    foreach w in array ws loop
      if txt ~ ('\m' || w) then hit := hit + 1; end if;
      if (nm || ' ' || lower(coalesce(p.category, ''))) ~ ('\m' || w) then inname := inname + 1; end if;
    end loop;
    -- at least one word in its name or department, and most of what they asked for somewhere on the page
    if inname = 0 or hit * 2 < array_length(ws, 1) then return null; end if;
    score := score + least(30, hit * 10);
    reasons := reasons || ('Matches "' || left(coalesce(q.wants, q.category), 40) || '"');
  end if;

  if q.budget_max is not null and q.budget_max > 0 then
    if p.price > q.budget_max * 1.15 then return null; end if;
    if p.price > q.budget_max then over := p.price - q.budget_max; score := score - 15; reasons := reasons || (money || ', K' || to_char(over, 'FM999,999,999') || ' over your budget');
    else score := score + 10 + round(10 * (1 - p.price / q.budget_max))::int; reasons := reasons || (money || ', within your K' || to_char(q.budget_max, 'FM999,999,999')); end if;
  else reasons := reasons || money; end if;
  return jsonb_build_object('score', greatest(1, score), 'reasons', to_jsonb(reasons), 'over', over);
end $$;

-- Record a match once (never twice for the same request and listing).
-- p_tell: a new arrival after the request, so the buyer is emailed (if they gave an email and still want it)
-- and the lead is put on today's follow-ups.
create or replace function public.buyer_add_match(q buyer_requests, p products, f jsonb, p_tell boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare mid uuid;
begin
  insert into buyer_matches (request_id, product_id, score, reasons, over_budget, price, shown_at_request, status)
  values (q.id, p.id, (f->>'score')::int, array(select jsonb_array_elements_text(f->'reasons')), nullif(f->>'over', '')::numeric, p.price, not p_tell, case when p_tell then 'new' else 'sent' end)
  on conflict (request_id, product_id) do nothing returning id into mid;
  if mid is null then return false; end if;
  if p_tell then
    if q.lead_id is not null then
      insert into lead_activities (lead_id, kind, note) values (q.lead_id, 'system', left('Match for their request: ' || p.name || ' (K' || to_char(p.price, 'FM999,999,999') || '). Tell them.', 1000));
      update leads set next_follow_up = lusaka_date(now()), updated_at = now() where id = q.lead_id and stage in ('new', 'contacted', 'engaged');
    end if;
    if q.notify and coalesce(q.email, '') <> '' then
      perform queue_email(q.email, 'buyer_match',
        case when q.kind = 'car' then 'A car that matches your request is on ZaMarket' else 'Something you asked for is on ZaMarket' end,
        'Hi ' || coalesce(nullif(split_part(trim(coalesce(q.name, '')), ' ', 1), ''), 'there') || ',' || E'\n\n'
        || 'You asked us to tell you when ' || case when q.kind = 'car' then 'a car like this' else 'this' end || ' came in. This one was just listed:' || E'\n\n'
        || p.name || E'\n' || array_to_string(array(select jsonb_array_elements_text(f->'reasons')), E'\n') || E'\n\n'
        || 'Reply on WhatsApp or tap the button to see it.' || E'\n\n'
        || 'Don''t want these any more? Open zamarket.shop/find/stop/' || q.code || ' and we will stop.',
        '/p/' || p.slug);
      update buyer_matches set emailed_at = now() where id = mid;
    end if;
  end if;
  return true;
end $$;
revoke all on function public.buyer_add_match(buyer_requests, products, jsonb, boolean) from public, anon, authenticated;

-- One request against everything live (used when it is made: shown on screen, nobody is messaged).
create or replace function public.buyer_match_request(p_req uuid, p_tell boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare q buyer_requests; p products; f jsonb; n int := 0;
begin
  select * into q from buyer_requests where id = p_req;
  if not found or q.status <> 'open' then return 0; end if;
  for p in select * from products where status = 'published' and (case when q.kind = 'car' then offering_type = 'vehicle' else offering_type is distinct from 'vehicle' end) loop
    f := buyer_fit(q, p);
    if f is not null and buyer_add_match(q, p, f, p_tell) then n := n + 1; end if;
  end loop;
  return n;
end $$;
revoke all on function public.buyer_match_request(uuid, boolean) from public, anon, authenticated;

-- One listing against every waiting request (a new car, a price drop, back in stock).
create or replace function public.buyer_match_product(p_prod uuid)
returns int language plpgsql security definer set search_path = public as $$
declare q buyer_requests; p products; f jsonb; n int := 0;
begin
  select * into p from products where id = p_prod;
  if not found or p.status <> 'published' then return 0; end if;
  for q in select * from buyer_requests where status = 'open' and expires_at > now()
             and kind = case when p.offering_type = 'vehicle' then 'car' else 'product' end loop
    f := buyer_fit(q, p);
    if f is not null and buyer_add_match(q, p, f, true) then n := n + 1; end if;
  end loop;
  return n;
end $$;
revoke all on function public.buyer_match_product(uuid) from public, anon, authenticated;

create or replace function public.buyer_match_on_publish() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'published' and (tg_op = 'INSERT' or old.status is distinct from 'published' or new.price < old.price
      or new.page is distinct from old.page or new.name is distinct from old.name
      or (coalesce(old.stock_available, 0) <= 0 and coalesce(new.stock_available, 0) > 0)) then
    begin
      perform buyer_match_product(new.id);
    exception when others then   -- matching must never stop a product being saved
      insert into automation_runs (job, ok, detail) values ('match_on_publish', false, jsonb_build_object('product', new.id, 'error', sqlerrm));
    end;
  end if;
  return new;
end $$;
drop trigger if exists trg_buyer_match on public.products;
create trigger trg_buyer_match after insert or update of status, price, page, name, stock_available on public.products
  for each row execute function buyer_match_on_publish();

-- The form. Anyone can send it; it becomes a lead (with the affiliate who brought them) and a request.
create or replace function public.submit_buyer_request(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_kind text := case payload->>'kind' when 'car' then 'car' else 'product' end;
  v_name text := left(trim(coalesce(payload->>'name', '')), 80);
  v_phone text := norm_phone(payload->>'phone');
  v_email text := nullif(lower(trim(coalesce(payload->>'email', ''))), '');
  v_make text := nullif(left(trim(coalesce(payload->>'make', '')), 40), '');
  v_model text := nullif(left(trim(coalesce(payload->>'model', '')), 60), '');
  v_wants text := nullif(left(trim(coalesce(payload->>'wants', '')), 400), '');
  v_budget numeric := nullif(regexp_replace(coalesce(payload->>'budget', ''), '[^0-9.]', '', 'g'), '')::numeric;
  v_year int := nullif(regexp_replace(coalesce(payload->>'year_min', ''), '[^0-9]', '', 'g'), '')::int;
  v_time text := case when payload->>'timeframe' in ('now', 'month', 'quarter', 'looking') then payload->>'timeframe' end;
  v_what text; v_lead uuid; r buyer_requests; out jsonb;
begin
  if v_name = '' then raise exception 'Please enter your name'; end if;
  if length(v_phone) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email doesn''t look right. Leave it empty if you prefer WhatsApp.'; end if;
  if v_kind = 'car' and v_make is null and v_model is null and coalesce(payload->>'body', '') = '' then raise exception 'Tell us the make, the model or the type of car'; end if;
  if v_kind = 'product' and coalesce(length(v_wants), 0) < 3 then raise exception 'Tell us what you are looking for'; end if;
  if v_year is not null and (v_year < 1980 or v_year > extract(year from now())::int + 1) then v_year := null; end if;
  if (select count(*) from buyer_requests where phone = v_phone and created_at > now() - interval '1 hour') >= 4 then
    raise exception 'We already have your requests. We will get back to you soon.';
  end if;
  v_what := case when v_kind = 'car'
    then 'Find my car: ' || concat_ws(' ', v_make, v_model, nullif(payload->>'body', ''), case when v_year is not null then v_year || '+' end, case when v_budget is not null then 'up to K' || to_char(v_budget, 'FM999,999,999') end)
    else 'Find my product: ' || v_wants || case when v_budget is not null then ' (up to K' || to_char(v_budget, 'FM999,999,999') || ')' else '' end end;
  v_lead := upsert_lead(v_name, v_phone, 'organic', left(v_what, 240), null, null, null, null, v_email, case when v_kind = 'car' then 'find_car' else 'find_product' end);
  perform lead_ref(v_lead, payload->>'ref');
  insert into lead_activities (lead_id, kind, note) values (v_lead, 'note', left(v_what || coalesce('. When: ' || v_time, '') || coalesce('. ' || nullif(payload->>'note', ''), ''), 1000));
  insert into buyer_requests (kind, lead_id, name, phone, email, wants, make, model, body, year_min, budget_max, fuel, transmission, category, location, timeframe, notify, ref, landing)
  values (v_kind, v_lead, v_name, v_phone, v_email, v_wants, v_make, v_model, nullif(left(payload->>'body', 40), ''), v_year, v_budget,
          nullif(left(payload->>'fuel', 20), ''), nullif(left(payload->>'transmission', 20), ''), nullif(left(payload->>'category', 60), ''),
          nullif(left(payload->>'location', 40), ''), v_time, coalesce((payload->>'notify')::boolean, true),
          nullif(lower(left(payload->>'ref', 40)), ''), nullif(left(payload->>'landing', 200), ''))
  returning * into r;
  perform buyer_match_request(r.id, false);
  select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'slug', p.slug, 'price', p.price, 'image', p.images[1], 'reasons', to_jsonb(m.reasons), 'over', m.over_budget) order by m.score desc), '[]')
    into out from (select * from buyer_matches where request_id = r.id order by score desc limit 6) m join products p on p.id = m.product_id;
  return jsonb_build_object('code', r.code, 'reference', 'W' || upper(right(r.code, 5)), 'matches', out);
end $$;
revoke all on function public.submit_buyer_request(jsonb) from public;
grant execute on function public.submit_buyer_request(jsonb) to anon, authenticated;

-- The buyer's "stop" link: no more messages about this request.
create or replace function public.stop_buyer_request(p_code text)
returns boolean language plpgsql security definer set search_path = public as $$
declare r buyer_requests;
begin
  update buyer_requests set notify = false, status = case when status = 'open' then 'closed' else status end, updated_at = now(),
    note = concat_ws(' · ', note, 'Buyer asked to stop on ' || to_char(lusaka_date(now()), 'DD Mon YYYY'))
   where code = lower(trim(coalesce(p_code, ''))) returning * into r;
  if not found then return false; end if;
  if r.lead_id is not null then insert into lead_activities (lead_id, kind, note) values (r.lead_id, 'system', 'Asked us to stop messages about their request.'); end if;
  return true;
end $$;
revoke all on function public.stop_buyer_request(text) from public;
grant execute on function public.stop_buyer_request(text) to anon, authenticated;

-- The team: mark a match told or not right; close, reopen or fulfil a request.
create or replace function public.set_buyer_match(p_id uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare m buyer_matches; q buyer_requests;
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_status not in ('new', 'sent', 'dismissed') then raise exception 'Unknown status'; end if;
  update buyer_matches set status = p_status where id = p_id returning * into m;
  if not found then return; end if;
  select * into q from buyer_requests where id = m.request_id;
  if q.lead_id is not null and p_status = 'sent' then
    insert into lead_activities (lead_id, user_id, kind, note) values (q.lead_id, auth.uid(), 'whatsapp', left('Told them about ' || (select name from products where id = m.product_id), 1000));
    update leads set last_contact_at = now(), stage = case when stage = 'new' then 'contacted' else stage end, updated_at = now() where id = q.lead_id;
  end if;
end $$;
revoke all on function public.set_buyer_match(uuid, text) from public, anon;
grant execute on function public.set_buyer_match(uuid, text) to authenticated;

create or replace function public.set_buyer_request(p_id uuid, p_status text default null, p_note text default null, p_seen boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_status is not null and p_status not in ('open', 'fulfilled', 'closed') then raise exception 'Unknown status'; end if;
  update buyer_requests set status = coalesce(p_status, status), note = coalesce(nullif(left(trim(coalesce(p_note, '')), 400), ''), note),
    seen_at = case when p_seen then coalesce(seen_at, now()) else seen_at end,
    expires_at = case when p_status = 'open' then greatest(expires_at, now() + interval '60 days') else expires_at end, updated_at = now()
   where id = p_id;
  if p_status = 'open' then perform buyer_match_request(p_id, true); end if;
end $$;
revoke all on function public.set_buyer_request(uuid, text, text, boolean) from public, anon;
grant execute on function public.set_buyer_request(uuid, text, text, boolean) to authenticated;

-- The automatic jobs, run by the server every few minutes whether or not anyone is online.
-- Expire requests nobody renewed in 90 days, and re-check listings changed in the last day
-- (a safety net behind the publish trigger). Each run is logged.
create or replace function public.run_growth_jobs()
returns jsonb language plpgsql security definer set search_path = public as $$
declare t0 timestamptz := clock_timestamp(); expired int := 0; found_n int := 0; p record; res jsonb;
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
  delete from automation_runs where ran_at < now() - interval '30 days';
  return res;
end $$;
revoke all on function public.run_growth_jobs() from public, anon, authenticated;
grant execute on function public.run_growth_jobs() to service_role;

-- The bell: buyers with a match to tell, and new requests to look at.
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

    out := out || jsonb_build_array(jsonb_build_object('key', 'buyer_requests', 'label', 'New buyer requests', 'tone', 'normal', 'link', '/admin/marketing/wanted',
      'count', (select count(*) from buyer_requests where status = 'open' and seen_at is null)));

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

-- ============================================================
-- SECTION 45 of 58 — 20261201b_lead_discovery_REVIEW.sql
-- ============================================================
-- ============================================================
-- 45. Lead discovery: the machine that goes out and finds buyers.
-- You set up a discovery campaign (what you sell, where, the words buyers
-- use, words to skip, how often, how much it may spend, how sure it must be).
-- On a schedule the server searches permitted sources (first: web search
-- through your OpenAI key; also posts you paste in or import), keeps only
-- people who want to BUY (not sellers), saves the evidence and its link,
-- blocks duplicates, scores each one out of 100 with the reasons, matches it
-- to what ZaMarket has, and tells you about the strong ones.
-- Nothing is invented: unknown stays unknown, a score is not "qualified",
-- nothing is sent to anyone, and spending stops at your monthly limit.
-- Facebook groups and Marketplace have no permitted way in: paste those.
-- Safe to re-run.
-- ============================================================

-- One row of settings for the machine: on/off, monthly spend cap, score weights and bands.
create table if not exists public.discovery_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  monthly_budget_usd numeric(10,2) not null default 5,
  weights jsonb not null default '{"intent":30,"product":25,"budget":20,"location":10,"urgency":10,"recency":5}',
  bands jsonb not null default '{"high":80,"promising":60,"qualify":40}',
  max_age_days int not null default 60,
  updated_at timestamptz not null default now()
);
insert into public.discovery_settings (id) values (1) on conflict (id) do nothing;

-- Where opportunities can come from. Only "ready" sources can be switched on;
-- the rest say plainly what they need or why they are blocked.
create table if not exists public.discovery_sources (
  key text primary key,
  name text not null,
  state text not null check (state in ('ready', 'needs_credentials', 'blocked')),
  enabled boolean not null default false,
  cost_note text,
  notes text,
  last_ok_at timestamptz,
  last_error text,
  last_error_at timestamptz
);
insert into public.discovery_sources (key, name, state, enabled, cost_note, notes) values
  ('web_search', 'Web search (OpenAI)', 'ready', true, 'About US$0.01–0.04 per search (estimate from usage)', 'Searches the public web for recent posts by people who want to buy. Uses OPENAI_API_KEY, already set for the AI helpers.'),
  ('paste', 'Paste a post', 'ready', true, 'About US$0.002 per post read', 'Copy a post you found (a Facebook group, a WhatsApp status, a forum) with its link. The machine reads it, checks it is a buyer and scores it.'),
  ('csv', 'CSV import', 'ready', true, 'About US$0.002 per row read', 'A spreadsheet with columns url, text, date, contact. Up to 20 rows at a time.'),
  ('facebook', 'Facebook groups and Marketplace', 'blocked', false, null, 'Meta gives no permitted way to read groups or Marketplace (its Groups API closed in April 2024). Copy posts you see and use Paste a post.'),
  ('whatsapp', 'WhatsApp groups', 'blocked', false, null, 'WhatsApp has no way to read groups. Paste a post you see.'),
  ('google_places', 'Google Places (business search)', 'needs_credentials', false, 'Google charges per search after a free monthly allowance', 'For finding businesses (ABM). Needs a Google Maps Platform key with billing set up. Not built yet.')
on conflict (key) do update set name = excluded.name, state = excluded.state, cost_note = excluded.cost_note, notes = excluded.notes,
  enabled = case when excluded.state = 'ready' then discovery_sources.enabled else false end;

create table if not exists public.discovery_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  mode text not null default 'b2c' check (mode in ('b2c', 'b2b')),
  category text not null default 'car' check (category in ('car', 'product', 'service', 'lunch')),
  offer text,
  location text not null default 'Zambia',
  keywords text[] not null default '{}',
  intent_phrases text[] not null default '{}',
  exclude text[] not null default '{}',
  budget_max numeric(14,2),
  sources text[] not null default '{web_search}',
  every_hours int not null default 6 check (every_hours between 1 and 168),
  max_cost_month_usd numeric(10,2) not null default 2,
  min_score int not null default 40 check (min_score between 0 and 100),
  status text not null default 'active' check (status in ('active', 'paused')),
  query_cursor int not null default 0,
  next_run_at timestamptz not null default now(),
  last_run_at timestamptz,
  running_until timestamptz,
  fail_count int not null default 0,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.discovery_runs (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references discovery_campaigns(id) on delete set null,
  source text not null,
  trigger text not null check (trigger in ('schedule', 'manual', 'import')),
  query text,
  status text not null default 'running' check (status in ('running', 'ok', 'failed', 'skipped')),
  found int not null default 0, saved int not null default 0, duplicates int not null default 0, rejected int not null default 0, below int not null default 0,
  rejected_why jsonb,
  cost_usd numeric(10,4) not null default 0,
  error text,
  started_by uuid,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists discovery_runs_recent on public.discovery_runs (started_at desc);

create table if not exists public.buying_opportunities (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references discovery_campaigns(id) on delete set null,
  run_id uuid references discovery_runs(id) on delete set null,
  source text not null,
  source_url text not null,
  url_key text not null unique,                 -- the same post is never saved twice
  text_key text,                                 -- nor the same words under another link
  posted_on date,
  discovered_at timestamptz not null default now(),
  evidence text not null,                        -- their own words, as found
  wants text,
  kind text check (kind in ('car', 'product', 'service', 'lunch')),
  make text, model text,
  budget numeric(14,2),
  location text,
  timeframe text check (timeframe in ('now', 'month', 'quarter')),
  contact text,                                  -- only what they made public in the post
  matches jsonb not null default '[]',
  score int not null default 0,
  breakdown jsonb not null default '[]',
  priority text not null default 'low' check (priority in ('high', 'promising', 'qualify', 'low')),
  verification text not null default 'unverified' check (verification in ('unverified', 'quote_found', 'verified')),
  status text not null default 'new' check (status in ('new', 'contacted', 'replied', 'converted', 'not_buyer', 'no_reply', 'expired')),
  action text,
  note text,
  lead_id uuid references leads(id) on delete set null,
  request_id uuid references buyer_requests(id) on delete set null,
  expires_at timestamptz not null default now() + interval '30 days',
  updated_at timestamptz not null default now()
);
create unique index if not exists buying_opportunities_text on public.buying_opportunities (text_key) where text_key is not null;
create index if not exists buying_opportunities_list on public.buying_opportunities (status, score desc, discovered_at desc);

alter table public.discovery_settings enable row level security;
alter table public.discovery_sources enable row level security;
alter table public.discovery_campaigns enable row level security;
alter table public.discovery_runs enable row level security;
alter table public.buying_opportunities enable row level security;
revoke all on public.discovery_settings, public.discovery_sources, public.discovery_campaigns, public.discovery_runs, public.buying_opportunities from anon;
grant select on public.discovery_settings, public.discovery_sources, public.discovery_campaigns, public.discovery_runs, public.buying_opportunities to authenticated;
do $$ declare t text; begin
  foreach t in array array['discovery_settings', 'discovery_sources', 'discovery_campaigns', 'discovery_runs', 'buying_opportunities'] loop
    execute format('drop policy if exists %I on public.%I', t || '_staff', t);
    execute format('create policy %I on public.%I for select to authenticated using (is_staff() or can_market())', t || '_staff', t);
  end loop;
end $$;

-- ---- The team's controls ---------------------------------------------------
create or replace function public.discovery_staff() returns void language plpgsql stable security definer set search_path = public as $$
begin if not (is_staff() or can_market()) then raise exception 'Not allowed' using errcode = '42501'; end if; end $$;

create or replace function public.save_discovery_campaign(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid := nullif(payload->>'id', '')::uuid; arr text[];
  clean text[] := '{}';
begin
  perform discovery_staff();
  if length(trim(coalesce(payload->>'name', ''))) < 3 then raise exception 'Give the campaign a name'; end if;
  if coalesce(jsonb_array_length(payload->'intent_phrases'), 0) = 0 and coalesce(jsonb_array_length(payload->'keywords'), 0) = 0 then
    raise exception 'Add at least one product word or buying phrase';
  end if;
  if exists (select 1 from jsonb_array_elements_text(coalesce(payload->'sources', '["web_search"]')) s
             where s not in (select key from discovery_sources where state = 'ready')) then
    raise exception 'One of the chosen sources is not available';
  end if;
  if cid is null then
    insert into discovery_campaigns (name) values ('new') returning id into cid;
  elsif not exists (select 1 from discovery_campaigns where id = cid) then raise exception 'Campaign not found'; end if;
  update discovery_campaigns set
    name = left(trim(payload->>'name'), 80),
    mode = case when payload->>'mode' = 'b2b' then 'b2b' else 'b2c' end,
    category = case when payload->>'category' in ('car', 'product', 'service', 'lunch') then payload->>'category' else 'product' end,
    offer = nullif(left(trim(coalesce(payload->>'offer', '')), 200), ''),
    location = coalesce(nullif(left(trim(coalesce(payload->>'location', '')), 60), ''), 'Zambia'),
    keywords = array(select left(trim(x), 60) from jsonb_array_elements_text(coalesce(payload->'keywords', '[]')) x where trim(x) <> '' limit 15),
    intent_phrases = array(select left(trim(x), 100) from jsonb_array_elements_text(coalesce(payload->'intent_phrases', '[]')) x where trim(x) <> '' limit 15),
    exclude = array(select left(trim(x), 60) from jsonb_array_elements_text(coalesce(payload->'exclude', '[]')) x where trim(x) <> '' limit 20),
    budget_max = nullif(regexp_replace(coalesce(payload->>'budget_max', ''), '[^0-9.]', '', 'g'), '')::numeric,
    sources = array(select distinct x from jsonb_array_elements_text(coalesce(payload->'sources', '["web_search"]')) x),
    every_hours = least(168, greatest(1, coalesce(nullif(payload->>'every_hours', '')::int, 6))),
    max_cost_month_usd = least(100, greatest(0, coalesce(nullif(payload->>'max_cost_month_usd', '')::numeric, 2))),
    min_score = least(100, greatest(0, coalesce(nullif(payload->>'min_score', '')::int, 40))),
    status = case when payload->>'status' = 'paused' then 'paused' else 'active' end,
    updated_at = now()
  where id = cid;
  return cid;
end $$;

create or replace function public.set_discovery_campaign(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status = 'delete' then delete from discovery_campaigns where id = p_id; return; end if;
  if p_status not in ('active', 'paused') then raise exception 'Unknown status'; end if;
  update discovery_campaigns set status = p_status, fail_count = 0, next_run_at = case when p_status = 'active' then least(next_run_at, now()) else next_run_at end, updated_at = now() where id = p_id;
end $$;

create or replace function public.set_discovery_source(p_key text, p_enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_enabled and not exists (select 1 from discovery_sources where key = p_key and state = 'ready') then raise exception 'This source cannot be switched on yet'; end if;
  update discovery_sources set enabled = p_enabled where key = p_key;
end $$;

create or replace function public.save_discovery_settings(payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare w jsonb := payload->'weights'; b jsonb := payload->'bands';
begin
  perform discovery_staff();
  if w is not null and (select sum(v::int) from jsonb_each_text(w) e(k, v) where k in ('intent','product','budget','location','urgency','recency')) <> 100 then
    raise exception 'The weights must add up to 100';
  end if;
  if b is not null and not ((b->>'high')::int > (b->>'promising')::int and (b->>'promising')::int > (b->>'qualify')::int) then
    raise exception 'High must be above promising, and promising above needs-qualifying';
  end if;
  update discovery_settings set
    enabled = coalesce((payload->>'enabled')::boolean, enabled),
    monthly_budget_usd = least(500, greatest(0, coalesce(nullif(payload->>'monthly_budget_usd', '')::numeric, monthly_budget_usd))),
    weights = coalesce(w, weights), bands = coalesce(b, bands),
    max_age_days = least(365, greatest(3, coalesce(nullif(payload->>'max_age_days', '')::int, max_age_days))),
    updated_at = now()
  where id = 1;
end $$;

-- ---- Spending: what the machine has used this month (Lusaka months) --------
create or replace function public.discovery_spent(p_campaign uuid default null) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(cost_usd), 0) from discovery_runs
  where started_at >= date_trunc('month', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka'
    and (p_campaign is null or campaign_id = p_campaign);
$$;

-- ---- Starting a run -------------------------------------------------------
-- Called by the server on schedule (service key) or by the team (Run now / Import).
-- Checks: on, source ready and switched on, campaign active and not already
-- running, money left this month. Returns what the run needs, or why not.
create or replace function public.discovery_claim(p_campaign uuid, p_source text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; c discovery_campaigns; src discovery_sources; run uuid; spent numeric; cspent numeric; q text; phrases text[];
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  select * into src from discovery_sources where key = p_source;
  if not found or src.state <> 'ready' then return jsonb_build_object('ok', false, 'why', 'That source is not available'); end if;
  if not src.enabled then return jsonb_build_object('ok', false, 'why', src.name || ' is switched off in Sources'); end if;
  if p_campaign is not null then
    select * into c from discovery_campaigns where id = p_campaign for update;
    if not found then return jsonb_build_object('ok', false, 'why', 'Campaign not found'); end if;
    if p_trigger = 'schedule' and c.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Campaign paused'); end if;
    if c.running_until > now() then return jsonb_build_object('ok', false, 'why', 'This campaign is already running. Try again in a few minutes.'); end if;
    if p_source = 'web_search' and not (p_source = any (c.sources)) then return jsonb_build_object('ok', false, 'why', 'Web search is not chosen for this campaign'); end if;
  end if;
  spent := discovery_spent(null);
  if spent >= s.monthly_budget_usd then
    insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
    values (p_campaign, p_source, p_trigger, 'skipped', 'Monthly budget reached (US$' || s.monthly_budget_usd || ')', auth.uid(), now());
    if p_campaign is not null and p_trigger = 'schedule' then
      update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign;
    end if;
    return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached. Raise it in Settings or wait for next month.');
  end if;
  if p_campaign is not null then
    cspent := discovery_spent(p_campaign);
    if cspent >= c.max_cost_month_usd then
      insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
      values (p_campaign, p_source, p_trigger, 'skipped', 'Campaign monthly limit reached (US$' || c.max_cost_month_usd || ')', auth.uid(), now());
      if p_trigger = 'schedule' then update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign; end if;
      return jsonb_build_object('ok', false, 'why', 'This campaign''s monthly limit is reached.');
    end if;
    -- the next search phrase, in turn
    phrases := case when coalesce(array_length(c.intent_phrases, 1), 0) > 0 then c.intent_phrases else c.keywords end;
    q := phrases[1 + (c.query_cursor % array_length(phrases, 1))];
    update discovery_campaigns set running_until = now() + interval '4 minutes', query_cursor = query_cursor + 1, updated_at = now() where id = c.id;
  end if;
  insert into discovery_runs (campaign_id, source, trigger, query, started_by) values (p_campaign, p_source, p_trigger, q, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'query', q, 'left_usd', round(s.monthly_budget_usd - spent, 4), 'max_age_days', s.max_age_days,
    'campaign', case when p_campaign is null then null else to_jsonb(c) - 'created_by' end);
end $$;

-- Which campaigns are due (for the server's schedule).
create or replace function public.discovery_due() returns setof discovery_campaigns
language sql stable security definer set search_path = public as $$
  select * from discovery_campaigns
  where status = 'active' and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now()
    and 'web_search' = any (sources)
    and exists (select 1 from discovery_settings where id = 1 and enabled)
    and exists (select 1 from discovery_sources where key = 'web_search' and enabled and state = 'ready')
  order by next_run_at limit 3;
$$;

-- ---- Scoring: deterministic, explained, weights from Settings ---------------
create or replace function public.discovery_score(o jsonb, c discovery_campaigns, has_match boolean, cheapest numeric)
returns jsonb language plpgsql stable set search_path = public as $$
declare s discovery_settings; w jsonb; b jsonb; total numeric := 0; br jsonb := '[]'; pts numeric; txt text := lower(coalesce(o->>'evidence', '')); age int; loc text := lower(coalesce(o->>'location', ''));
  budget numeric := nullif(o->>'budget', '')::numeric; words text[]; k text; hit boolean := false;
begin
  select * into s from discovery_settings where id = 1; w := s.weights; b := s.bands;
  -- buying intent: their own words say they want to buy
  pts := case when txt ~ '(looking for|look(ing)? to buy|want(ing)? to buy|wanted|in need of|i need|we need|searching for|where can i (buy|get|find)|who (sells|has|is selling)|anyone selling|kindly (assist|help)|i''m interested in buying|budget (is|of))' then 1 else 0.6 end;
  total := total + pts * (w->>'intent')::numeric; br := br || jsonb_build_object('part', 'Buying intent', 'points', round(pts * (w->>'intent')::numeric), 'of', (w->>'intent')::int, 'why', case when pts = 1 then 'Says outright they want to buy' else 'Reads as a buyer, but not in so many words' end);
  -- product: something live fits, or at least it is what the campaign sells
  if has_match then pts := 1; else
    words := array_cat(c.keywords, array[coalesce(o->>'make', ''), coalesce(o->>'model', '')]);
    foreach k in array coalesce(c.keywords, '{}') loop if length(k) > 2 and txt like '%' || lower(k) || '%' then hit := true; end if; end loop;
    pts := case when hit then 0.5 else 0 end;
  end if;
  total := total + pts * (w->>'product')::numeric; br := br || jsonb_build_object('part', 'Product', 'points', round(pts * (w->>'product')::numeric), 'of', (w->>'product')::int, 'why', case when has_match then 'Something live on ZaMarket fits' when hit then 'What the campaign sells, but nothing live fits yet' else 'Nothing we have fits' end);
  -- budget
  pts := case when budget is null then 0 when has_match and budget >= cheapest * 0.87 then 1 when c.budget_max is not null and budget <= c.budget_max * 1.15 then 0.6 else 0.4 end;
  total := total + pts * (w->>'budget')::numeric; br := br || jsonb_build_object('part', 'Budget', 'points', round(pts * (w->>'budget')::numeric), 'of', (w->>'budget')::int, 'why', case when budget is null then 'No budget given (unknown, not guessed)' when pts = 1 then 'Their budget reaches what we have' else 'Budget given: K' || to_char(budget, 'FM999,999,999') end);
  -- location
  pts := case when loc = '' then 0 when loc like '%' || lower(c.location) || '%' or (lower(c.location) = 'zambia' and loc ~ '(zambia|lusaka|kitwe|ndola|livingstone|kabwe|chingola|solwezi|chipata|kasama|mansa|mongu|choma|mufulira|luanshya|kafue|chilanga|mazabuka)') then 1 when loc ~ '(zambia|lusaka|kitwe|ndola|livingstone|kabwe|chingola|solwezi|chipata|kasama)' then 0.6 else 0 end;
  total := total + pts * (w->>'location')::numeric; br := br || jsonb_build_object('part', 'Location', 'points', round(pts * (w->>'location')::numeric), 'of', (w->>'location')::int, 'why', case when loc = '' then 'No place given (unknown)' when pts = 0 then 'Outside the area: ' || (o->>'location') else 'In ' || (o->>'location') end);
  -- urgency
  pts := case o->>'timeframe' when 'now' then 1 when 'month' then 0.6 when 'quarter' then 0.3 else 0 end;
  total := total + pts * (w->>'urgency')::numeric; br := br || jsonb_build_object('part', 'Urgency', 'points', round(pts * (w->>'urgency')::numeric), 'of', (w->>'urgency')::int, 'why', case o->>'timeframe' when 'now' then 'Wants it now' when 'month' then 'This month' when 'quarter' then 'In the next few months' else 'No timing given' end);
  -- recency
  age := case when nullif(o->>'posted_on', '') is null then null else (lusaka_date(now()) - (o->>'posted_on')::date) end;
  pts := case when age is null then 0 when age <= 7 then 1 when age <= 30 then 0.6 when age <= 60 then 0.2 else 0 end;
  total := total + pts * (w->>'recency')::numeric; br := br || jsonb_build_object('part', 'Recency', 'points', round(pts * (w->>'recency')::numeric), 'of', (w->>'recency')::int, 'why', case when age is null then 'Date not shown (unknown)' else 'Posted ' || age || ' day' || case when age = 1 then '' else 's' end || ' ago' end);
  total := round(least(100, total));
  return jsonb_build_object('score', total, 'breakdown', br,
    'priority', case when total >= (b->>'high')::int then 'high' when total >= (b->>'promising')::int then 'promising' when total >= (b->>'qualify')::int then 'qualify' else 'low' end);
end $$;

-- ---- Saving what a run found ------------------------------------------------
-- Server only. Each item has already passed the server's checks (a real link
-- the search returned, the buyer's own words). Here: skip excluded words and
-- old posts, block duplicates, match to live stock, score, save, and close the run.
create or replace function public.discovery_save(p_run uuid, p_items jsonb, p_cost numeric, p_rejected int default 0, p_rejected_why jsonb default null, p_error text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r discovery_runs; c discovery_campaigns; s discovery_settings; it jsonb; q buyer_requests; p products; f jsonb; ms jsonb; sc jsonb;
  n_saved int := 0; n_dup int := 0; n_rej int := coalesce(p_rejected, 0); n_below int := 0; why jsonb := coalesce(p_rejected_why, '{}'); cheapest numeric; ukey text; tkey text; x text; skip boolean; act text; oid uuid;
begin
  select * into r from discovery_runs where id = p_run for update;
  if not found then raise exception 'Unknown run'; end if;
  if r.status <> 'running' then return jsonb_build_object('already', true); end if;    -- a repeated call changes nothing
  select * into s from discovery_settings where id = 1;
  if r.campaign_id is not null then select * into c from discovery_campaigns where id = r.campaign_id; end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    skip := false;
    -- words the campaign excludes (sellers' stock, spares, rentals, jobs…)
    foreach x in array coalesce(c.exclude, '{}') loop
      if length(x) > 1 and lower(it->>'evidence') like '%' || lower(x) || '%' then skip := true; why := jsonb_set(why, '{excluded}', to_jsonb(coalesce((why->>'excluded')::int, 0) + 1)); end if;
    end loop;
    if not skip and nullif(it->>'posted_on', '') is not null and (it->>'posted_on')::date < lusaka_date(now()) - s.max_age_days then
      skip := true; why := jsonb_set(why, '{too_old}', to_jsonb(coalesce((why->>'too_old')::int, 0) + 1));
    end if;
    if skip then n_rej := n_rej + 1; continue; end if;
    ukey := md5(lower(regexp_replace(regexp_replace(it->>'source_url', '[?#].*$', ''), '/+$', '')));
    tkey := md5(left(regexp_replace(lower(it->>'evidence'), '[^a-z0-9]+', '', 'g'), 160));
    if exists (select 1 from buying_opportunities where url_key = ukey or text_key = tkey) then n_dup := n_dup + 1; continue; end if;
    -- match to live stock with the same rules as Find my car
    q := null; q.kind := case when it->>'kind' = 'car' then 'car' else 'product' end; q.make := nullif(it->>'make', ''); q.model := nullif(it->>'model', '');
    q.wants := coalesce(nullif(it->>'wants', ''), it->>'evidence'); q.budget_max := nullif(it->>'budget', '')::numeric; q.location := nullif(it->>'location', '');
    ms := '[]'; cheapest := null;
    if q.kind = 'product' or q.make is not null or q.model is not null then
      for p in select * from products where status = 'published' and (case when q.kind = 'car' then offering_type = 'vehicle' else offering_type is distinct from 'vehicle' end) loop
        f := buyer_fit(q, p);
        if f is not null then ms := ms || jsonb_build_object('product_id', p.id, 'name', p.name, 'slug', p.slug, 'price', p.price, 'score', (f->>'score')::int, 'reasons', f->'reasons', 'over', f->'over'); cheapest := least(coalesce(cheapest, p.price), p.price); end if;
      end loop;
      select coalesce(jsonb_agg(e order by (e->>'score')::int desc), '[]') into ms from (select e from jsonb_array_elements(ms) e order by (e->>'score')::int desc limit 3) z;
    end if;
    sc := discovery_score(it, c, jsonb_array_length(ms) > 0, cheapest);
    if c.id is not null and (sc->>'score')::int < c.min_score then n_below := n_below + 1; continue; end if;
    act := case
      when jsonb_array_length(ms) > 0 and nullif(it->>'contact', '') is not null then 'Contact them (' || (it->>'contact') || ') about ' || (ms->0->>'name')
      when jsonb_array_length(ms) > 0 then 'Reply on their post about ' || (ms->0->>'name')
      when q.kind = 'car' then 'Nothing live fits: ask your dealers for ' || coalesce(nullif(concat_ws(' ', q.make, q.model), ''), 'this car') || coalesce(' up to K' || to_char(q.budget_max, 'FM999,999,999'), '') || ', then reply on their post'
      else 'Nothing live fits: a sourcing lead. Ask sellers for it, then reply on their post' end;
    insert into buying_opportunities (campaign_id, run_id, source, source_url, url_key, text_key, posted_on, evidence, wants, kind, make, model, budget, location, timeframe, contact,
      matches, score, breakdown, priority, verification, action)
    values (r.campaign_id, r.id, r.source, left(it->>'source_url', 500), ukey, tkey, nullif(it->>'posted_on', '')::date, left(it->>'evidence', 600), left(it->>'wants', 200),
      case when it->>'kind' in ('car', 'product', 'service', 'lunch') then it->>'kind' end, left(it->>'make', 40), left(it->>'model', 60), nullif(it->>'budget', '')::numeric,
      left(it->>'location', 60), case when it->>'timeframe' in ('now', 'month', 'quarter') then it->>'timeframe' end, left(nullif(it->>'contact', ''), 120),
      ms, (sc->>'score')::int, sc->'breakdown', sc->>'priority', case when it->>'quote_found' = 'true' then 'quote_found' else 'unverified' end, act)
    on conflict do nothing returning id into oid;
    if oid is null then n_dup := n_dup + 1; else n_saved := n_saved + 1; end if;
  end loop;
  update discovery_runs set status = case when p_error is not null and n_saved = 0 then 'failed' else 'ok' end, found = jsonb_array_length(coalesce(p_items, '[]')) + coalesce(p_rejected, 0),
    saved = n_saved, duplicates = n_dup, rejected = n_rej, below = n_below, rejected_why = why, cost_usd = greatest(0, coalesce(p_cost, 0)), error = left(p_error, 500), finished_at = now()
  where id = r.id;
  if r.campaign_id is not null then
    update discovery_campaigns set running_until = null, last_run_at = now(),
      fail_count = case when p_error is not null and n_saved = 0 then fail_count + 1 else 0 end,
      -- after a failure, wait longer each time (15 min, 30, 60… up to 12 hours)
      next_run_at = case when p_error is not null and n_saved = 0 then now() + least(interval '12 hours', interval '15 minutes' * power(2, least(fail_count, 6)))
                         else now() + make_interval(hours => every_hours) end
    where id = r.campaign_id;
  end if;
  update discovery_sources set last_ok_at = case when p_error is null then now() else last_ok_at end,
    last_error = case when p_error is not null then left(p_error, 300) else last_error end, last_error_at = case when p_error is not null then now() else last_error_at end
  where key = r.source;
  return jsonb_build_object('saved', n_saved, 'duplicates', n_dup, 'rejected', n_rej, 'below', n_below);
end $$;

-- ---- Working an opportunity -------------------------------------------------
create or replace function public.set_opportunity(p_id uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status not in ('new', 'contacted', 'replied', 'not_buyer', 'no_reply', 'expired') then raise exception 'Unknown status'; end if;
  update buying_opportunities set status = p_status, note = coalesce(nullif(left(trim(coalesce(p_note, '')), 400), ''), note), updated_at = now() where id = p_id;
end $$;

-- They replied and gave a number: now they are a real lead and a buyer request
-- (matched again automatically whenever something new is listed).
create or replace function public.convert_opportunity(p_id uuid, p_name text, p_phone text) returns uuid
language plpgsql security definer set search_path = public as $$
declare o buying_opportunities; v_lead uuid; v_req uuid; v_phone text := norm_phone(p_phone);
begin
  perform discovery_staff();
  select * into o from buying_opportunities where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if length(trim(coalesce(p_name, ''))) = 0 then raise exception 'Enter their name'; end if;
  if length(v_phone) < 10 then raise exception 'Enter their full phone number'; end if;
  v_lead := upsert_lead(left(trim(p_name), 80), v_phone, 'cold', left('Found by the machine: ' || coalesce(o.wants, left(o.evidence, 150)), 240), null, null, null, null, null, 'discovery');
  insert into lead_activities (lead_id, user_id, kind, note) values (v_lead, auth.uid(), 'note', left('Found on ' || o.source_url || ': "' || o.evidence || '"', 1000));
  update leads set stage = case when stage = 'new' then 'engaged' else stage end, last_contact_at = now(), updated_at = now() where id = v_lead;
  insert into buyer_requests (kind, lead_id, name, phone, wants, make, model, budget_max, location, timeframe, notify, landing, seen_at)
  values (case when o.kind = 'car' then 'car' else 'product' end, v_lead, left(trim(p_name), 80), v_phone, coalesce(o.wants, left(o.evidence, 300)), o.make, o.model, o.budget, o.location,
          o.timeframe, true, left('discovery: ' || o.source_url, 200), now())
  returning id into v_req;
  perform buyer_match_request(v_req, false);
  update buying_opportunities set status = 'converted', verification = 'verified', lead_id = v_lead, request_id = v_req, updated_at = now() where id = p_id;
  return v_lead;
end $$;

-- Opportunities nobody acted on fade after 30 days; failures and strong finds reach the bell.
create or replace function public.discovery_housekeeping() returns void
language sql security definer set search_path = public as $$
  update buying_opportunities set status = 'expired', updated_at = now() where status = 'new' and expires_at <= now();
  update discovery_campaigns set running_until = null where running_until < now() - interval '10 minutes';
  update discovery_runs set status = 'failed', error = 'Stopped before finishing (server time limit)', finished_at = now() where status = 'running' and started_at < now() - interval '10 minutes';
$$;

revoke all on function public.discovery_staff() from public, anon;
grant execute on function public.discovery_staff() to authenticated;
revoke all on function public.save_discovery_campaign(jsonb) from public, anon; grant execute on function public.save_discovery_campaign(jsonb) to authenticated;
revoke all on function public.set_discovery_campaign(uuid, text) from public, anon; grant execute on function public.set_discovery_campaign(uuid, text) to authenticated;
revoke all on function public.set_discovery_source(text, boolean) from public, anon; grant execute on function public.set_discovery_source(text, boolean) to authenticated;
revoke all on function public.save_discovery_settings(jsonb) from public, anon; grant execute on function public.save_discovery_settings(jsonb) to authenticated;
revoke all on function public.discovery_spent(uuid) from public, anon; grant execute on function public.discovery_spent(uuid) to authenticated;
revoke all on function public.discovery_claim(uuid, text, text) from public, anon; grant execute on function public.discovery_claim(uuid, text, text) to authenticated, service_role;
revoke all on function public.discovery_due() from public, anon, authenticated; grant execute on function public.discovery_due() to service_role;
revoke all on function public.discovery_score(jsonb, discovery_campaigns, boolean, numeric) from public, anon, authenticated;
revoke all on function public.discovery_save(uuid, jsonb, numeric, int, jsonb, text) from public, anon, authenticated; grant execute on function public.discovery_save(uuid, jsonb, numeric, int, jsonb, text) to service_role;
revoke all on function public.set_opportunity(uuid, text, text) from public, anon; grant execute on function public.set_opportunity(uuid, text, text) to authenticated;
revoke all on function public.convert_opportunity(uuid, text, text) from public, anon; grant execute on function public.convert_opportunity(uuid, text, text) to authenticated;
revoke all on function public.discovery_housekeeping() from public, anon, authenticated; grant execute on function public.discovery_housekeeping() to service_role;

-- The bell: strong new finds, and failed runs in the last day.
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

    out := out || jsonb_build_array(jsonb_build_object('key', 'discovery_failed', 'label', 'Lead discovery runs that failed today', 'tone', 'normal', 'link', '/admin/marketing/discovery',
      'count', (select count(*) from discovery_runs where status = 'failed' and started_at > now() - interval '1 day')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'buyer_requests', 'label', 'New buyer requests', 'tone', 'normal', 'link', '/admin/marketing/wanted',
      'count', (select count(*) from buyer_requests where status = 'open' and seen_at is null)));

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


-- ============================================================
-- SECTION 46 of 58 — 20261201c_discovery_learning_REVIEW.sql
-- ============================================================
-- ============================================================
-- 46. Lead discovery learns, and every find comes ready to act on.
-- 1. The machine writes its own search phrases from the campaign and from
--    what is live (for cars: each make and model you list), in the ways
--    people write: "looking for…", "…wanted", "who has…", with the town and
--    budget. Your own phrases stay first.
-- 2. It keeps score of every phrase: searches, posts returned, buyers kept,
--    cost. New phrases are tried first, then the ones that find buyers; a
--    phrase that finds nothing after 8 searches (you can change it) is
--    retired, so money is not spent on it again.
-- 3. Spending caps hold even when campaigns run at the same time: each run
--    reserves its likely cost before it starts, one at a time.
-- 4. Every find gets: how to reach them legitimately (or a plain "no public
--    way"), a reply written from their own request and what we have, and a
--    follow-up date when you mark them contacted (on the bell when due).
-- Nothing is sent by itself. Safe to re-run.
-- ============================================================

alter table public.discovery_settings add column if not exists retire_after int not null default 8;
alter table public.discovery_settings add column if not exists reserve_usd numeric(10,4) not null default 0.06;
alter table public.discovery_runs add column if not exists query_id uuid;
alter table public.buying_opportunities add column if not exists reach text;
alter table public.buying_opportunities add column if not exists draft text;
alter table public.buying_opportunities add column if not exists follow_up_on date;

create table if not exists public.discovery_queries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references discovery_campaigns(id) on delete cascade,
  query text not null,
  origin text not null default 'generated' check (origin in ('yours', 'generated')),
  status text not null default 'active' check (status in ('active', 'retired')),
  runs int not null default 0, results int not null default 0, kept int not null default 0,
  cost_usd numeric(10,4) not null default 0,
  last_run_at timestamptz, last_kept_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists discovery_queries_one on public.discovery_queries (campaign_id, lower(query));
alter table public.discovery_queries enable row level security;
revoke all on public.discovery_queries from anon;
grant select on public.discovery_queries to authenticated;
drop policy if exists discovery_queries_staff on public.discovery_queries;
create policy discovery_queries_staff on public.discovery_queries for select to authenticated using (is_staff() or can_market());

-- The phrases for one campaign: yours first, then written from the campaign and live stock.
create or replace function public.discovery_expand(p_campaign uuid) returns int
language plpgsql security definer set search_path = public as $$
declare c discovery_campaigns; things text[] := '{}'; places text[]; t text; pl text; n int := 0; tmpl text[]; q text; b text;
begin
  select * into c from discovery_campaigns where id = p_campaign;
  if not found then return 0; end if;
  foreach q in array coalesce(c.intent_phrases, '{}') loop
    insert into discovery_queries (campaign_id, query, origin) values (c.id, left(q, 120), 'yours') on conflict do nothing;
  end loop;
  things := coalesce(c.keywords, '{}');
  if c.category = 'car' then   -- every make and model we have live
    things := things || array(select distinct trim(concat_ws(' ', nullif(page->'vehicle'->>'make', ''), nullif(page->'vehicle'->>'model', '')))
                              from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'make', '') is not null limit 10);
  end if;
  things := array(select distinct x from unnest(things) x where length(trim(x)) > 1 limit 8);
  places := case when lower(c.location) = 'zambia' then array['Zambia', 'Lusaka'] else array[c.location] end;
  b := case when c.budget_max is not null then 'K' || to_char(c.budget_max, 'FM999,999,999') end;
  tmpl := case
    when c.category = 'lunch' then array['office lunch delivery %2$s', 'looking for staff lunch catering %2$s', 'lunch supplier for our office %2$s']
    when c.mode = 'b2b' then array['looking for %1$s supplier %2$s', 'request for quotation %1$s %2$s', 'tender supply of %1$s %2$s']
    else array['looking for a %1$s %2$s', '%1$s wanted %2$s', 'who has a %1$s for sale %2$s', 'where can I buy a %1$s in %2$s', 'I need a %1$s %2$s'] end;
  foreach pl in array places loop
    foreach t in array case when c.category = 'lunch' then array['lunch'] else things end loop
      foreach q in array tmpl loop
        exit when n >= 40;
        insert into discovery_queries (campaign_id, query, origin) values (c.id, left(format(q, t, pl), 120), 'generated') on conflict do nothing;
        n := n + 1;
      end loop;
      if b is not null and c.category <> 'lunch' and n < 40 then
        insert into discovery_queries (campaign_id, query, origin) values (c.id, left(format('%s wanted budget %s %s', t, b, pl), 120), 'generated') on conflict do nothing; n := n + 1;
      end if;
    end loop;
  end loop;
  return (select count(*) from discovery_queries where campaign_id = c.id and status = 'active');
end $$;
revoke all on function public.discovery_expand(uuid) from public, anon;
grant execute on function public.discovery_expand(uuid) to authenticated, service_role;

-- New phrases first; then those that find buyers; none repeated within a day unless nothing else is left.
create or replace function public.discovery_pick_query(p_campaign uuid) returns discovery_queries
language plpgsql security definer set search_path = public as $$
declare q discovery_queries;
begin
  if not exists (select 1 from discovery_queries where campaign_id = p_campaign and status = 'active') then perform discovery_expand(p_campaign); end if;
  select * into q from discovery_queries where campaign_id = p_campaign and status = 'active'
   order by (last_run_at is null or last_run_at < now() - interval '1 day') desc, (runs = 0) desc, (origin = 'yours') desc,
            (kept + 1.0) / (runs + 2) desc, last_run_at nulls first
   limit 1;
  return q;
end $$;
revoke all on function public.discovery_pick_query(uuid) from public, anon, authenticated;

-- Starting a run, now with the phrase chosen by results and the cost reserved first.
create or replace function public.discovery_claim(p_campaign uuid, p_source text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; c discovery_campaigns; src discovery_sources; run uuid; spent numeric; cspent numeric; qq discovery_queries; reserve numeric := 0;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));   -- one claim at a time, so two runs can't both squeeze under the cap
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  select * into src from discovery_sources where key = p_source;
  if not found or src.state <> 'ready' then return jsonb_build_object('ok', false, 'why', 'That source is not available'); end if;
  if not src.enabled then return jsonb_build_object('ok', false, 'why', src.name || ' is switched off in Sources'); end if;
  if p_source = 'web_search' then reserve := s.reserve_usd; else reserve := 0.01; end if;
  if p_campaign is not null then
    select * into c from discovery_campaigns where id = p_campaign for update;
    if not found then return jsonb_build_object('ok', false, 'why', 'Campaign not found'); end if;
    if p_trigger = 'schedule' and c.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Campaign paused'); end if;
    if c.running_until > now() then return jsonb_build_object('ok', false, 'why', 'This campaign is already running. Try again in a few minutes.'); end if;
    if p_source = 'web_search' and not (p_source = any (c.sources)) then return jsonb_build_object('ok', false, 'why', 'Web search is not chosen for this campaign'); end if;
  end if;
  -- spent includes what running searches have reserved
  spent := discovery_spent(null);
  if spent + reserve > s.monthly_budget_usd then
    insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
    values (p_campaign, p_source, p_trigger, 'skipped', 'Monthly budget reached (US$' || s.monthly_budget_usd || ')', auth.uid(), now());
    if p_campaign is not null and p_trigger = 'schedule' then
      update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign;
    end if;
    return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached. Raise it in Settings or wait for next month.');
  end if;
  if p_campaign is not null then
    cspent := discovery_spent(p_campaign);
    if cspent + reserve > c.max_cost_month_usd then
      insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
      values (p_campaign, p_source, p_trigger, 'skipped', 'Campaign monthly limit reached (US$' || c.max_cost_month_usd || ')', auth.uid(), now());
      if p_trigger = 'schedule' then update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign; end if;
      return jsonb_build_object('ok', false, 'why', 'This campaign''s monthly limit is reached.');
    end if;
    if p_source = 'web_search' then
      qq := discovery_pick_query(c.id);
      if qq.id is null then return jsonb_build_object('ok', false, 'why', 'Every search phrase for this campaign has been retired. Add new phrases or bring some back.'); end if;
    end if;
    update discovery_campaigns set running_until = now() + interval '4 minutes', query_cursor = query_cursor + 1, updated_at = now() where id = c.id;
  end if;
  insert into discovery_runs (campaign_id, source, trigger, query, query_id, cost_usd, started_by)
  values (p_campaign, p_source, p_trigger, qq.query, qq.id, reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'query', qq.query, 'left_usd', round(s.monthly_budget_usd - spent - reserve, 4), 'max_age_days', s.max_age_days,
    'campaign', case when p_campaign is null then null else to_jsonb(c) - 'created_by' end);
end $$;
revoke all on function public.discovery_claim(uuid, text, text) from public, anon; grant execute on function public.discovery_claim(uuid, text, text) to authenticated, service_role;

-- When a run finishes: the phrase's record, and retirement of phrases that never find anyone.
create or replace function public.discovery_run_done() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int;
begin
  if old.status = 'running' and new.status <> 'running' and new.query_id is not null then
    select retire_after into lim from discovery_settings where id = 1;
    update discovery_queries set runs = runs + 1, results = results + coalesce(new.found, 0), kept = kept + coalesce(new.saved, 0),
      cost_usd = cost_usd + coalesce(new.cost_usd, 0), last_run_at = now(), last_kept_at = case when new.saved > 0 then now() else last_kept_at end,
      status = case when kept + coalesce(new.saved, 0) = 0 and runs + 1 >= coalesce(lim, 8) and new.status = 'ok' then 'retired' else status end
    where id = new.query_id;
  end if;
  return new;
end $$;
drop trigger if exists trg_discovery_run_done on public.discovery_runs;
create trigger trg_discovery_run_done after update of status on public.discovery_runs for each row execute function discovery_run_done();

-- Your phrases: add, retire, bring back.
create or replace function public.set_discovery_query(p_campaign uuid, p_query text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status = 'add' then
    if length(trim(coalesce(p_query, ''))) < 4 then raise exception 'Write the phrase buyers would use'; end if;
    insert into discovery_queries (campaign_id, query, origin) values (p_campaign, left(trim(p_query), 120), 'yours')
    on conflict (campaign_id, lower(query)) do update set status = 'active';
  elsif p_status = 'regenerate' then perform discovery_expand(p_campaign);
  elsif p_status in ('active', 'retired') then
    update discovery_queries set status = p_status, runs = case when p_status = 'active' then 0 else runs end, kept = case when p_status = 'active' then 0 else kept end
     where campaign_id = p_campaign and lower(query) = lower(p_query);
  else raise exception 'Unknown action'; end if;
end $$;
revoke all on function public.set_discovery_query(uuid, text, text) from public, anon; grant execute on function public.set_discovery_query(uuid, text, text) to authenticated;

-- A new or edited campaign gets its phrases straight away.
create or replace function public.discovery_campaign_saved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.intent_phrases is distinct from old.intent_phrases or new.keywords is distinct from old.keywords or new.location is distinct from old.location then
    if new.name <> 'new' then perform discovery_expand(new.id); end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_discovery_campaign_saved on public.discovery_campaigns;
create trigger trg_discovery_campaign_saved after insert or update on public.discovery_campaigns for each row execute function discovery_campaign_saved();

-- How to reach them, and a reply written from their own request and what we have.
-- Only facts from the post and our live listing. Opens with "Hi".
create or replace function public.discovery_prepare() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb := new.matches->0; what text := coalesce(nullif(trim(new.wants), ''), case when new.kind = 'car' then 'a car' else 'this' end);
begin
  new.reach := case
    when nullif(new.contact, '') is not null then 'They posted a contact: ' || new.contact
    when new.source_url ~ '^https?://' then 'No number in the post: reply on their post (open the link)'
    else 'No public way to reach them: ask whoever pasted it where they saw it' end;
  new.draft := 'Hi, I saw your post looking for ' || what || '. '
    || case when m is not null then
         'ZaMarket has a ' || (m->>'name') || ' at K' || to_char((m->>'price')::numeric, 'FM999,999,999')
         || case when nullif(m->>'over', '') is null and new.budget is not null then ', within your budget' else '' end
         || '. Photos and details: https://zamarket.shop/p/' || (m->>'slug') || '. Would you like more photos or to arrange a viewing?'
       when new.kind = 'car' then
         'We don''t have one listed right now, but we can look for one for you. Tell us the year and budget here and we will let you know when one comes in: https://zamarket.shop/find/car'
       else
         'We don''t have it listed right now. Tell us what you need here and we will let you know when it comes in: https://zamarket.shop/find/product' end;
  return new;
end $$;
drop trigger if exists trg_discovery_prepare on public.buying_opportunities;
create trigger trg_discovery_prepare before insert or update of matches, contact, wants on public.buying_opportunities for each row execute function discovery_prepare();
update buying_opportunities set wants = wants where draft is null;

-- Contacted: follow up in 2 days (on the bell when due). Replied or done: no more reminders.
create or replace function public.set_opportunity(p_id uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status not in ('new', 'contacted', 'replied', 'not_buyer', 'no_reply', 'expired', 'followed_up') then raise exception 'Unknown status'; end if;
  update buying_opportunities set
    status = case when p_status = 'followed_up' then 'contacted' else p_status end,
    follow_up_on = case when p_status in ('contacted', 'followed_up') then lusaka_date(now()) + case when p_status = 'followed_up' then 4 else 2 end else null end,
    note = coalesce(nullif(left(trim(coalesce(p_note, '')), 400), ''), note), updated_at = now()
  where id = p_id;
end $$;

-- What it costs per find and per lead, by campaign and by source (this month and all time).
create or replace function public.discovery_performance() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (is_staff() or can_market()) then null else jsonb_build_object(
    'month_start', date_trunc('month', now() at time zone 'Africa/Lusaka'),
    'by_source', (select coalesce(jsonb_agg(x), '[]') from (
        select r.source, count(*) filter (where r.status = 'ok') as runs, count(*) filter (where r.status = 'ok' and r.found = 0) as empty_runs,
               count(*) filter (where r.status = 'failed') as failed, coalesce(sum(r.cost_usd), 0) as cost,
               coalesce(sum(r.saved), 0) as kept,
               (select count(*) from buying_opportunities o where o.source = r.source and o.status = 'converted') as leads
        from discovery_runs r group by r.source) x),
    'by_campaign', (select coalesce(jsonb_agg(x), '[]') from (
        select c.id, c.name, coalesce(sum(r.cost_usd), 0) as cost, coalesce(sum(r.saved), 0) as kept,
               (select count(*) from buying_opportunities o where o.campaign_id = c.id and o.status not in ('not_buyer')) as valid,
               (select count(*) from buying_opportunities o where o.campaign_id = c.id and o.status = 'converted') as leads,
               count(r.id) filter (where r.status = 'ok') as runs
        from discovery_campaigns c left join discovery_runs r on r.campaign_id = c.id group by c.id, c.name) x)
  ) end;
$$;
revoke all on function public.discovery_performance() from public, anon; grant execute on function public.discovery_performance() to authenticated;

create or replace function public.save_discovery_settings(payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare w jsonb := payload->'weights'; b jsonb := payload->'bands';
begin
  perform discovery_staff();
  if w is not null and (select sum(v::int) from jsonb_each_text(w) e(k, v) where k in ('intent','product','budget','location','urgency','recency')) <> 100 then
    raise exception 'The weights must add up to 100';
  end if;
  if b is not null and not ((b->>'high')::int > (b->>'promising')::int and (b->>'promising')::int > (b->>'qualify')::int) then
    raise exception 'High must be above promising, and promising above needs-qualifying';
  end if;
  update discovery_settings set
    enabled = coalesce((payload->>'enabled')::boolean, enabled),
    monthly_budget_usd = least(500, greatest(0, coalesce(nullif(payload->>'monthly_budget_usd', '')::numeric, monthly_budget_usd))),
    weights = coalesce(w, weights), bands = coalesce(b, bands),
    max_age_days = least(365, greatest(3, coalesce(nullif(payload->>'max_age_days', '')::int, max_age_days))),
    retire_after = least(50, greatest(2, coalesce(nullif(payload->>'retire_after', '')::int, retire_after))),
    updated_at = now()
  where id = 1;
end $$;

-- Phrases for campaigns made before this update.
do $$ declare c record; begin for c in select id from discovery_campaigns loop perform discovery_expand(c.id); end loop; end $$;

-- The bell: found buyers due a follow-up.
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

    out := out || jsonb_build_array(jsonb_build_object('key', 'discovery_failed', 'label', 'Lead discovery runs that failed today', 'tone', 'normal', 'link', '/admin/marketing/discovery',
      'count', (select count(*) from discovery_runs where status = 'failed' and started_at > now() - interval '1 day')));

    out := out || jsonb_build_array(jsonb_build_object('key', 'buyer_requests', 'label', 'New buyer requests', 'tone', 'normal', 'link', '/admin/marketing/wanted',
      'count', (select count(*) from buyer_requests where status = 'open' and seen_at is null)));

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

-- ============================================================
-- SECTION 47 of 58 — 20261201d_discovery_pause_REVIEW.sql
-- ============================================================
-- ============================================================
-- 47. Search phrases rest instead of retiring, and costs show reserved vs actual.
-- A phrase that finds nobody 8 times in a row now rests for 30 days, then is
-- tried again (demand changes: nobody wants a Fortuner today, someone does next
-- month). A phrase that finds a buyer starts its count again.
-- Each run keeps what it reserved before starting next to what it really cost,
-- so the difference is visible.
-- Safe to re-run.
-- ============================================================

alter table public.discovery_queries add column if not exists empty_streak int not null default 0;
alter table public.discovery_queries add column if not exists paused_until timestamptz;
alter table public.discovery_queries drop constraint if exists discovery_queries_status_check;
alter table public.discovery_queries add constraint discovery_queries_status_check check (status in ('active', 'paused', 'retired'));
update public.discovery_queries set status = 'paused', paused_until = coalesce(paused_until, now() + interval '30 days') where status = 'retired';
alter table public.discovery_settings add column if not exists rest_days int not null default 30;
alter table public.discovery_runs add column if not exists reserved_usd numeric(10,4);

create or replace function public.discovery_run_reserved() returns trigger language plpgsql as $$
begin new.reserved_usd := coalesce(new.reserved_usd, new.cost_usd); return new; end $$;
drop trigger if exists trg_discovery_run_reserved on public.discovery_runs;
create trigger trg_discovery_run_reserved before insert on public.discovery_runs for each row execute function discovery_run_reserved();

create or replace function public.discovery_run_done() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int; rest int;
begin
  if old.status = 'running' and new.status <> 'running' and new.query_id is not null then
    select retire_after, rest_days into lim, rest from discovery_settings where id = 1;
    update discovery_queries set runs = runs + 1, results = results + coalesce(new.found, 0), kept = kept + coalesce(new.saved, 0),
      cost_usd = cost_usd + coalesce(new.cost_usd, 0), last_run_at = now(), last_kept_at = case when new.saved > 0 then now() else last_kept_at end,
      empty_streak = case when new.saved > 0 then 0 when new.status = 'ok' then empty_streak + 1 else empty_streak end,
      status = case when new.status = 'ok' and coalesce(new.saved, 0) = 0 and empty_streak + 1 >= coalesce(lim, 8) then 'paused' else status end,
      paused_until = case when new.status = 'ok' and coalesce(new.saved, 0) = 0 and empty_streak + 1 >= coalesce(lim, 8) then now() + make_interval(days => coalesce(rest, 30)) else paused_until end
    where id = new.query_id;
    -- rested phrases come back once their rest is over
    update discovery_queries set status = 'active', empty_streak = 0
     where campaign_id = (select campaign_id from discovery_queries where id = new.query_id) and status = 'paused' and paused_until <= now();
  end if;
  return new;
end $$;

-- Waking rested phrases also happens before choosing one.
create or replace function public.discovery_pick_query(p_campaign uuid) returns discovery_queries
language plpgsql security definer set search_path = public as $$
declare q discovery_queries;
begin
  update discovery_queries set status = 'active', empty_streak = 0 where campaign_id = p_campaign and status in ('paused', 'retired') and paused_until <= now();
  if not exists (select 1 from discovery_queries where campaign_id = p_campaign and status = 'active') then perform discovery_expand(p_campaign); end if;
  select * into q from discovery_queries where campaign_id = p_campaign and status = 'active'
   order by (last_run_at is null or last_run_at < now() - interval '1 day') desc, (runs = 0) desc, (origin = 'yours') desc,
            (kept + 1.0) / (runs + 2) desc, last_run_at nulls first
   limit 1;
  return q;
end $$;
revoke all on function public.discovery_pick_query(uuid) from public, anon, authenticated;

create or replace function public.set_discovery_query(p_campaign uuid, p_query text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status = 'add' then
    if length(trim(coalesce(p_query, ''))) < 4 then raise exception 'Write the phrase buyers would use'; end if;
    insert into discovery_queries (campaign_id, query, origin) values (p_campaign, left(trim(p_query), 120), 'yours')
    on conflict (campaign_id, lower(query)) do update set status = 'active', empty_streak = 0, paused_until = null;
  elsif p_status = 'regenerate' then perform discovery_expand(p_campaign);
  elsif p_status = 'active' then
    update discovery_queries set status = 'active', empty_streak = 0, paused_until = null where campaign_id = p_campaign and lower(query) = lower(p_query);
  elsif p_status in ('paused', 'retired') then   -- you rest it by hand: back in 30 days
    update discovery_queries set status = 'paused', paused_until = now() + make_interval(days => (select rest_days from discovery_settings where id = 1))
     where campaign_id = p_campaign and lower(query) = lower(p_query);
  else raise exception 'Unknown action'; end if;
end $$;
revoke all on function public.set_discovery_query(uuid, text, text) from public, anon; grant execute on function public.set_discovery_query(uuid, text, text) to authenticated;


-- ============================================================
-- SECTION 48 of 58 — 20261201e_abm_REVIEW.sql
-- ============================================================
-- ============================================================
-- 48. ABM: finding and winning business accounts.
-- You describe the businesses you want (an "ideal customer profile": offer,
-- area, kinds of business, their likely needs, who decides, what must be
-- checked, what rules them out). On a schedule the server:
--   1. finds businesses in that area from permitted sources (OpenStreetMap,
--      free; and businesses you add or import),
--   2. reads each one's own website for facts, each kept with its link,
--   3. scores it out of 100 with the reasons (Tier 1, 2 or 3),
--   4. writes a brief (what they do, why they fit, what is still unverified,
--      who to ask for, what to ask) and a first message built only from facts.
-- You approve before anything goes out. Email can be sent from here only after
-- you approve, with a way to opt out; WhatsApp and calls are by you. Follow-ups
-- are reminded on a schedule and stop on a reply, an opt-out, a win or a loss.
-- A reply makes them an office lead in Customer Finder. Spending shares the
-- lead discovery limit. Unknown stays unknown. Safe to re-run.
-- ============================================================

alter table public.discovery_runs add column if not exists icp_id uuid;
alter table public.discovery_settings add column if not exists abm_weights jsonb not null default '{"industry":20,"location":15,"need":25,"capacity":15,"access":10,"timing":15}';
alter table public.discovery_settings add column if not exists abm_tiers jsonb not null default '{"tier1":70,"tier2":45}';
alter table public.discovery_settings add column if not exists abm_followups int[] not null default '{3,7}';

insert into public.discovery_sources (key, name, state, enabled, cost_note, notes) values
  ('osm', 'OpenStreetMap (businesses)', 'ready', true, 'Free', 'Offices, banks, clinics, schools and other businesses mapped in the area, with their website or phone when mapped. Data © OpenStreetMap contributors. Coverage in Zambia is partial: many businesses are not mapped.'),
  ('company_site', 'Company websites', 'ready', true, 'About US$0.002 per company read', 'The business''s own website: what they do, staff size if stated, public contacts. Every fact keeps its link.'),
  ('manual_business', 'Businesses you add', 'ready', true, 'Free', 'Add one, or import a CSV (name, website, phone, area, industry).')
on conflict (key) do update set name = excluded.name, notes = excluded.notes, cost_note = excluded.cost_note;

create table if not exists public.abm_profiles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  offer text not null default 'lunch' check (offer in ('lunch', 'fleet', 'bulk', 'partnership', 'vendor')),
  pitch text,
  area text not null default 'Lusaka',
  bbox numeric[] ,                                   -- south, west, north, east
  kinds text[] not null default '{}',                -- business kinds to look for (OpenStreetMap tags, e.g. office=insurance)
  needs text[] not null default '{}',                -- needs they may have (to verify, never assumed)
  roles text[] not null default '{}',                -- who decides
  checks text[] not null default '{}',               -- what must be confirmed
  disqualify text[] not null default '{}',           -- words that rule a business out
  every_hours int not null default 24 check (every_hours between 1 and 336),
  max_cost_month_usd numeric(10,2) not null default 1,
  status text not null default 'active' check (status in ('active', 'paused')),
  cursor int not null default 0,
  next_run_at timestamptz not null default now(),
  running_until timestamptz,
  fail_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_accounts (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references abm_profiles(id) on delete set null,
  name text not null,
  name_key text not null,
  osm_ref text unique,
  domain text,
  website text,
  industry text,
  address text,
  area text,
  phone text,                                        -- only a public business number
  email text,                                        -- only a public business address
  size_note text,                                    -- only if the business states it
  facts jsonb not null default '[]',                 -- [{fact, kind, url, quote}]
  unverified text[] not null default '{}',
  score int not null default 0,
  breakdown jsonb not null default '[]',
  adjust int not null default 0,
  adjust_note text,
  tier int not null default 3 check (tier in (1, 2, 3)),
  brief jsonb,
  draft text,
  stage text not null default 'discovered' check (stage in ('discovered', 'researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved', 'sent', 'follow_up', 'replied', 'meeting', 'proposal', 'won', 'lost', 'disqualified')),
  research_tries int not null default 0,
  researched_at timestamptz,
  sent_at timestamptz,
  follow_ups int not null default 0,
  follow_up_on date,
  opted_out boolean not null default false,
  lead_id uuid references leads(id) on delete set null,
  value_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists business_accounts_name on public.business_accounts (name_key, coalesce(lower(area), ''));
create unique index if not exists business_accounts_domain on public.business_accounts (domain) where domain is not null;
create index if not exists business_accounts_work on public.business_accounts (stage, tier, score desc);

create table if not exists public.account_activities (
  id bigserial primary key,
  account_id uuid not null references business_accounts(id) on delete cascade,
  user_id uuid default auth.uid(),
  kind text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists account_activities_acc on public.account_activities (account_id, created_at desc);

alter table public.abm_profiles enable row level security;
alter table public.business_accounts enable row level security;
alter table public.account_activities enable row level security;
revoke all on public.abm_profiles, public.business_accounts, public.account_activities from anon;
grant select on public.abm_profiles, public.business_accounts, public.account_activities to authenticated;
do $$ declare t text; begin
  foreach t in array array['abm_profiles', 'business_accounts', 'account_activities'] loop
    execute format('drop policy if exists %I on public.%I', t || '_staff', t);
    execute format('create policy %I on public.%I for select to authenticated using (is_staff() or can_market())', t || '_staff', t);
  end loop;
end $$;

-- The first profile: office lunches in Lusaka. Its needs are things to check, not facts.
insert into public.abm_profiles (name, offer, pitch, area, bbox, kinds, needs, roles, checks, disqualify, every_hours)
select 'Office lunch subscriptions: Lusaka', 'lunch',
  'Homemade lunches delivered to the office, booked by the week; try one lunch first, no commitment; a late or wrong lunch is free.',
  'Lusaka', array[-15.52, 28.18, -15.30, 28.45]::numeric[],
  array['office=company', 'office=insurance', 'office=financial', 'office=telecommunication', 'office=it', 'office=ngo', 'office=government', 'office=lawyer', 'office=accountant', 'office=consulting', 'office=logistics', 'office=estate_agent', 'office=diplomatic', 'office=association', 'amenity=bank', 'amenity=clinic', 'amenity=hospital', 'amenity=university', 'amenity=college'],
  array['Staff need convenient lunch options', 'Few suitable places to eat nearby', 'Tight lunch breaks', 'Possible demand for recurring office deliveries'],
  array['Office manager', 'HR manager', 'Administration manager', 'Procurement manager', 'Business owner'],
  array['Do they already provide staff meals?', 'May staff order food in from outside?', 'Is the office inside our delivery area?', 'Roughly how many staff are in the office daily?', 'Who approves an arrangement like this?'],
  array['restaurant', 'canteen services', 'catering company', 'closed', 'permanently closed'], 24
where not exists (select 1 from public.abm_profiles);

-- ---- Team controls ---------------------------------------------------------
create or replace function public.save_abm_profile(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare pid uuid := nullif(payload->>'id', '')::uuid;
begin
  perform discovery_staff();
  if length(trim(coalesce(payload->>'name', ''))) < 3 then raise exception 'Give the profile a name'; end if;
  if pid is null then insert into abm_profiles (name) values ('new') returning id into pid;
  elsif not exists (select 1 from abm_profiles where id = pid) then raise exception 'Profile not found'; end if;
  update abm_profiles set
    name = left(trim(payload->>'name'), 80),
    offer = case when payload->>'offer' in ('lunch', 'fleet', 'bulk', 'partnership', 'vendor') then payload->>'offer' else 'lunch' end,
    pitch = nullif(left(trim(coalesce(payload->>'pitch', '')), 300), ''),
    area = coalesce(nullif(left(trim(coalesce(payload->>'area', '')), 60), ''), 'Lusaka'),
    kinds = array(select left(trim(x), 60) from jsonb_array_elements_text(coalesce(payload->'kinds', '[]')) x where trim(x) ~ '^[a-z_]+=[a-z_;]+$' limit 30),
    needs = array(select left(trim(x), 160) from jsonb_array_elements_text(coalesce(payload->'needs', '[]')) x where trim(x) <> '' limit 12),
    roles = array(select left(trim(x), 80) from jsonb_array_elements_text(coalesce(payload->'roles', '[]')) x where trim(x) <> '' limit 12),
    checks = array(select left(trim(x), 160) from jsonb_array_elements_text(coalesce(payload->'checks', '[]')) x where trim(x) <> '' limit 12),
    disqualify = array(select left(trim(x), 60) from jsonb_array_elements_text(coalesce(payload->'disqualify', '[]')) x where trim(x) <> '' limit 20),
    every_hours = least(336, greatest(1, coalesce(nullif(payload->>'every_hours', '')::int, 24))),
    max_cost_month_usd = least(100, greatest(0, coalesce(nullif(payload->>'max_cost_month_usd', '')::numeric, 1))),
    status = case when payload->>'status' = 'paused' then 'paused' else 'active' end,
    updated_at = now()
  where id = pid;
  return pid;
end $$;

create or replace function public.set_abm_profile(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status = 'delete' then delete from abm_profiles where id = p_id; return; end if;
  if p_status not in ('active', 'paused') then raise exception 'Unknown status'; end if;
  update abm_profiles set status = p_status, fail_count = 0, next_run_at = least(next_run_at, now()), updated_at = now() where id = p_id;
end $$;

-- ---- Scoring: deterministic and explained ----------------------------------
create or replace function public.abm_score(a business_accounts, p abm_profiles) returns jsonb
language plpgsql stable set search_path = public as $$
declare s discovery_settings; w jsonb; br jsonb := '[]'; total numeric := 0; pts numeric; k text; staff int;
  has_kind boolean := exists (select 1 from jsonb_array_elements(a.facts) f where f->>'kind' = 'kind');
begin
  select * into s from discovery_settings where id = 1; w := s.abm_weights;
  -- industry
  pts := case when a.industry is not null and p.kinds is not null and exists (select 1 from unnest(p.kinds) x where lower(a.industry) = lower(x) or lower(a.industry) like '%' || split_part(lower(x), '=', 2) || '%') then 1
              when a.industry is not null then 0.4 else 0 end;
  total := total + pts * (w->>'industry')::numeric; br := br || jsonb_build_object('part', 'Kind of business', 'points', round(pts * (w->>'industry')::numeric), 'of', (w->>'industry')::int, 'why', case when pts = 1 then 'One of the kinds this profile targets (' || a.industry || ')' when pts > 0 then 'A business, but not a kind this profile targets' else 'Kind of business unknown' end);
  -- location
  pts := case when a.facts @> '[{"kind":"in_area"}]' then 1 when lower(coalesce(a.address, '') || ' ' || coalesce(a.area, '')) like '%' || lower(coalesce(p.area, 'lusaka')) || '%' then 0.8 else 0 end;
  total := total + pts * (w->>'location')::numeric; br := br || jsonb_build_object('part', 'Location', 'points', round(pts * (w->>'location')::numeric), 'of', (w->>'location')::int, 'why', case when pts = 1 then 'Mapped inside ' || coalesce(p.area, 'the area') when pts > 0 then 'Address in ' || p.area else 'Location not confirmed' end);
  -- need (only facts from their own pages count)
  pts := case when a.facts @> '[{"kind":"need"}]' then 1 else 0 end;
  total := total + pts * (w->>'need')::numeric; br := br || jsonb_build_object('part', 'Evidence of need', 'points', round(pts * (w->>'need')::numeric), 'of', (w->>'need')::int, 'why', case when pts = 1 then 'Their own pages show it: ' || (select f->>'fact' from jsonb_array_elements(a.facts) f where f->>'kind' = 'need' limit 1) else 'No evidence yet: to be checked with them' end);
  -- capacity
  staff := nullif(regexp_replace(coalesce(a.size_note, ''), '[^0-9]', '', 'g'), '')::int;
  pts := case when staff >= 50 then 1 when staff >= 15 then 0.7 when a.facts @> '[{"kind":"capacity"}]' then 0.5 else 0 end;
  total := total + pts * (w->>'capacity')::numeric; br := br || jsonb_build_object('part', 'Size and capacity', 'points', round(pts * (w->>'capacity')::numeric), 'of', (w->>'capacity')::int, 'why', case when a.size_note is not null then 'They state: ' || a.size_note when pts > 0 then 'Their pages suggest an established business' else 'Size unknown (not guessed)' end);
  -- access
  pts := case when a.email is not null and a.phone is not null then 1 when a.email is not null or a.phone is not null then 0.7 when a.website is not null then 0.3 else 0 end;
  total := total + pts * (w->>'access')::numeric; br := br || jsonb_build_object('part', 'Way to reach them', 'points', round(pts * (w->>'access')::numeric), 'of', (w->>'access')::int, 'why', case when pts >= 0.7 then 'Public business contact: ' || concat_ws(', ', a.phone, a.email) when pts > 0 then 'Website only (contact form or visit)' else 'No public contact found yet' end);
  -- timing / signals
  pts := case when a.facts @> '[{"kind":"signal"}]' then 1 else 0 end;
  total := total + pts * (w->>'timing')::numeric; br := br || jsonb_build_object('part', 'Buying signal or timing', 'points', round(pts * (w->>'timing')::numeric), 'of', (w->>'timing')::int, 'why', case when pts = 1 then (select f->>'fact' from jsonb_array_elements(a.facts) f where f->>'kind' = 'signal' limit 1) else 'No signal seen' end);
  total := least(100, greatest(0, round(total) + coalesce(a.adjust, 0)));
  if coalesce(a.adjust, 0) <> 0 then br := br || jsonb_build_object('part', 'Your adjustment', 'points', a.adjust, 'of', 0, 'why', coalesce(a.adjust_note, 'Adjusted by hand')); end if;
  return jsonb_build_object('score', total, 'breakdown', br, 'tier', case when total >= (s.abm_tiers->>'tier1')::int then 1 when total >= (s.abm_tiers->>'tier2')::int then 2 else 3 end);
end $$;

-- Brief and first message from facts only. Opens with "Hi".
create or replace function public.abm_prepare(a business_accounts, p abm_profiles) returns jsonb
language plpgsql stable set search_path = public as $$
declare does text := (select f->>'fact' from jsonb_array_elements(a.facts) f where f->>'kind' = 'does' limit 1);
  offer_line text := coalesce(p.pitch, 'ZaMarket');
  ask text := case p.offer when 'lunch' then 'Could we bring one free sample lunch for whoever arranges staff meals, so you can judge it yourselves?'
                           when 'fleet' then 'Would a short call this week to hear what vehicles you need be useful?'
                           when 'vendor' then 'Would you like your products listed on ZaMarket? A short call is enough to start.'
                           else 'Would a short call this week be useful?' end;
  draft text;
begin
  draft := 'Hi ' || coalesce(nullif(a.name, ''), 'there') || ' team,' || E'\n\n'
    || 'I''m Abubakr from ZaMarket (zamarket.shop). ' || offer_line || E'\n\n'
    || ask || E'\n\n' || 'If this isn''t for you, just reply "no" and we won''t contact you again.';
  return jsonb_build_object(
    'brief', jsonb_build_object(
      'what_they_do', coalesce(does, 'Not confirmed yet: ' || coalesce(a.industry, 'a business') || coalesce(' in ' || a.area, '')),
      'why_relevant', case when a.facts @> '[{"kind":"need"}]' then 'Their own pages show a fitting need' else 'They match the profile (' || coalesce(a.industry, 'kind unknown') || ', ' || coalesce(p.area, '') || '). Needs are not confirmed.' end,
      'offer', p.pitch,
      'evidence', (select coalesce(jsonb_agg(f->>'fact'), '[]') from jsonb_array_elements(a.facts) f),
      'unverified', to_jsonb(coalesce(p.checks, '{}')),
      'ask_for', to_jsonb(coalesce(p.roles, '{}')),
      'questions', to_jsonb(coalesce(p.checks, '{}')),
      'next', case when a.email is not null then 'Approve the message, then send it by email or call ' || coalesce(a.phone, 'them')
                   when a.phone is not null then 'Approve, then call or WhatsApp ' || a.phone || ' and ask for the ' || coalesce(p.roles[1], 'office manager')
                   when a.website is not null then 'No public number or email: use the contact form on their website, or visit'
                   else 'No contact found: visit, or look them up' end),
    'draft', draft);
end $$;

-- Save businesses found by a run (server only): dedupe, score, brief, close the run.
create or replace function public.abm_save(p_run uuid, p_items jsonb, p_cost numeric, p_error text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r discovery_runs; p abm_profiles; it jsonb; a business_accounts; sc jsonb; pr jsonb; nk text; dom text; is_research boolean; n_new int := 0; n_dup int := 0; n_skip int := 0; n_upd int := 0;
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
      -- research of a business we have: add facts, fill gaps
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
    insert into account_activities (account_id, user_id, kind, detail) values (a.id, null, case when is_research then 'researched' else 'discovered' end, left(coalesce(r.source, '') || ': ' || coalesce(it->>'how', ''), 300));
  end loop;
  update discovery_runs set status = case when p_error is not null and n_new + n_upd = 0 then 'failed' else 'ok' end, found = jsonb_array_length(coalesce(p_items, '[]')),
    saved = n_new + n_upd, duplicates = n_dup, rejected = n_skip, cost_usd = greatest(0, coalesce(p_cost, 0)), error = left(p_error, 500), finished_at = now()
  where id = r.id;
  if p.id is not null and r.source <> 'manual_business' then
    update abm_profiles set running_until = null,
      fail_count = case when p_error is not null and n_new + n_upd = 0 then fail_count + 1 else 0 end,
      next_run_at = case when p_error is not null and n_new + n_upd = 0 then now() + least(interval '12 hours', interval '15 minutes' * power(2, least(fail_count, 6)))
                         -- keep going (every 20 minutes) through the kinds and the research queue; rest once a round is done
                         when r.source = 'osm' and (p.cursor % greatest(coalesce(array_length(p.kinds, 1), 1), 1)) <> 0 then now() + interval '20 minutes'
                         when exists (select 1 from business_accounts b where b.profile_id = p.id and b.website is not null and b.stage = 'discovered' and b.research_tries < 2) then now() + interval '20 minutes'
                         else now() + make_interval(hours => every_hours) end
    where id = p.id;
  end if;
  update discovery_sources set last_ok_at = case when p_error is null then now() else last_ok_at end,
    last_error = case when p_error is not null then left(p_error, 300) else last_error end, last_error_at = case when p_error is not null then now() else last_error_at end
  where key = r.source;
  return jsonb_build_object('new', n_new, 'researched', n_upd, 'duplicates', n_dup, 'skipped', n_skip);
end $$;

-- Start an ABM step (server on schedule, or the team): shared money limit, one at a time.
-- Step: 'osm' finds businesses for the next kind; 'company_site' researches up to 3 that have a website.
create or replace function public.abm_claim(p_profile uuid, p_step text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; p abm_profiles; run uuid; reserve numeric; kind text; todo jsonb;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  if not exists (select 1 from discovery_sources where key = p_step and enabled and state = 'ready') then return jsonb_build_object('ok', false, 'why', 'That source is switched off'); end if;
  select * into p from abm_profiles where id = p_profile for update;
  if not found then return jsonb_build_object('ok', false, 'why', 'Profile not found'); end if;
  if p_trigger = 'schedule' and p.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Profile paused'); end if;
  if p.running_until > now() then return jsonb_build_object('ok', false, 'why', 'Already running. Try again in a few minutes.'); end if;
  reserve := case when p_step = 'company_site' then 0.01 else 0 end;
  if discovery_spent(null) + reserve > s.monthly_budget_usd then return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached.'); end if;
  if reserve > 0 and (select coalesce(sum(cost_usd), 0) from discovery_runs where icp_id = p.id and started_at >= date_trunc('month', now() at time zone 'Africa/Lusaka') at time zone 'Africa/Lusaka') + reserve > p.max_cost_month_usd then
    return jsonb_build_object('ok', false, 'why', 'This profile''s monthly limit is reached.');
  end if;
  if p_step = 'osm' then
    if coalesce(array_length(p.kinds, 1), 0) = 0 then return jsonb_build_object('ok', false, 'why', 'Add kinds of business to the profile'); end if;
    kind := p.kinds[1 + (p.cursor % array_length(p.kinds, 1))];
    update abm_profiles set cursor = cursor + 1 where id = p.id;
  else
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'website', website, 'area', area)), '[]') into todo from (
      select id, name, website, area from business_accounts
       where profile_id = p.id and website is not null and stage = 'discovered' and research_tries < 2 and not opted_out
       order by score desc, created_at limit 3) z;
    if jsonb_array_length(todo) = 0 then return jsonb_build_object('ok', false, 'why', 'Nothing waiting to be researched (no new businesses with a website)'); end if;
    update business_accounts set research_tries = research_tries + 1 where id in (select (x->>'id')::uuid from jsonb_array_elements(todo) x);
  end if;
  update abm_profiles set running_until = now() + interval '4 minutes' where id = p.id;
  insert into discovery_runs (icp_id, source, trigger, query, cost_usd, started_by) values (p.id, p_step, case when p_trigger = 'schedule' then 'schedule' else 'manual' end, coalesce(kind, 'research'), reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'kind', kind, 'todo', todo, 'profile', to_jsonb(p));
end $$;

-- Profiles due: research waiting first, otherwise discovery of the next kind.
create or replace function public.abm_due() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'step',
           case when exists (select 1 from business_accounts a where a.profile_id = p.id and a.website is not null and a.stage = 'discovered' and a.research_tries < 2)
                 and exists (select 1 from discovery_sources where key = 'company_site' and enabled) then 'company_site' else 'osm' end)), '[]')
  from (select * from abm_profiles where status = 'active' and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now()
          and exists (select 1 from discovery_settings where id = 1 and enabled) order by next_run_at limit 2) p;
$$;

-- Add a business by hand (or a CSV row).
create or replace function public.add_business_account(p_profile uuid, payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare run uuid; res jsonb;
begin
  perform discovery_staff();
  if length(trim(coalesce(payload->>'name', ''))) < 2 then raise exception 'Enter the business name'; end if;
  insert into discovery_runs (icp_id, source, trigger, query, started_by) values (p_profile, 'manual_business', 'import', 'added by hand', auth.uid()) returning id into run;
  res := abm_save(run, jsonb_build_array(payload || jsonb_build_object('how', 'added by hand', 'facts', coalesce(payload->'facts', '[]'))), 0, null);
  return (select id from business_accounts where name_key = regexp_replace(lower(payload->>'name'), '[^a-z0-9]+', '', 'g') order by created_at desc limit 1);
end $$;

-- Working an account: every step logged.
create or replace function public.set_account_stage(p_id uuid, p_stage text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; s discovery_settings; v_lead uuid; delays int[];
begin
  perform discovery_staff();
  select * into a from business_accounts where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if p_stage not in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved', 'sent', 'follow_up', 'replied', 'meeting', 'proposal', 'won', 'lost', 'disqualified', 'opted_out') then raise exception 'Unknown stage'; end if;
  if p_stage in ('sent', 'follow_up') and a.opted_out then raise exception 'They asked not to be contacted'; end if;
  if p_stage = 'sent' and a.stage not in ('outreach_approved', 'sent', 'follow_up') then raise exception 'Approve the message first'; end if;
  select * into s from discovery_settings where id = 1; delays := coalesce(s.abm_followups, '{3,7}');
  if p_stage = 'opted_out' then
    update business_accounts set opted_out = true, stage = 'lost', follow_up_on = null, updated_at = now() where id = a.id;
  elsif p_stage = 'sent' then
    update business_accounts set stage = 'sent', sent_at = coalesce(sent_at, now()), follow_ups = 0, follow_up_on = lusaka_date(now()) + delays[1], updated_at = now() where id = a.id;
  elsif p_stage = 'follow_up' then
    -- one more follow-up; after the last one, no more reminders
    update business_accounts set stage = 'follow_up', follow_ups = a.follow_ups + 1,
      follow_up_on = case when a.follow_ups + 1 < coalesce(array_length(delays, 1), 2) then lusaka_date(now()) + delays[a.follow_ups + 2] else null end, updated_at = now() where id = a.id;
  else
    update business_accounts set stage = p_stage, follow_up_on = case when p_stage in ('replied', 'meeting', 'proposal', 'won', 'lost', 'disqualified') then null else follow_up_on end,
      value_note = case when p_stage in ('won', 'lost') then coalesce(nullif(left(trim(coalesce(p_note, '')), 300), ''), value_note) else value_note end, updated_at = now() where id = a.id;
    -- a reply makes them an office lead in Customer Finder (one place to work them)
    if p_stage in ('replied', 'meeting', 'proposal', 'won') and a.lead_id is null then
      insert into leads (name, company, phone, area, list, channel, stage, interest, notes, next_follow_up)
      values (a.name, a.name, a.phone, a.area, 'office', 'cold', 'engaged', case (select offer from abm_profiles where id = a.profile_id) when 'lunch' then 'Weekly lunch' else 'Business account' end,
              left('From ABM. ' || coalesce((a.brief->>'what_they_do'), ''), 400), lusaka_date(now()) + 1)
      returning id into v_lead;
      update business_accounts set lead_id = v_lead where id = a.id;
    end if;
  end if;
  insert into account_activities (account_id, kind, detail) values (a.id, 'stage', p_stage || coalesce(': ' || nullif(trim(p_note), ''), ''));
end $$;

-- Your judgement on a score, with the reason kept.
create or replace function public.adjust_account_score(p_id uuid, p_adjust int, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; p abm_profiles; sc jsonb;
begin
  perform discovery_staff();
  if length(trim(coalesce(p_note, ''))) < 3 then raise exception 'Say why you are adjusting it'; end if;
  update business_accounts set adjust = least(30, greatest(-30, coalesce(p_adjust, 0))), adjust_note = left(trim(p_note), 200) where id = p_id returning * into a;
  select * into p from abm_profiles where id = a.profile_id;
  sc := abm_score(a, p);
  update business_accounts set score = (sc->>'score')::int, breakdown = sc->'breakdown', tier = (sc->>'tier')::int, updated_at = now() where id = a.id;
  insert into account_activities (account_id, kind, detail) values (a.id, 'score_adjust', (case when p_adjust > 0 then '+' else '' end) || p_adjust || ': ' || trim(p_note));
end $$;

-- Edit the message before approving it.
create or replace function public.save_account_draft(p_id uuid, p_draft text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if length(trim(coalesce(p_draft, ''))) < 20 then raise exception 'The message is too short'; end if;
  update business_accounts set draft = left(trim(p_draft), 2000), stage = case when stage in ('discovered', 'researched') then 'message_ready' else stage end, updated_at = now() where id = p_id;
  insert into account_activities (account_id, kind, detail) values (p_id, 'draft', 'Message edited');
end $$;

-- Email the approved message to their public business address (queued, sent by the server).
create or replace function public.email_account(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts;
begin
  perform discovery_staff();
  select * into a from business_accounts where id = p_id;
  if not found then raise exception 'Not found'; end if;
  if a.opted_out then raise exception 'They asked not to be contacted'; end if;
  if a.email is null then raise exception 'No public email for this business'; end if;
  if a.stage not in ('outreach_approved', 'sent', 'follow_up') then raise exception 'Approve the message first'; end if;
  if exists (select 1 from account_activities where account_id = a.id and kind = 'emailed' and created_at > now() - interval '2 days') then raise exception 'Already emailed in the last 2 days'; end if;
  perform queue_email(a.email, 'abm_outreach', case (select offer from abm_profiles where id = a.profile_id) when 'lunch' then 'Lunch for your office' else 'ZaMarket' end, a.draft, '/');
  insert into account_activities (account_id, kind, detail) values (a.id, 'emailed', 'Queued to ' || a.email);
  perform set_account_stage(a.id, case when a.stage = 'outreach_approved' then 'sent' else 'follow_up' end, 'by email');
end $$;

revoke all on function public.save_abm_profile(jsonb) from public, anon; grant execute on function public.save_abm_profile(jsonb) to authenticated;
revoke all on function public.set_abm_profile(uuid, text) from public, anon; grant execute on function public.set_abm_profile(uuid, text) to authenticated;
revoke all on function public.abm_score(business_accounts, abm_profiles) from public, anon, authenticated;
revoke all on function public.abm_prepare(business_accounts, abm_profiles) from public, anon, authenticated;
revoke all on function public.abm_save(uuid, jsonb, numeric, text) from public, anon, authenticated; grant execute on function public.abm_save(uuid, jsonb, numeric, text) to service_role;
revoke all on function public.abm_claim(uuid, text, text) from public, anon; grant execute on function public.abm_claim(uuid, text, text) to authenticated, service_role;
revoke all on function public.abm_due() from public, anon, authenticated; grant execute on function public.abm_due() to service_role;
revoke all on function public.add_business_account(uuid, jsonb) from public, anon; grant execute on function public.add_business_account(uuid, jsonb) to authenticated;
revoke all on function public.set_account_stage(uuid, text, text) from public, anon; grant execute on function public.set_account_stage(uuid, text, text) to authenticated;
revoke all on function public.adjust_account_score(uuid, int, text) from public, anon; grant execute on function public.adjust_account_score(uuid, int, text) to authenticated;
revoke all on function public.save_account_draft(uuid, text) from public, anon; grant execute on function public.save_account_draft(uuid, text) to authenticated;
revoke all on function public.email_account(uuid) from public, anon; grant execute on function public.email_account(uuid) to authenticated;

-- The bell: Tier 1 businesses ready for your approval, and account follow-ups due.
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


-- ============================================================
-- SECTION 49 of 58 — 20261201f_seo_engine_REVIEW.sql
-- ============================================================
-- ============================================================
-- 49. SEO and backlinks: bringing in people who search.
--  - Landing pages built on real stock ("Toyota Fortuner for sale in Zambia",
--    "SUVs under K500,000"): suggested from what is live, what buyers ask
--    for and what Google shows you for; published only after you review
--    them, and only while enough live listings back them (no thin pages).
--  - Keywords: Google's real numbers (impressions, clicks, position) when
--    Search Console is connected; phrases from your stock and buyer requests
--    are marked as suggestions, never as search volumes.
--  - A daily check of your own pages (status, title, description, canonical,
--    structured data, content), recording problems until they are fixed.
--  - Search Console: daily search data, sitemap, and whether key pages are
--    indexed (needs a Google service account; until then it says so).
--  - Backlinks: relevant Zambian sites found and checked, a proposal for you
--    to approve, the links you win checked weekly, with the visits they send.
--  - Organic results: visits, enquiries and orders from search engines, from
--    your own visitor records.
--  - Jobs: each with its schedule, lock, retries with waiting, and history.
-- Nothing is published or sent without you. Safe to re-run.
-- ============================================================

-- ---- Jobs (shared by the SEO and backlink work) ------------------------------
create table if not exists public.automation_jobs (
  key text primary key,
  name text not null,
  every_minutes int not null,
  enabled boolean not null default true,
  next_run_at timestamptz not null default now(),
  running_until timestamptz,
  fail_count int not null default 0,
  last_ok_at timestamptz,
  last_error text,
  last_result jsonb,
  updated_at timestamptz not null default now()
);
insert into public.automation_jobs (key, name, every_minutes) values
  ('seo_audit', 'Check our own pages', 1440),
  ('seo_suggest', 'Suggest landing pages and keywords', 720),
  ('gsc_sync', 'Search Console: search data, sitemap, indexing', 1440),
  ('backlink_check', 'Check the backlinks we have', 10080),
  ('backlink_search', 'Find backlink opportunities', 10080)
on conflict (key) do update set name = excluded.name;

insert into public.discovery_sources (key, name, state, enabled, cost_note, notes) values
  ('search_console', 'Google Search Console', 'needs_credentials', false, 'Free', 'Your real Google numbers: searches you appear for, clicks, positions, and whether pages are indexed. Needs a Google service account (GSC_SERVICE_ACCOUNT_JSON on Netlify) added as a user on the zamarket.shop property.'),
  ('backlink_search', 'Backlink opportunities (web search)', 'ready', true, 'About US$0.02–0.05 per search (estimate)', 'Finds Zambian directories, blogs, associations and publications that could fairly list or mention ZaMarket. Each site is opened to check it exists and is relevant.')
on conflict (key) do update set name = excluded.name, notes = excluded.notes, cost_note = excluded.cost_note;

-- The server marks Search Console ready once its key is set.
create or replace function public.set_source_state(p_key text, p_state text) returns void
language sql security definer set search_path = public as $$
  update discovery_sources set state = p_state, enabled = case when p_state = 'ready' then true else false end where key = p_key and state <> p_state;
$$;
revoke all on function public.set_source_state(text, text) from public, anon, authenticated; grant execute on function public.set_source_state(text, text) to service_role;

-- Claim a job (server): one at a time, waits longer after failures.
create or replace function public.job_claim(p_key text, p_force boolean default false) returns boolean
language plpgsql security definer set search_path = public as $$
declare j automation_jobs;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  select * into j from automation_jobs where key = p_key for update;
  if not found or not j.enabled then return false; end if;
  if j.running_until > now() then return false; end if;
  if not p_force and j.next_run_at > now() then return false; end if;
  update automation_jobs set running_until = now() + interval '4 minutes', updated_at = now() where key = p_key;
  return true;
end $$;
create or replace function public.job_done(p_key text, p_ok boolean, p_result jsonb default null, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  update automation_jobs set running_until = null, updated_at = now(), last_result = coalesce(p_result, last_result),
    last_ok_at = case when p_ok then now() else last_ok_at end, last_error = case when p_ok then null else left(p_error, 400) end,
    fail_count = case when p_ok then 0 else fail_count + 1 end,
    next_run_at = case when p_ok then now() + make_interval(mins => every_minutes) else now() + least(interval '12 hours', interval '15 minutes' * power(2, least(fail_count, 6))) end
  where key = p_key;
  insert into automation_runs (job, ok, detail) values (p_key, p_ok, coalesce(p_result, '{}'::jsonb) || case when p_error is null then '{}'::jsonb else jsonb_build_object('error', left(p_error, 300)) end);
end $$;
create or replace function public.set_job(p_key text, p_enabled boolean, p_run_now boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  update automation_jobs set enabled = coalesce(p_enabled, enabled), fail_count = 0, next_run_at = case when p_run_now then now() else next_run_at end, updated_at = now() where key = p_key;
end $$;
revoke all on function public.job_claim(text, boolean) from public, anon; grant execute on function public.job_claim(text, boolean) to authenticated, service_role;
revoke all on function public.job_done(text, boolean, jsonb, text) from public, anon, authenticated; grant execute on function public.job_done(text, boolean, jsonb, text) to service_role;
revoke all on function public.set_job(text, boolean, boolean) from public, anon; grant execute on function public.set_job(text, boolean, boolean) to authenticated;

-- ---- Landing pages ------------------------------------------------------------
create table if not exists public.seo_landing_pages (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  kind text not null check (kind in ('cars', 'products')),
  title text not null,
  h1 text not null,
  description text not null,
  intro text,
  filter jsonb not null default '{}',
  filter_key text not null,
  faq jsonb not null default '[]',
  status text not null default 'suggested' check (status in ('suggested', 'published', 'paused', 'rejected')),
  min_items int not null default 2,
  why text,
  demand int not null default 0,
  reviewed_by uuid, reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists seo_landing_pages_filter on public.seo_landing_pages (filter_key);

-- What a landing page shows: live listings that fit its filter (public facts only).
create or replace function public.seo_items(f jsonb, p_kind text, p_limit int default 48) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'price'), '[]') from (
    select jsonb_build_object('name', p.name, 'slug', p.slug, 'price', p.price, 'image', p.images[1],
      'year', p.page->'vehicle'->>'year', 'mileage_km', p.page->'vehicle'->>'mileage_km', 'transmission', p.page->'vehicle'->>'transmission',
      'fuel', p.page->'vehicle'->>'fuel', 'location', coalesce(p.page->'vehicle'->>'location', ''), 'category', p.category) x
    from products p
    where p.status = 'published' and not coalesce(p.lunch_only, false)
      and (p.vendor_id is null or exists (select 1 from vendors v where v.id = p.vendor_id and v.status = 'approved'))
      and not (coalesce(p.tracks_stock, false) and p.fulfilment = 'in_stock' and coalesce(p.stock_available, 0) <= 0)
      and (case when p_kind = 'cars' then p.offering_type = 'vehicle' else p.offering_type is distinct from 'vehicle' end)
      and (f->>'make' is null or lower(coalesce(p.page->'vehicle'->>'make', '')) = lower(f->>'make') or lower(p.name) like '%' || lower(f->>'make') || '%')
      and (f->>'model' is null or lower(coalesce(p.page->'vehicle'->>'model', '')) like '%' || lower(f->>'model') || '%' or lower(p.name) like '%' || lower(f->>'model') || '%')
      and (f->>'body' is null or lower(coalesce(p.page->'vehicle'->>'body', '')) like lower(split_part(f->>'body', ' ', 1)) || '%')
      and (f->>'max_price' is null or p.price <= (f->>'max_price')::numeric)
      and (f->>'location' is null or lower(coalesce(p.page->'vehicle'->>'location', '')) like '%' || lower(f->>'location') || '%' or f->>'location' = 'Zambia')
      and (f->>'category' is null or lower(coalesce(p.category, '')) = lower(f->>'category'))
      and (f->>'words' is null or lower(p.name || ' ' || coalesce(p.category, '')) like '%' || lower(f->>'words') || '%')
    limit p_limit) z;
$$;
revoke all on function public.seo_items(jsonb, text, int) from public, anon, authenticated;

-- A published page, with its live listings (for the site and for search engines).
create or replace function public.landing_page(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('slug', l.slug, 'kind', l.kind, 'title', l.title, 'h1', l.h1, 'description', l.description, 'intro', l.intro, 'faq', l.faq, 'filter', l.filter,
    'items', seo_items(l.filter, l.kind), 'updated_at', l.updated_at,
    'related', (select coalesce(jsonb_agg(jsonb_build_object('slug', r.slug, 'h1', r.h1) order by r.h1), '[]') from (select * from seo_landing_pages r where r.status = 'published' and r.kind = l.kind and r.slug <> l.slug limit 12) r))
  from seo_landing_pages l where l.slug = lower(p_slug) and l.status = 'published';
$$;
revoke all on function public.landing_page(text) from public; grant execute on function public.landing_page(text) to anon, authenticated;

-- Published pages for links and the sitemap: only those that still have enough listings.
create or replace function public.landing_pages_live() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('slug', slug, 'kind', kind, 'h1', h1, 'updated_at', updated_at, 'filter', filter) order by h1), '[]')
  from seo_landing_pages l where status = 'published' and jsonb_array_length(seo_items(l.filter, l.kind, l.min_items)) >= l.min_items;
$$;
revoke all on function public.landing_pages_live() from public; grant execute on function public.landing_pages_live() to anon, authenticated;

-- Suggestions from live stock (and buyer demand): only combinations with enough listings.
create or replace function public.seo_suggest() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; k jsonb; slugv text; demandn int; band numeric;
begin
  -- makes, make + model, body types, price bands, towns
  for r in
    select 'make' as t, page->'vehicle'->>'make' as a, null::text as b, count(*) as c from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'make', '') is not null group by 2
    union all select 'model', page->'vehicle'->>'make', page->'vehicle'->>'model', count(*) from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'model', '') is not null group by 2, 3
    union all select 'body', page->'vehicle'->>'body', null, count(*) from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'body', '') is not null group by 2
  loop
    if r.c < 2 then continue; end if;
    k := case r.t when 'make' then jsonb_build_object('make', r.a, 'location', 'Zambia') when 'model' then jsonb_build_object('make', r.a, 'model', r.b, 'location', 'Zambia') else jsonb_build_object('body', r.a, 'location', 'Zambia') end;
    slugv := trim(both '-' from regexp_replace(lower(case r.t when 'make' then r.a || ' cars for sale in zambia' when 'model' then r.a || ' ' || r.b || ' for sale in zambia' else r.a || ' for sale in zambia' end), '[^a-z0-9]+', '-', 'g'));
    demandn := (select count(*) from buyer_requests q where q.status = 'open' and q.kind = 'car' and (r.t = 'body' and lower(q.body) = lower(r.a) or r.t <> 'body' and lower(q.make) = lower(r.a) and (r.t = 'make' or lower(q.model) = lower(r.b))));
    insert into seo_landing_pages (slug, kind, title, h1, description, filter, filter_key, status, why, demand, faq)
    values (slugv, 'cars',
      left(case r.t when 'make' then r.a || ' cars for sale in Zambia' when 'model' then r.a || ' ' || r.b || ' for sale in Zambia' else r.a || ' vehicles for sale in Zambia' end || ' | ZaMarket Motors', 70),
      case r.t when 'make' then r.a || ' cars for sale in Zambia' when 'model' then r.a || ' ' || r.b || ' for sale in Zambia' else r.a || ' vehicles for sale in Zambia' end,
      left('See ' || case r.t when 'make' then r.a || ' cars' when 'model' then r.a || ' ' || r.b || ' listings' else r.a || ' vehicles' end || ' for sale in Zambia on ZaMarket Motors: real photos, prices and details, viewing before you pay. Not listed yet? Tell us what you want.', 160),
      k, md5(k::text), 'suggested', r.c || ' live listings' || case when demandn > 0 then ', ' || demandn || ' buyer request' || case when demandn > 1 then 's' else '' end else '' end, demandn,
      jsonb_build_array(
        jsonb_build_object('q', 'Can I see the car before I pay?', 'a', 'Yes. Request a viewing from the listing and we arrange it with the seller.'),
        jsonb_build_object('q', 'What if the car I want is not listed?', 'a', 'Tell us on Find my car (zamarket.shop/find/car). We tell you the moment a matching car is listed.')))
    on conflict do nothing;
    if found then n := n + 1; end if;
  end loop;
  -- price bands
  foreach band in array array[150000, 250000, 350000, 500000, 750000] loop
    if (select count(*) from products where status = 'published' and offering_type = 'vehicle' and price <= band) >= 3 then
      k := jsonb_build_object('max_price', band, 'location', 'Zambia');
      insert into seo_landing_pages (slug, kind, title, h1, description, filter, filter_key, status, why, min_items, faq)
      values ('cars-under-k' || (band / 1000)::int || 'k-zambia', 'cars', 'Cars under K' || to_char(band, 'FM999,999') || ' for sale in Zambia | ZaMarket Motors', 'Cars under K' || to_char(band, 'FM999,999') || ' in Zambia',
        left('Cars for sale in Zambia priced up to K' || to_char(band, 'FM999,999') || ': real listings with photos and details on ZaMarket Motors. Tell us your budget and we look for you.', 160),
        k, md5(k::text), 'suggested', (select count(*) from products where status = 'published' and offering_type = 'vehicle' and price <= band) || ' live listings', 3, '[]')
      on conflict do nothing;
      if found then n := n + 1; end if;
    end if;
  end loop;
  -- product departments with enough stock
  for r in select category as a, count(*) as c from products where status = 'published' and offering_type is distinct from 'vehicle' and not coalesce(lunch_only, false) and nullif(category, '') is not null group by 1 loop
    if r.c < 4 then continue; end if;
    k := jsonb_build_object('category', r.a);
    insert into seo_landing_pages (slug, kind, title, h1, description, filter, filter_key, status, why, min_items)
    values (trim(both '-' from regexp_replace(lower('buy ' || r.a || ' in lusaka'), '[^a-z0-9]+', '-', 'g')), 'products', left(r.a || ' in Lusaka | ZaMarket', 70), r.a || ' in Lusaka',
      left('Shop ' || lower(r.a) || ' from approved local sellers in Lusaka on ZaMarket. Order online; we confirm by phone before delivery.', 160), k, md5(k::text), 'suggested', r.c || ' live listings', 4)
    on conflict do nothing;
    if found then n := n + 1; end if;
  end loop;
  -- pages whose listings are gone go quiet (out of the sitemap; the page still offers Find my car)
  return jsonb_build_object('suggested', n);
end $$;
revoke all on function public.seo_suggest() from public, anon, authenticated; grant execute on function public.seo_suggest() to service_role;

create or replace function public.save_landing_page(payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare l seo_landing_pages; st text := payload->>'status'; n int;
begin
  perform discovery_staff();
  select * into l from seo_landing_pages where id = (payload->>'id')::uuid for update;
  if not found then raise exception 'Page not found'; end if;
  if st is not null and st not in ('suggested', 'published', 'paused', 'rejected') then raise exception 'Unknown status'; end if;
  update seo_landing_pages set
    title = coalesce(nullif(left(trim(payload->>'title'), 70), ''), title),
    h1 = coalesce(nullif(left(trim(payload->>'h1'), 90), ''), h1),
    description = coalesce(nullif(left(trim(payload->>'description'), 160), ''), description),
    intro = case when payload ? 'intro' then nullif(left(trim(payload->>'intro'), 1500), '') else intro end,
    faq = case when jsonb_typeof(payload->'faq') = 'array' then payload->'faq' else faq end,
    updated_at = now()
  where id = l.id returning * into l;
  if st = 'published' then
    -- the eligibility check: enough live listings, an introduction written or checked by you
    n := jsonb_array_length(seo_items(l.filter, l.kind, l.min_items));
    if n < l.min_items then raise exception 'Only % live listing(s) fit this page; it needs at least %. A page with too little on it would hurt, not help.', n, l.min_items; end if;
    if length(coalesce(l.intro, '')) < 120 then raise exception 'Write (or check) an introduction of at least two sentences before publishing: what buyers should know, in your words.'; end if;
    update seo_landing_pages set status = 'published', reviewed_by = auth.uid(), reviewed_at = now() where id = l.id;
  elsif st is not null then
    update seo_landing_pages set status = st where id = l.id;
  end if;
end $$;
revoke all on function public.save_landing_page(jsonb) from public, anon; grant execute on function public.save_landing_page(jsonb) to authenticated;

-- ---- Keywords ----------------------------------------------------------------
create table if not exists public.keyword_opportunities (
  id uuid primary key default gen_random_uuid(),
  phrase text not null,
  phrase_key text not null unique,
  category text, location text,
  intent text check (intent in ('informational', 'commercial', 'transactional', 'navigational')),
  source text not null check (source in ('search_console', 'stock', 'demand')),
  impressions int, clicks int, ctr numeric(6,4), position numeric(6,2),
  period_end date,
  live_matches int,
  landing_slug text,
  action text,
  status text not null default 'new' check (status in ('new', 'planned', 'done', 'ignored')),
  updated_at timestamptz not null default now()
);

create or replace function public.keyword_intent(p text) returns text language sql immutable as $$
  select case
    when p ~* '(zamarket)' then 'navigational'
    when p ~* '(for sale|buy|price|prices|cheap|deliver|delivery|order|near me|shop|wanted|under k|under [0-9])' then 'transactional'
    when p ~* '(best|vs|versus|review|compare|which|top )' then 'commercial'
    when p ~* '(how|what|why|when|guide|tips|check)' then 'informational'
    else 'commercial' end;
$$;

-- Phrases from your stock and buyer requests are suggestions (no volumes are claimed).
create or replace function public.seo_refresh_keywords() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; ph text;
begin
  for r in select distinct trim(concat_ws(' ', page->'vehicle'->>'make', page->'vehicle'->>'model')) as t from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'make', '') is not null loop
    foreach ph in array array[lower(r.t) || ' for sale in zambia', lower(r.t) || ' for sale lusaka', lower(r.t) || ' price in zambia'] loop
      insert into keyword_opportunities (phrase, phrase_key, category, location, intent, source)
      values (ph, regexp_replace(ph, '[^a-z0-9]+', '', 'g'), 'cars', 'Zambia', keyword_intent(ph), 'stock')
      on conflict (phrase_key) do nothing; if found then n := n + 1; end if;
    end loop;
  end loop;
  for r in select lower(trim(concat_ws(' ', make, model, case when make is null and model is null then body end))) as t, count(*) c from buyer_requests where kind = 'car' and status = 'open' group by 1 loop
    if coalesce(r.t, '') = '' then continue; end if;
    ph := r.t || ' for sale in zambia';
    insert into keyword_opportunities (phrase, phrase_key, category, location, intent, source, action)
    values (ph, regexp_replace(ph, '[^a-z0-9]+', '', 'g'), 'cars', 'Zambia', 'transactional', 'demand', r.c || ' buyer request(s) for this')
    on conflict (phrase_key) do update set action = excluded.action, updated_at = now(); n := n + 1;
  end loop;
  -- which ones already have a live landing page, and what to do
  update keyword_opportunities k set
    landing_slug = (select l.slug from seo_landing_pages l where l.status = 'published' and replace(l.slug, '-', '') like '%' || regexp_replace(regexp_replace(k.phrase, '(for sale|price|in|lusaka|zambia)', '', 'g'), '[^a-z0-9]+', '', 'g') || '%' limit 1),
    live_matches = (select count(*) from products p where p.status = 'published' and lower(p.name) like '%' || split_part(k.phrase, ' ', 1) || '%'),
    action = coalesce(case
      when k.source = 'search_console' and k.impressions >= 50 and coalesce(k.ctr, 0) < 0.02 then 'Seen often, rarely clicked: improve the title and description of the page that ranks'
      when k.source = 'search_console' and k.position between 8 and 20 then 'On page 1–2: strengthen the page (more listings, a better introduction, links to it)'
      else null end, k.action, case when exists (select 1 from seo_landing_pages l where l.status = 'published' and l.filter->>'make' is not null and k.phrase like lower(l.filter->>'make') || '%') then 'Has a landing page' else 'No page yet: publish a landing page when enough listings fit' end),
    updated_at = now();
  return jsonb_build_object('keywords', n);
end $$;
revoke all on function public.seo_refresh_keywords() from public, anon, authenticated; grant execute on function public.seo_refresh_keywords() to service_role;

-- ---- Search Console data -----------------------------------------------------
create table if not exists public.search_performance (
  day date not null, page text not null, query text not null,
  clicks int not null, impressions int not null, ctr numeric(6,4), position numeric(6,2),
  primary key (day, page, query)
);
create table if not exists public.seo_pages (
  url text primary key,
  http_status int, title text, description text, canonical text, robots text,
  has_structured_data boolean, structured_types text[], words int, h1 text,
  index_status text, index_checked_at timestamptz,
  impressions_28d int, clicks_28d int, position_28d numeric(6,2),
  checked_at timestamptz
);
create table if not exists public.seo_issues (
  id bigserial primary key,
  url text not null, kind text not null, severity text not null check (severity in ('high', 'medium', 'low')),
  detail text, status text not null default 'open' check (status in ('open', 'fixed')),
  first_seen timestamptz not null default now(), last_seen timestamptz not null default now(), fixed_at timestamptz,
  unique (url, kind)
);

-- Server: save what the page check found; problems not seen again are marked fixed.
create or replace function public.seo_save_audit(p_pages jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pg jsonb; iss jsonb; urls text[] := '{}'; n_open int; n_new int := 0;
begin
  for pg in select * from jsonb_array_elements(coalesce(p_pages, '[]')) loop
    urls := urls || (pg->>'url');
    insert into seo_pages (url, http_status, title, description, canonical, robots, has_structured_data, structured_types, words, h1, checked_at)
    values (pg->>'url', (pg->>'status')::int, left(pg->>'title', 200), left(pg->>'description', 300), left(pg->>'canonical', 300), left(pg->>'robots', 60),
            (pg->>'ld')::boolean, array(select jsonb_array_elements_text(coalesce(pg->'ld_types', '[]'))), (pg->>'words')::int, left(pg->>'h1', 200), now())
    on conflict (url) do update set http_status = excluded.http_status, title = excluded.title, description = excluded.description, canonical = excluded.canonical,
      robots = excluded.robots, has_structured_data = excluded.has_structured_data, structured_types = excluded.structured_types, words = excluded.words, h1 = excluded.h1, checked_at = now();
    for iss in select * from jsonb_array_elements(coalesce(pg->'issues', '[]')) loop
      insert into seo_issues (url, kind, severity, detail) values (pg->>'url', iss->>'kind', iss->>'severity', left(iss->>'detail', 300))
      on conflict (url, kind) do update set last_seen = now(), detail = excluded.detail, severity = excluded.severity, status = 'open', fixed_at = null;
      n_new := n_new + 1;
    end loop;
    update seo_issues set status = 'fixed', fixed_at = now() where url = pg->>'url' and status = 'open'
      and kind not in (select x->>'kind' from jsonb_array_elements(coalesce(pg->'issues', '[]')) x);
  end loop;
  select count(*) into n_open from seo_issues where status = 'open';
  return jsonb_build_object('pages', coalesce(array_length(urls, 1), 0), 'issues_seen', n_new, 'open', n_open);
end $$;
revoke all on function public.seo_save_audit(jsonb) from public, anon, authenticated; grant execute on function public.seo_save_audit(jsonb) to service_role;

-- Server: Search Console rows (by day, page and query), and keywords from them (Google's own numbers).
create or replace function public.seo_save_gsc(p_rows jsonb, p_index jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; n int := 0;
begin
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    insert into search_performance (day, page, query, clicks, impressions, ctr, position)
    values ((r->>'day')::date, left(r->>'page', 300), left(r->>'query', 200), (r->>'clicks')::int, (r->>'impressions')::int, (r->>'ctr')::numeric, (r->>'position')::numeric)
    on conflict (day, page, query) do update set clicks = excluded.clicks, impressions = excluded.impressions, ctr = excluded.ctr, position = excluded.position;
    n := n + 1;
  end loop;
  insert into keyword_opportunities (phrase, phrase_key, intent, source, impressions, clicks, ctr, position, period_end)
  select query, regexp_replace(lower(query), '[^a-z0-9]+', '', 'g'), keyword_intent(query), 'search_console', sum(impressions), sum(clicks),
         case when sum(impressions) > 0 then round(sum(clicks)::numeric / sum(impressions), 4) end, round(sum(position * impressions) / nullif(sum(impressions), 0), 2), max(day)
  from search_performance where day > current_date - 28 and length(regexp_replace(lower(query), '[^a-z0-9]+', '', 'g')) > 2 group by query
  on conflict (phrase_key) do update set source = 'search_console', impressions = excluded.impressions, clicks = excluded.clicks, ctr = excluded.ctr, position = excluded.position, period_end = excluded.period_end, updated_at = now();
  update seo_pages s set impressions_28d = x.i, clicks_28d = x.c, position_28d = x.p
  from (select page, sum(impressions)::int i, sum(clicks)::int c, round(sum(position * impressions) / nullif(sum(impressions), 0), 2) p from search_performance where day > current_date - 28 group by page) x
  where x.page = s.url;
  for r in select * from jsonb_array_elements(coalesce(p_index, '[]')) loop
    insert into seo_pages (url, index_status, index_checked_at) values (r->>'url', left(r->>'status', 80), now())
    on conflict (url) do update set index_status = excluded.index_status, index_checked_at = now();
    if r->>'status' not ilike '%indexed%' or r->>'status' ilike '%not indexed%' then
      insert into seo_issues (url, kind, severity, detail) values (r->>'url', 'not_indexed', 'high', 'Google says: ' || (r->>'status'))
      on conflict (url, kind) do update set last_seen = now(), detail = excluded.detail, status = 'open', fixed_at = null;
    else update seo_issues set status = 'fixed', fixed_at = now() where url = r->>'url' and kind = 'not_indexed' and status = 'open'; end if;
  end loop;
  perform seo_refresh_keywords();
  return jsonb_build_object('rows', n, 'inspected', jsonb_array_length(coalesce(p_index, '[]')));
end $$;
revoke all on function public.seo_save_gsc(jsonb, jsonb) from public, anon, authenticated; grant execute on function public.seo_save_gsc(jsonb, jsonb) to service_role;

create or replace function public.set_keyword(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status not in ('new', 'planned', 'done', 'ignored') then raise exception 'Unknown status'; end if;
  update keyword_opportunities set status = p_status, updated_at = now() where id = p_id;
end $$;
revoke all on function public.set_keyword(uuid, text) from public, anon; grant execute on function public.set_keyword(uuid, text) to authenticated;

-- ---- Backlinks ----------------------------------------------------------------
create table if not exists public.backlink_prospects (
  id uuid primary key default gen_random_uuid(),
  domain text not null unique,
  site_name text, url text not null,
  category text check (category in ('directory', 'automotive', 'publication', 'blog', 'association', 'vendor', 'education', 'partner', 'other')),
  evidence text, evidence_quote text,
  contact text,
  resource text,
  draft text,
  score int not null default 0,
  status text not null default 'new' check (status in ('new', 'approved', 'contacted', 'replied', 'won', 'declined', 'not_relevant')),
  follow_up_on date,
  found_by text not null default 'web_search',
  discovered_at timestamptz not null default now(),
  verified_at timestamptz,
  updated_at timestamptz not null default now()
);
create table if not exists public.backlinks (
  id uuid primary key default gen_random_uuid(),
  referring_page text not null unique,
  referring_domain text not null,
  target_url text,
  anchor text,
  rel text,
  status text not null default 'unchecked' check (status in ('unchecked', 'active', 'lost', 'unreachable')),
  first_seen timestamptz,
  last_checked timestamptz,
  prospect_id uuid references backlink_prospects(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Server: save prospects found (each opened and checked by the server first).
create or replace function public.backlink_save(p_run uuid, p_items jsonb, p_cost numeric, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare it jsonb; n int := 0; d int := 0; dom text;
begin
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    dom := lower(regexp_replace(regexp_replace(it->>'url', '^https?://(www\.)?', ''), '/.*$', ''));
    if dom = '' or dom like '%zamarket.shop' then continue; end if;
    insert into backlink_prospects (domain, site_name, url, category, evidence, evidence_quote, contact, resource, score, verified_at)
    values (dom, left(it->>'site_name', 120), left(it->>'url', 400), case when it->>'category' in ('directory', 'automotive', 'publication', 'blog', 'association', 'vendor', 'education', 'partner') then it->>'category' else 'other' end,
            left(it->>'why', 300), left(it->>'quote', 300), left(nullif(it->>'contact', ''), 160), left(it->>'resource', 200), coalesce((it->>'score')::int, 0), now())
    on conflict (domain) do nothing;
    if found then n := n + 1; else d := d + 1; end if;
  end loop;
  update backlink_prospects set draft = 'Hi ' || coalesce(site_name, domain) || ' team,' || E'\n\n'
      || 'I run ZaMarket (zamarket.shop), a Lusaka marketplace for cars, local products and office lunches from sellers we review before they join. '
      || case category when 'directory' then 'Could ZaMarket be listed in your directory? Our details are on zamarket.shop/about.'
                       when 'automotive' then 'We publish real car listings with photos and a free Find my car service (zamarket.shop/find/car) that your readers may find useful. Would you consider mentioning or linking to it?'
                       when 'publication' then 'If you ever cover local online shopping, buying a car or small sellers in Lusaka, we are happy to share real numbers and stories.'
                       else 'We think ' || coalesce(resource, 'zamarket.shop') || ' could be useful to your readers. Would you consider linking to it?' end
      || E'\n\n' || 'No payment is involved and no obligation. Thank you for reading.'
   where draft is null;
  if p_run is not null then
    update discovery_runs set status = case when p_error is not null and n = 0 then 'failed' else 'ok' end, found = jsonb_array_length(coalesce(p_items, '[]')), saved = n, duplicates = d,
      cost_usd = greatest(0, coalesce(p_cost, 0)), error = left(p_error, 500), finished_at = now() where id = p_run;
  end if;
  return jsonb_build_object('new', n, 'duplicates', d);
end $$;
revoke all on function public.backlink_save(uuid, jsonb, numeric, text) from public, anon, authenticated; grant execute on function public.backlink_save(uuid, jsonb, numeric, text) to service_role;

-- Start a backlink search: shared money limit and lock (like lead discovery).
create or replace function public.backlink_claim(p_query text, p_trigger text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s discovery_settings; run uuid; reserve numeric;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));
  select * into s from discovery_settings where id = 1; reserve := s.reserve_usd;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  if not exists (select 1 from discovery_sources where key = 'backlink_search' and enabled and state = 'ready') then return jsonb_build_object('ok', false, 'why', 'Backlink search is switched off'); end if;
  if discovery_spent(null) + reserve > s.monthly_budget_usd then return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached.'); end if;
  insert into discovery_runs (source, trigger, query, cost_usd, started_by) values ('backlink_search', case when p_trigger = 'schedule' then 'schedule' else 'manual' end, p_query, reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run);
end $$;
revoke all on function public.backlink_claim(text, text) from public, anon; grant execute on function public.backlink_claim(text, text) to authenticated, service_role;

-- Server: results of checking known links.
create or replace function public.backlink_checked(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; n int := 0;
begin
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    update backlinks set status = r->>'status', anchor = coalesce(left(r->>'anchor', 200), anchor), rel = coalesce(left(r->>'rel', 60), rel), target_url = coalesce(left(r->>'target', 300), target_url),
      first_seen = case when r->>'status' = 'active' then coalesce(first_seen, now()) else first_seen end, last_checked = now()
    where id = (r->>'id')::uuid;
    n := n + 1;
  end loop;
  return jsonb_build_object('checked', n);
end $$;
revoke all on function public.backlink_checked(jsonb) from public, anon, authenticated; grant execute on function public.backlink_checked(jsonb) to service_role;

create or replace function public.set_backlink_prospect(p_id uuid, p_status text, p_draft text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if p_status not in ('new', 'approved', 'contacted', 'replied', 'won', 'declined', 'not_relevant') then raise exception 'Unknown status'; end if;
  update backlink_prospects set status = p_status, draft = coalesce(nullif(left(trim(coalesce(p_draft, '')), 2000), ''), draft),
    follow_up_on = case when p_status = 'contacted' then current_date + 7 else null end, updated_at = now() where id = p_id;
end $$;
-- A link you were given: recorded, then checked by the server (it must really be on their page).
create or replace function public.add_backlink(p_page text, p_prospect uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare id uuid;
begin
  perform discovery_staff();
  if p_page !~ '^https?://[^/]+' then raise exception 'Paste the full address of the page that links to us'; end if;
  insert into backlinks (referring_page, referring_domain, prospect_id) values (left(p_page, 400), lower(regexp_replace(regexp_replace(p_page, '^https?://(www\.)?', ''), '/.*$', '')), p_prospect)
  on conflict (referring_page) do update set status = 'unchecked' returning backlinks.id into id;
  update automation_jobs set next_run_at = now() where key = 'backlink_check';
  if p_prospect is not null then update backlink_prospects set status = 'won', updated_at = now() where backlink_prospects.id = p_prospect; end if;
  return id;
end $$;
revoke all on function public.set_backlink_prospect(uuid, text, text) from public, anon; grant execute on function public.set_backlink_prospect(uuid, text, text) to authenticated;
revoke all on function public.add_backlink(text, uuid) from public, anon; grant execute on function public.add_backlink(text, uuid) to authenticated;

-- ---- Organic results, from your own visitor records -----------------------------
create or replace function public.seo_overview(p_days int default 28) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (is_staff() or can_market()) then null else jsonb_build_object(
    'organic', (select jsonb_build_object(
        'visits', count(*) filter (where kind = 'visit'), 'product_views', count(*) filter (where kind in ('view', 'product')),
        'enquiries', count(*) filter (where kind in ('enquiry', 'whatsapp', 'call', 'request')), 'orders', count(*) filter (where kind = 'order'))
      from traffic_events where channel = 'search' and created_at > now() - make_interval(days => p_days)),
    'all_visits', (select count(*) from traffic_events where kind = 'visit' and created_at > now() - make_interval(days => p_days)),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'visits', v) order by d), '[]') from (
        select (created_at at time zone 'Africa/Lusaka')::date d, count(*) v from traffic_events where channel = 'search' and kind = 'visit' and created_at > now() - make_interval(days => p_days) group by 1) x),
    'referrals', (select coalesce(jsonb_agg(jsonb_build_object('site', from_site, 'visits', n) order by n desc), '[]') from (
        select from_site, count(*) n from traffic_events where kind = 'visit' and from_site is not null and created_at > now() - make_interval(days => p_days) group by 1 order by 2 desc limit 15) x),
    'gsc', (select jsonb_build_object('last_day', max(day), 'clicks', sum(clicks) filter (where day > current_date - 28), 'impressions', sum(impressions) filter (where day > current_date - 28)) from search_performance),
    'jobs', (select coalesce(jsonb_agg(to_jsonb(j) order by j.key), '[]') from automation_jobs j)
  ) end;
$$;
revoke all on function public.seo_overview(int) from public, anon; grant execute on function public.seo_overview(int) to authenticated;

-- Visits each known backlink sends (from the referring site recorded on each visit).
create or replace function public.backlinks_with_visits() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (is_staff() or can_market()) then null else coalesce(jsonb_agg(to_jsonb(b) || jsonb_build_object('visits_90d',
    (select count(*) from traffic_events t where t.kind = 'visit' and t.from_site is not null and lower(t.from_site) like '%' || b.referring_domain and t.created_at > now() - interval '90 days')) order by b.created_at desc), '[]') end
  from backlinks b;
$$;
revoke all on function public.backlinks_with_visits() from public, anon; grant execute on function public.backlinks_with_visits() to authenticated;

do $$ declare t text; begin
  foreach t in array array['automation_jobs', 'seo_landing_pages', 'keyword_opportunities', 'search_performance', 'seo_pages', 'seo_issues', 'backlink_prospects', 'backlinks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_staff', t);
    execute format('create policy %I on public.%I for select to authenticated using (is_staff() or can_market())', t || '_staff', t);
  end loop;
end $$;

-- First suggestions straight away (from what is live now).
do $$ begin perform public.seo_suggest(); perform public.seo_refresh_keywords(); end $$;


-- ============================================================
-- SECTION 50 of 58 — 20261201g_machine_complete_REVIEW.sql
-- ============================================================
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


-- ============================================================
-- SECTION 51 of 58 — 20261201h_live_repairs_REVIEW.sql
-- ============================================================
-- ============================================================
-- 51. Live-test repairs: reliability, honest results, cost control.
-- Root causes found in the first live tests, and what changed:
--  * Runs "stopped before finishing" / "aborted due to timeout": searches ran
--    inside 10–30 second server requests and schedules. They now run in a
--    background worker (up to 15 minutes); see netlify/worker.js.
--  * "Unusable AI answer": answers were cut off by a small output limit (a
--    reasoning model spends part of it thinking). Larger limit, low reasoning
--    effort, and cut-off answers keep their complete items.
--  * Costs above the reservation: the model could run several paid searches
--    in one call. Now capped (2 by default), pages read at low depth, and the
--    reservation follows what runs really cost.
--  * "UPDATE requires a WHERE clause" (page and keyword suggestions, and the
--    Search Console sync that calls it): an update without a filter, blocked
--    by Supabase's safety setting. Fixed with a real filter.
--  * "ON CONFLICT DO UPDATE cannot affect row a second time" (Search Console):
--    two Google queries that differ only in case or punctuation became the same
--    keyword in one statement. Now combined first; the sync is repeatable.
--  * Fortuner campaign searching for Jaguar and Land Rover: phrases were
--    generated from all cars in stock. Now only from the campaign's own targets.
--  * Keywords only about cars: only cars were used. Now every department,
--    product, lunch and product requests too.
--  * Page check warnings that did not apply (Product data on Find my car, a
--    noindex on a listing that is not public): the check now knows page types,
--    and only public listings are queued for checking.
-- Safe to re-run.
-- ============================================================

-- ---- Every run records what happened ------------------------------------------
alter table public.discovery_runs add column if not exists outcome text;
alter table public.discovery_runs add column if not exists diag jsonb;
alter table public.discovery_runs add column if not exists cost_basis text;
alter table public.discovery_settings add column if not exists reserve_read_usd numeric(10,4) not null default 0.02;
alter table public.automation_jobs add column if not exists last_attempt_at timestamptz;
alter table public.automation_jobs add column if not exists last_status text;
alter table public.automation_jobs add column if not exists last_duration_ms int;
-- phrases that keep finding nobody rest sooner (was 8 empty runs)
update public.discovery_settings set retire_after = 4 where id = 1 and retire_after = 8;

-- The reservation for the next run follows what runs really cost: a little
-- above the most expensive of the last 20 (never below a floor). Concurrent
-- runs therefore can't push spending past the limit by underestimating.
create or replace function public.machine_reserve_refresh() returns void
language plpgsql security definer set search_path = public as $$
declare web numeric; reading numeric;
begin
  select max(cost_usd) into web from (select cost_usd from discovery_runs where status <> 'running' and cost_basis = 'usage'
     and source in ('web_search', 'abm_web', 'backlink_search') order by started_at desc limit 20) x;
  select max(cost_usd) into reading from (select cost_usd from discovery_runs where status <> 'running' and cost_basis = 'usage'
     and source in ('company_site', 'paste', 'csv') order by started_at desc limit 20) x;
  update discovery_settings set
    reserve_usd = greatest(0.03, least(2, round(coalesce(web, 0) * 1.25, 4)), case when web is null then reserve_usd else 0 end),
    reserve_read_usd = greatest(0.01, least(1, round(coalesce(reading, 0) * 1.25, 4)), case when reading is null then reserve_read_usd else 0 end),
    updated_at = now()
  where id = 1;
end $$;
revoke all on function public.machine_reserve_refresh() from public, anon, authenticated;

-- Server: what a run found and how its cost was worked out.
--   outcome: ok · partial · no_search_results · no_candidates · all_rejected ·
--            timeout · provider_error · cut_off · empty_answer · refused · parse_failed
--   basis:   usage (from OpenAI's figures) · reserved (no figures: it may have
--            been billed, so the reserved amount is counted) · free
create or replace function public.run_note(p_run uuid, p_outcome text, p_diag jsonb, p_basis text) returns void
language plpgsql security definer set search_path = public as $$
declare r discovery_runs; extra numeric := 0; recent int; empty int;
begin
  select * into r from discovery_runs where id = p_run for update;
  if not found then return; end if;
  if p_basis = 'reserved' and coalesce(r.reserved_usd, 0) > r.cost_usd then extra := r.reserved_usd - r.cost_usd; end if;
  update discovery_runs set outcome = left(p_outcome, 40), cost_basis = case when p_basis in ('usage', 'reserved', 'free') then p_basis end,
    cost_usd = cost_usd + extra,
    diag = coalesce(p_diag, '{}') || case when r.reserved_usd is not null and r.cost_usd + extra > r.reserved_usd then jsonb_build_object('overran_reservation_by', round(r.cost_usd + extra - r.reserved_usd, 4)) else '{}' end
  where id = p_run;
  if extra > 0 and r.query_id is not null then update discovery_queries set cost_usd = cost_usd + extra where id = r.query_id; end if;
  if p_basis = 'usage' then perform machine_reserve_refresh(); end if;
  -- a campaign whose last 6 searches all found nobody rests for a day (no money spent on nothing)
  if r.campaign_id is not null then
    select count(*), count(*) filter (where saved = 0) into recent, empty from (
      select saved from discovery_runs where campaign_id = r.campaign_id and status in ('ok', 'failed') and trigger <> 'import' order by started_at desc limit 6) x;
    if recent = 6 and empty = 6 then
      update discovery_campaigns set next_run_at = greatest(next_run_at, now() + interval '24 hours') where id = r.campaign_id;
      update discovery_runs set diag = coalesce(diag, '{}') || jsonb_build_object('campaign_rests', 'The last 6 searches found nobody: this campaign rests 24 hours. Try new phrases.') where id = p_run;
    end if;
  end if;
end $$;
revoke all on function public.run_note(uuid, text, jsonb, text) from public, anon, authenticated; grant execute on function public.run_note(uuid, text, jsonb, text) to service_role;

-- Runs the worker never finished (a crash, a deploy) are closed after 10
-- minutes, with the reserved amount counted, since OpenAI may have billed it.
create or replace function public.discovery_housekeeping() returns void
language sql security definer set search_path = public as $$
  update buying_opportunities set status = 'expired', updated_at = now() where status = 'new' and expires_at <= now();
  update discovery_campaigns set running_until = null where running_until < now() - interval '10 minutes';
  update discovery_runs set status = 'failed', error = 'Stopped before finishing (no answer from the worker in 10 minutes)', outcome = 'timeout',
    cost_basis = 'reserved', cost_usd = greatest(cost_usd, coalesce(reserved_usd, 0)), finished_at = now()
  where status = 'running' and started_at < now() - interval '10 minutes';
  update abm_profiles set running_until = null where running_until < now() - interval '10 minutes';
  update automation_jobs set running_until = null, last_status = 'timeout', last_error = 'Stopped before finishing', fail_count = fail_count + 1,
    next_run_at = now() + least(interval '12 hours', interval '15 minutes' * power(2, least(fail_count, 6)))
  where running_until is not null and running_until < now() - interval '6 minutes';
$$;

-- ---- Jobs: attempted, succeeded, and how ---------------------------------------

create or replace function public.job_claim(p_key text, p_force boolean default false) returns boolean
language plpgsql security definer set search_path = public as $$
declare j automation_jobs;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  select * into j from automation_jobs where key = p_key for update;
  if not found or not j.enabled then return false; end if;
  if j.running_until > now() then return false; end if;
  if not p_force and j.next_run_at > now() then return false; end if;
  -- the worker may take a few minutes (a search, 25 pages): a 6-minute lock, then it counts as timed out
  update automation_jobs set running_until = now() + interval '6 minutes', last_attempt_at = now(), last_status = 'running', updated_at = now() where key = p_key;
  return true;
end $$;
create or replace function public.job_done(p_key text, p_ok boolean, p_result jsonb default null, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
declare st text := coalesce(nullif(p_result->>'status', ''), case when p_ok then 'ok' else 'failed' end);
begin
  if st not in ('ok', 'partial', 'no_results', 'no_data', 'skipped', 'failed', 'timeout') then st := case when p_ok then 'ok' else 'failed' end; end if;
  update automation_jobs set running_until = null, updated_at = now(), last_result = coalesce(p_result, last_result), last_status = st,
    last_duration_ms = case when last_attempt_at is not null then (extract(epoch from now() - last_attempt_at) * 1000)::int end,
    last_ok_at = case when p_ok and st <> 'skipped' then now() else last_ok_at end, last_error = case when p_ok then null else left(p_error, 400) end,
    fail_count = case when p_ok then 0 else fail_count + 1 end,
    next_run_at = case when p_ok then now() + make_interval(mins => every_minutes) else now() + least(interval '12 hours', interval '15 minutes' * power(2, least(fail_count, 6))) end
  where key = p_key;
  insert into automation_runs (job, ok, detail) values (p_key, p_ok, coalesce(p_result, '{}'::jsonb) || jsonb_build_object('status', st) || case when p_error is null then '{}'::jsonb else jsonb_build_object('error', left(p_error, 300)) end);
end $$;
revoke all on function public.job_claim(text, boolean) from public, anon; grant execute on function public.job_claim(text, boolean) to authenticated, service_role;
revoke all on function public.job_done(text, boolean, jsonb, text) from public, anon, authenticated; grant execute on function public.job_done(text, boolean, jsonb, text) to service_role;

-- The database jobs record their status the same way.
create or replace function public.run_sql_jobs() returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text; res jsonb; out jsonb := '{}'; j automation_jobs; s discovery_settings;
begin
  select * into s from discovery_settings where id = 1;
  foreach k in array array['acq_attribute', 'content_discover', 'daily_briefing'] loop
    select * into j from automation_jobs where key = k and enabled and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now() for update skip locked;
    if not found then continue; end if;
    update automation_jobs set running_until = now() + interval '4 minutes', last_attempt_at = now(), last_status = 'running' where key = k;
    begin
      res := case k when 'acq_attribute' then acq_attribute(120) when 'content_discover' then content_discover() else daily_briefing_run() end;
      perform job_done(k, true, res || jsonb_build_object('status', 'ok'), null);
      if k = 'daily_briefing' then
        update automation_jobs set next_run_at = ((lusaka_date(now()) + 1)::timestamp + make_interval(hours => coalesce(s.briefing_hour, 6))) at time zone 'Africa/Lusaka' where key = k;
      end if;
      out := out || jsonb_build_object(k, res);
    exception when others then
      perform job_done(k, false, jsonb_build_object('status', 'failed'), sqlerrm);
      out := out || jsonb_build_object(k, jsonb_build_object('error', sqlerrm));
    end;
  end loop;
  -- a stuck job counts as timed out (and the bell says so)
  perform discovery_housekeeping();
  return out;
end $$;
revoke all on function public.run_sql_jobs() from public, anon, authenticated;

-- ---- Lead discovery: phrases stay on the campaign's own targets ---------------
create or replace function public.discovery_expand(p_campaign uuid) returns int
language plpgsql security definer set search_path = public as $$
declare c discovery_campaigns; things text[] := '{}'; places text[]; t text; pl text; n int := 0; tmpl text[]; q text; b text;
begin
  select * into c from discovery_campaigns where id = p_campaign;
  if not found then return 0; end if;
  foreach q in array coalesce(c.intent_phrases, '{}') loop
    insert into discovery_queries (campaign_id, query, origin) values (c.id, left(q, 120), 'yours') on conflict do nothing;
  end loop;
  things := coalesce(c.keywords, '{}');
  -- only a car campaign with no named targets uses the makes and models in stock
  if c.category = 'car' and coalesce(array_length(c.keywords, 1), 0) = 0 then
    things := things || array(select distinct trim(concat_ws(' ', nullif(page->'vehicle'->>'make', ''), nullif(page->'vehicle'->>'model', '')))
                              from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'make', '') is not null limit 10);
  end if;
  things := array(select distinct x from unnest(things) x where length(trim(x)) > 1 limit 8);
  places := case when lower(c.location) = 'zambia' then array['Zambia', 'Lusaka'] else array[c.location] end;
  b := case when c.budget_max is not null then 'K' || to_char(c.budget_max, 'FM999,999,999') end;
  tmpl := case
    when c.category = 'lunch' then array['office lunch delivery %2$s', 'looking for staff lunch catering %2$s', 'lunch supplier for our office %2$s']
    when c.mode = 'b2b' then array['looking for %1$s supplier %2$s', 'request for quotation %1$s %2$s', 'tender supply of %1$s %2$s']
    else array['looking for a %1$s %2$s', '%1$s wanted %2$s', 'who has a %1$s for sale %2$s', 'where can I buy a %1$s in %2$s', 'I need a %1$s %2$s'] end;
  foreach pl in array places loop
    foreach t in array case when c.category = 'lunch' then array['lunch'] else things end loop
      foreach q in array tmpl loop
        exit when n >= 40;
        insert into discovery_queries (campaign_id, query, origin) values (c.id, left(format(q, t, pl), 120), 'generated') on conflict do nothing;
        n := n + 1;
      end loop;
      if b is not null and c.category <> 'lunch' and n < 40 then
        insert into discovery_queries (campaign_id, query, origin) values (c.id, left(format('%s wanted budget %s %s', t, b, pl), 120), 'generated') on conflict do nothing; n := n + 1;
      end if;
    end loop;
  end loop;
  return (select count(*) from discovery_queries where campaign_id = c.id and status = 'active');
end $$;
revoke all on function public.discovery_expand(uuid) from public, anon;
grant execute on function public.discovery_expand(uuid) to authenticated, service_role;

-- Phrases already generated off target (other makes) are retired.
update public.discovery_queries q set status = 'retired', paused_until = null
from public.discovery_campaigns c
where q.campaign_id = c.id and q.origin = 'generated' and q.status <> 'retired' and coalesce(array_length(c.keywords, 1), 0) > 0
  and not exists (select 1 from unnest(c.keywords) k, regexp_split_to_table(lower(k), '[^a-z0-9]+') w
                  where length(w) > 2 and w not in ('for', 'and', 'the', 'car', 'cars', 'sale', 'buy') and lower(q.query) like '%' || w || '%');

-- ABM: web search for businesses rests 3 days after 4 empty searches in a row for a profile.
create or replace function public.abm_web_resting(p_profile uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select count(*) = 4 and count(*) filter (where saved = 0) = 4 and max(started_at) > now() - interval '3 days'
  from (select saved, started_at from discovery_runs where icp_id = p_profile and source = 'abm_web' and status <> 'running' order by started_at desc limit 4) x;
$$;
revoke all on function public.abm_web_resting(uuid) from public, anon, authenticated;

-- ---- Backlink opportunities: how to get the link, and how sure we are ---------
alter table public.backlink_prospects add column if not exists submit_url text;
alter table public.backlink_prospects add column if not exists how_to text;
alter table public.backlink_prospects add column if not exists verification text;
alter table public.backlink_prospects add column if not exists run_id uuid;

-- ---- Claims: reservations follow real costs (company websites and pasted posts too) ----
create or replace function public.discovery_claim(p_campaign uuid, p_source text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; c discovery_campaigns; src discovery_sources; run uuid; spent numeric; cspent numeric; qq discovery_queries; reserve numeric := 0;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));   -- one claim at a time, so two runs can't both squeeze under the cap
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  select * into src from discovery_sources where key = p_source;
  if not found or src.state <> 'ready' then return jsonb_build_object('ok', false, 'why', 'That source is not available'); end if;
  if not src.enabled then return jsonb_build_object('ok', false, 'why', src.name || ' is switched off in Sources'); end if;
  if p_source = 'web_search' then reserve := s.reserve_usd; else reserve := s.reserve_read_usd; end if;   -- both follow what runs really cost
  if p_campaign is not null then
    select * into c from discovery_campaigns where id = p_campaign for update;
    if not found then return jsonb_build_object('ok', false, 'why', 'Campaign not found'); end if;
    if p_trigger = 'schedule' and c.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Campaign paused'); end if;
    if c.running_until > now() then return jsonb_build_object('ok', false, 'why', 'This campaign is already running. Try again in a few minutes.'); end if;
    if p_source = 'web_search' and not (p_source = any (c.sources)) then return jsonb_build_object('ok', false, 'why', 'Web search is not chosen for this campaign'); end if;
  end if;
  -- spent includes what running searches have reserved
  spent := discovery_spent(null);
  if spent + reserve > s.monthly_budget_usd then
    insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
    values (p_campaign, p_source, p_trigger, 'skipped', 'Monthly budget reached (US$' || s.monthly_budget_usd || ')', auth.uid(), now());
    if p_campaign is not null and p_trigger = 'schedule' then
      update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign;
    end if;
    return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached. Raise it in Settings or wait for next month.');
  end if;
  if p_campaign is not null then
    cspent := discovery_spent(p_campaign);
    if cspent + reserve > c.max_cost_month_usd then
      insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
      values (p_campaign, p_source, p_trigger, 'skipped', 'Campaign monthly limit reached (US$' || c.max_cost_month_usd || ')', auth.uid(), now());
      if p_trigger = 'schedule' then update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign; end if;
      return jsonb_build_object('ok', false, 'why', 'This campaign''s monthly limit is reached.');
    end if;
    if p_source = 'web_search' then
      qq := discovery_pick_query(c.id);
      if qq.id is null then return jsonb_build_object('ok', false, 'why', 'Every search phrase for this campaign has been retired. Add new phrases or bring some back.'); end if;
    end if;
    update discovery_campaigns set running_until = now() + interval '4 minutes', query_cursor = query_cursor + 1, updated_at = now() where id = c.id;
  end if;
  insert into discovery_runs (campaign_id, source, trigger, query, query_id, cost_usd, started_by)
  values (p_campaign, p_source, p_trigger, qq.query, qq.id, reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'query', qq.query, 'left_usd', round(s.monthly_budget_usd - spent - reserve, 4), 'max_age_days', s.max_age_days,
    'campaign', case when p_campaign is null then null else to_jsonb(c) - 'created_by' end);
end $$;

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
  reserve := case p_step when 'company_site' then s.reserve_read_usd * jsonb_array_length(todo) when 'abm_web' then s.reserve_usd when 'abm_people' then s.reserve_usd * jsonb_array_length(todo) else 0 end;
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

create or replace function public.abm_due() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'step',
           case when exists (select 1 from business_accounts a where a.profile_id = p.id and a.website is not null and a.stage = 'discovered' and a.research_tries < 2)
                 and exists (select 1 from discovery_sources where key = 'company_site' and enabled) then 'company_site'
                when abm_people_waiting(p.id) then 'abm_people'
                when exists (select 1 from discovery_sources where key = 'abm_web' and enabled and state = 'ready')
                 and (p.last_step = 'osm' or not exists (select 1 from discovery_sources where key = 'osm' and enabled))
                 and not abm_web_resting(p.id) then 'abm_web'
                else 'osm' end)), '[]')
  from (select * from abm_profiles where status = 'active' and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now()
          and exists (select 1 from discovery_settings where id = 1 and enabled) order by next_run_at limit 2) p;
$$;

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
    and lower(trim(p.keyword)) = c.keyword;   -- only a published article for exactly this phrase: opening the writer, or a draft, changes nothing
  return jsonb_build_object('opportunities', n, 'open', (select count(*) from content_opportunities where status = 'new'));
end $$;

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

    out := out || jsonb_build_array(jsonb_build_object('key', 'jobs_failed', 'label', 'Automatic jobs that failed or timed out', 'tone', 'urgent', 'link', '/admin/marketing/briefing',
      'count', (select count(*) from automation_jobs where enabled and last_status in ('failed', 'timeout'))));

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

create or replace function public.backlink_save(p_run uuid, p_items jsonb, p_cost numeric, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare it jsonb; n int := 0; d int := 0; dom text;
begin
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    dom := lower(regexp_replace(regexp_replace(it->>'url', '^https?://(www\.)?', ''), '/.*$', ''));
    if dom = '' or dom like '%zamarket.shop' then continue; end if;
    insert into backlink_prospects (domain, site_name, url, category, evidence, evidence_quote, contact, resource, score, verified_at, submit_url, how_to, verification, run_id)
    values (dom, left(it->>'site_name', 120), left(it->>'url', 400), case when it->>'category' in ('directory', 'automotive', 'publication', 'blog', 'association', 'vendor', 'education', 'partner') then it->>'category' else 'other' end,
            left(it->>'why', 300), left(it->>'quote', 300), left(nullif(it->>'contact', ''), 160), left(it->>'resource', 200), coalesce((it->>'score')::int, 0),
            case when it->>'verification' = 'verified' then now() end, left(nullif(it->>'submit_url', ''), 400), left(it->>'how', 200),
            case when it->>'verification' in ('verified', 'page_loads') then it->>'verification' else 'page_loads' end, p_run)
    on conflict (domain) do nothing;
    if found then n := n + 1; else d := d + 1; end if;
  end loop;
  update backlink_prospects set draft = 'Hi ' || coalesce(site_name, domain) || ' team,' || E'\n\n'
      || 'I run ZaMarket (zamarket.shop), a Lusaka marketplace for cars, local products and office lunches from sellers we review before they join. '
      || case category when 'directory' then 'Could ZaMarket be listed in your directory? Our details are on zamarket.shop/about.'
                       when 'automotive' then 'We publish real car listings with photos and a free Find my car service (zamarket.shop/find/car) that your readers may find useful. Would you consider mentioning or linking to it?'
                       when 'publication' then 'If you ever cover local online shopping, buying a car or small sellers in Lusaka, we are happy to share real numbers and stories.'
                       else 'We think ' || coalesce(resource, 'zamarket.shop') || ' could be useful to your readers. Would you consider linking to it?' end
      || E'\n\n' || 'No payment is involved and no obligation. Thank you for reading.'
   where draft is null;
  if p_run is not null then
    update discovery_runs set status = case when p_error is not null and n = 0 then 'failed' else 'ok' end, found = jsonb_array_length(coalesce(p_items, '[]')), saved = n, duplicates = d,
      cost_usd = greatest(0, coalesce(p_cost, 0)), error = left(p_error, 500), finished_at = now() where id = p_run;
  end if;
  return jsonb_build_object('new', n, 'duplicates', d);
end $$;
-- ---- Search Console: repeatable, combined before saving, totals as Google shows them --
create table if not exists public.search_totals (
  day date primary key,
  clicks int not null, impressions int not null, ctr numeric(6,4), position numeric(6,2),
  synced_at timestamptz not null default now()
);
alter table public.search_totals enable row level security;
revoke all on public.search_totals from anon;
grant select on public.search_totals to authenticated;
drop policy if exists search_totals_staff on public.search_totals;
create policy search_totals_staff on public.search_totals for select to authenticated using (is_staff() or can_market());

create or replace function public.seo_save_gsc(p_rows jsonb, p_index jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; n int := 0;
begin
  -- rows for the same day, page and query (after trimming) are combined first, so one statement never touches a row twice
  insert into search_performance (day, page, query, clicks, impressions, ctr, position)
  select d, pg, q, sum(c)::int, sum(i)::int, case when sum(i) > 0 then round(sum(c)::numeric / sum(i), 4) end, round(sum(pos * i) / nullif(sum(i), 0), 2)
  from (select (x->>'day')::date d, left(x->>'page', 300) pg, left(x->>'query', 200) q, coalesce((x->>'clicks')::numeric, 0) c, coalesce((x->>'impressions')::numeric, 0) i, coalesce((x->>'position')::numeric, 0) pos
        from jsonb_array_elements(coalesce(p_rows, '[]')) x where x->>'day' is not null and x->>'page' is not null and x->>'query' is not null) y
  group by d, pg, q
  on conflict (day, page, query) do update set clicks = excluded.clicks, impressions = excluded.impressions, ctr = excluded.ctr, position = excluded.position;
  get diagnostics n = row_count;
  -- keywords: queries that differ only in case or punctuation are one keyword
  insert into keyword_opportunities (phrase, phrase_key, intent, source, impressions, clicks, ctr, position, period_end)
  select (array_agg(query order by imp desc))[1], k, keyword_intent((array_agg(query order by imp desc))[1]), 'search_console', sum(imp), sum(clk),
         case when sum(imp) > 0 then round(sum(clk)::numeric / sum(imp), 4) end, round(sum(posw) / nullif(sum(imp), 0), 2), max(last_day)
  from (select query, regexp_replace(lower(query), '[^a-z0-9]+', '', 'g') k, sum(impressions) imp, sum(clicks) clk, sum(position * impressions) posw, max(day) last_day
        from search_performance where day > current_date - 28 group by query) z
  where length(k) > 2 group by k
  on conflict (phrase_key) do update set source = 'search_console', impressions = excluded.impressions, clicks = excluded.clicks, ctr = excluded.ctr, position = excluded.position, period_end = excluded.period_end, updated_at = now();
  update seo_pages s set impressions_28d = x.i, clicks_28d = x.c, position_28d = x.p
  from (select page, sum(impressions)::int i, sum(clicks)::int c, round(sum(position * impressions) / nullif(sum(impressions), 0), 2) p from search_performance where day > current_date - 28 group by page) x
  where x.page = s.url;
  for r in select * from jsonb_array_elements(coalesce(p_index, '[]')) loop
    insert into seo_pages (url, index_status, index_checked_at) values (r->>'url', left(r->>'status', 80), now())
    on conflict (url) do update set index_status = excluded.index_status, index_checked_at = now();
    if r->>'status' not ilike '%indexed%' or r->>'status' ilike '%not indexed%' then
      insert into seo_issues (url, kind, severity, detail) values (r->>'url', 'not_indexed', 'high', 'Google says: ' || (r->>'status'))
      on conflict (url, kind) do update set last_seen = now(), detail = excluded.detail, status = 'open', fixed_at = null;
    else update seo_issues set status = 'fixed', fixed_at = now() where url = r->>'url' and kind = 'not_indexed' and status = 'open'; end if;
  end loop;
  perform seo_refresh_keywords();
  return jsonb_build_object('rows', n, 'received', jsonb_array_length(coalesce(p_rows, '[]')), 'inspected', jsonb_array_length(coalesce(p_index, '[]')));
end $$;
revoke all on function public.seo_save_gsc(jsonb, jsonb) from public, anon, authenticated; grant execute on function public.seo_save_gsc(jsonb, jsonb) to service_role;

create or replace function public.seo_save_gsc_totals(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into search_totals (day, clicks, impressions, ctr, position, synced_at)
  select (x->>'day')::date, max((x->>'clicks')::numeric)::int, max((x->>'impressions')::numeric)::int, max((x->>'ctr')::numeric), max((x->>'position')::numeric), now()
  from jsonb_array_elements(coalesce(p_rows, '[]')) x where x->>'day' is not null group by 1
  on conflict (day) do update set clicks = excluded.clicks, impressions = excluded.impressions, ctr = excluded.ctr, position = excluded.position, synced_at = now();
  get diagnostics n = row_count;
  return jsonb_build_object('days', n, 'impressions_28d', (select coalesce(sum(impressions), 0) from search_totals where day > current_date - 30), 'clicks_28d', (select coalesce(sum(clicks), 0) from search_totals where day > current_date - 30));
end $$;
revoke all on function public.seo_save_gsc_totals(jsonb) from public, anon, authenticated; grant execute on function public.seo_save_gsc_totals(jsonb) to service_role;

-- ---- Keywords across every department, clearly labelled ------------------------
alter table public.keyword_opportunities drop constraint if exists keyword_opportunities_source_check;
alter table public.keyword_opportunities add constraint keyword_opportunities_source_check check (source in ('search_console', 'stock', 'demand'));

-- Suggestions (no search volume claimed) from cars, products, departments, lunch
-- and buyer requests; Google's own queries (measured) are never overwritten.
create or replace function public.seo_refresh_keywords() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; ph text; cat text;
begin
  -- cars: make and model
  for r in select distinct trim(concat_ws(' ', page->'vehicle'->>'make', page->'vehicle'->>'model')) as t from products where status = 'published' and offering_type = 'vehicle' and nullif(page->'vehicle'->>'make', '') is not null loop
    foreach ph in array array[lower(r.t) || ' for sale in zambia', lower(r.t) || ' for sale lusaka', lower(r.t) || ' price in zambia'] loop
      insert into keyword_opportunities (phrase, phrase_key, category, location, intent, source)
      values (ph, regexp_replace(ph, '[^a-z0-9]+', '', 'g'), 'cars', 'Zambia', keyword_intent(ph), 'stock')
      on conflict (phrase_key) do nothing; if found then n := n + 1; end if;
    end loop;
  end loop;
  -- product departments with live public stock (cakes, food, electronics…)
  for r in select category as t, count(*) c from products p where status = 'published' and offering_type is distinct from 'vehicle' and not coalesce(lunch_only, false) and nullif(category, '') is not null
             and (vendor_id is null or exists (select 1 from vendors v where v.id = p.vendor_id and v.status = 'approved')) group by 1 loop
    foreach ph in array array['buy ' || lower(r.t) || ' in lusaka', lower(r.t) || ' delivery lusaka', 'best ' || lower(r.t) || ' in lusaka'] loop
      insert into keyword_opportunities (phrase, phrase_key, category, location, intent, source, live_matches)
      values (ph, regexp_replace(ph, '[^a-z0-9]+', '', 'g'), r.t, 'Lusaka', keyword_intent(ph), 'stock', r.c)
      on conflict (phrase_key) do nothing; if found then n := n + 1; end if;
    end loop;
  end loop;
  -- products sold by name (three or more words are too specific to be searched)
  for r in select distinct lower(regexp_replace(name, '\s*[-–(].*$', '')) as t, category from products p where status = 'published' and offering_type is distinct from 'vehicle' and not coalesce(lunch_only, false)
             and (vendor_id is null or exists (select 1 from vendors v where v.id = p.vendor_id and v.status = 'approved')) limit 60 loop
    if array_length(regexp_split_to_array(trim(r.t), '\s+'), 1) > 3 or length(r.t) < 4 then continue; end if;
    ph := r.t || ' price in lusaka';
    insert into keyword_opportunities (phrase, phrase_key, category, location, intent, source)
    values (ph, regexp_replace(ph, '[^a-z0-9]+', '', 'g'), coalesce(r.category, 'products'), 'Lusaka', keyword_intent(ph), 'stock')
    on conflict (phrase_key) do nothing; if found then n := n + 1; end if;
  end loop;
  -- lunch, when weekly lunch is on sale
  if exists (select 1 from meal_deals where status = 'published') then
    foreach ph in array array['office lunch delivery lusaka', 'staff lunch catering lusaka', 'weekly lunch plan lusaka'] loop
      insert into keyword_opportunities (phrase, phrase_key, category, location, intent, source)
      values (ph, regexp_replace(ph, '[^a-z0-9]+', '', 'g'), 'lunch', 'Lusaka', keyword_intent(ph), 'stock')
      on conflict (phrase_key) do nothing; if found then n := n + 1; end if;
    end loop;
  end if;
  -- what buyers asked for (cars and products)
  for r in select kind, lower(trim(coalesce(nullif(concat_ws(' ', make, model), ''), case when kind = 'car' then body end, left(wants, 40)))) as t, count(*) c from buyer_requests where status = 'open' group by 1, 2 loop
    if coalesce(r.t, '') = '' then continue; end if;
    ph := r.t || case when r.kind = 'car' then ' for sale in zambia' else ' lusaka' end;
    cat := case when r.kind = 'car' then 'cars' else 'products' end;
    insert into keyword_opportunities (phrase, phrase_key, category, location, intent, source, action)
    values (ph, regexp_replace(ph, '[^a-z0-9]+', '', 'g'), cat, 'Zambia', 'transactional', 'demand', r.c || ' open buyer request(s) for this')
    on conflict (phrase_key) do update set action = excluded.action, updated_at = now() where keyword_opportunities.source <> 'search_console';
    n := n + 1;
  end loop;
  -- which ones already have a live landing page, and what to do (every keyword not hidden)
  update keyword_opportunities k set
    landing_slug = (select l.slug from seo_landing_pages l where l.status = 'published' and replace(l.slug, '-', '') like '%' || regexp_replace(regexp_replace(k.phrase, '(for sale|price|in|lusaka|zambia|buy|delivery|best)', '', 'g'), '[^a-z0-9]+', '', 'g') || '%' limit 1),
    live_matches = coalesce(k.live_matches, (select count(*) from products p where p.status = 'published' and lower(p.name) like '%' || split_part(k.phrase, ' ', 1) || '%')),
    action = coalesce(case
      when k.source = 'search_console' and k.impressions >= 50 and coalesce(k.ctr, 0) < 0.02 then 'Seen often, rarely clicked: improve the title and description of the page that ranks'
      when k.source = 'search_console' and k.position between 8 and 20 then 'On page 1–2: strengthen the page (more listings, a better introduction, links to it)'
      else null end, k.action, case when exists (select 1 from seo_landing_pages l where l.status = 'published' and (l.filter->>'make' is not null and k.phrase like lower(l.filter->>'make') || '%' or l.filter->>'category' is not null and k.phrase like '%' || lower(l.filter->>'category') || '%')) then 'Has a landing page' else 'No page yet: a landing page is suggested when enough listings fit' end),
    updated_at = now()
  where k.status <> 'ignored';
  return jsonb_build_object('keywords', n);
end $$;
revoke all on function public.seo_refresh_keywords() from public, anon, authenticated; grant execute on function public.seo_refresh_keywords() to service_role;

-- ---- Page checks: only listings the public can see ------------------------------
create or replace function public.seo_check_product(p_id uuid) returns int
language plpgsql security definer set search_path = public as $$
declare p products; v_url text; iss jsonb := '[]'; v jsonb; desc_len int; n int; public_ok boolean;
begin
  select * into p from products where id = p_id;
  if not found then return 0; end if;
  v_url := product_url(p);
  public_ok := p.status = 'published' and not coalesce(p.lunch_only, false)
    and (p.vendor_id is null or exists (select 1 from vendors where id = p.vendor_id and status = 'approved'));
  if not public_ok then
    -- not a public page (draft, lunch-only, seller not approved): nothing for search engines to check
    update seo_issues set status = 'fixed', fixed_at = now() where seo_issues.url = v_url and status = 'open';
    delete from seo_check_queue where url = v_url;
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
  insert into seo_check_queue (url, product_id) values (v_url, p.id) on conflict (url) do update set queued_at = now(), checked_at = null;
  n := jsonb_array_length(iss);
  return n;
end $$;
revoke all on function public.seo_check_product(uuid) from public, anon, authenticated;

-- Warnings raised under the old one-size rules are closed; the next check re-raises any that still apply.
update public.seo_issues set status = 'fixed', fixed_at = now() where status = 'open' and kind = 'no_product_data';
update public.seo_issues set status = 'fixed', fixed_at = now() where status = 'open' and kind in ('thin', 'short_description', 'no_h1');
-- non-public listings out of the queue, and their issues closed
do $$ declare p record; begin
  for p in select id from public.products where status = 'published' and (coalesce(lunch_only, false) or (vendor_id is not null and not exists (select 1 from public.vendors v where v.id = vendor_id and v.status = 'approved'))) loop
    perform public.seo_check_product(p.id);
  end loop;
end $$;

-- ---- Costs: what each engine spent, what was wasted, cost per useful result -----
create or replace function public.machine_costs(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return jsonb_build_object('days', p_days, 'engines', (select coalesce(jsonb_agg(x order by x->>'engine'), '[]') from (
    select jsonb_build_object('engine', e,
      'runs', count(*), 'spent', round(coalesce(sum(cost_usd), 0), 4),
      'failed_runs', count(*) filter (where status = 'failed'), 'failed_spend', round(coalesce(sum(cost_usd) filter (where status = 'failed'), 0), 4),
      'empty_runs', count(*) filter (where status = 'ok' and saved = 0), 'empty_spend', round(coalesce(sum(cost_usd) filter (where status = 'ok' and saved = 0), 0), 4),
      'unconfirmed_spend', round(coalesce(sum(cost_usd) filter (where cost_basis = 'reserved'), 0), 4),
      'useful', case e
        when 'discovery' then (select count(*) from buying_opportunities b where b.discovered_at >= since and b.status <> 'not_buyer')
        when 'abm' then (select count(*) from business_accounts a where a.created_at >= since and (a.tier <= 2 or a.stage not in ('discovered', 'researched', 'disqualified')))
        when 'backlink' then (select count(*) from backlink_prospects b where b.discovered_at >= since and b.verification = 'verified' and b.status <> 'not_relevant')
        else 0 end,
      'useful_label', case e when 'discovery' then 'qualified buyers' when 'abm' then 'Tier 1–2 business accounts' when 'backlink' then 'verified backlink opportunities' else 'results' end) x
    from (select engine_of(source, icp_id) e, * from discovery_runs where started_at >= since and status <> 'skipped') r
    group by e) y),
    'outcomes', (select coalesce(jsonb_object_agg(o, c), '{}') from (select coalesce(outcome, status) o, count(*) c from discovery_runs where started_at >= since group by 1) z));
end $$;
revoke all on function public.machine_costs(int) from public, anon; grant execute on function public.machine_costs(int) to authenticated;

-- ---- SEO overview: Google's totals as Search Console shows them, and the sync state --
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
    'gsc', (select jsonb_build_object(
        'last_day', (select max(day) from search_totals), 'days', (select count(*) from search_totals where day > current_date - 30),
        'clicks', (select sum(clicks) from search_totals where day > current_date - 30), 'impressions', (select sum(impressions) from search_totals where day > current_date - 30),
        'query_rows', (select count(*) from search_performance where day > current_date - 30),
        'sync_status', j.last_status, 'sync_at', j.last_attempt_at, 'sync_ok_at', j.last_ok_at, 'sync_error', j.last_error, 'sync_result', j.last_result,
        'connected', exists (select 1 from discovery_sources where key = 'search_console' and state = 'ready'))
      from automation_jobs j where j.key = 'gsc_sync'),
    'jobs', (select coalesce(jsonb_agg(to_jsonb(j) order by j.key), '[]') from automation_jobs j),
    'queue', (select count(*) from seo_check_queue where checked_at is null)
  ) end;
$$;
revoke all on function public.seo_overview(int) from public, anon; grant execute on function public.seo_overview(int) to authenticated;

revoke all on function public.discovery_claim(uuid, text, text) from public, anon; grant execute on function public.discovery_claim(uuid, text, text) to authenticated, service_role;
revoke all on function public.abm_claim(uuid, text, text) from public, anon; grant execute on function public.abm_claim(uuid, text, text) to authenticated, service_role;
revoke all on function public.abm_due() from public, anon, authenticated; grant execute on function public.abm_due() to service_role;
revoke all on function public.backlink_save(uuid, jsonb, numeric, text) from public, anon, authenticated; grant execute on function public.backlink_save(uuid, jsonb, numeric, text) to service_role;

-- First pass now: reservations from real costs so far, keywords across departments.
do $$ begin
  perform public.machine_reserve_refresh();
  perform public.seo_refresh_keywords();
end $$;


-- ============================================================
-- SECTION 52 of 58 — 20261201i_osm_reliability_REVIEW.sql
-- ============================================================
-- ============================================================
-- 52. Business lists and OpenStreetMap, reliably.
--  * A list of businesses (our columns, or an Overpass Turbo export of
--    OpenStreetMap) is imported in one go, into the same steps as businesses
--    the machine finds: scored, briefed, researched, decision-makers, approval,
--    follow-ups. Duplicates across every source are skipped.
--  * When a provider is unavailable (OpenStreetMap busy or blocking), the
--    source pauses itself for 12 hours instead of being asked again and again;
--    any source that fails 3 runs in a row pauses for 6 hours. The pause and
--    its reason show in Sources, and nothing is attempted while it lasts.
-- Safe to re-run.
-- ============================================================

alter table public.discovery_sources add column if not exists paused_until timestamptz;
alter table public.discovery_sources add column if not exists pause_reason text;

-- Is a source usable right now (on, set up, not paused)?
create or replace function public.src_ok(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from discovery_sources where key = p_key and enabled and state = 'ready' and coalesce(paused_until, now() - interval '1 second') < now());
$$;
revoke all on function public.src_ok(text) from public, anon, authenticated;

-- Pause a source (server, or automatically below).
create or replace function public.source_pause(p_key text, p_minutes int, p_reason text) returns void
language sql security definer set search_path = public as $$
  update discovery_sources set paused_until = greatest(coalesce(paused_until, now()), now() + make_interval(mins => greatest(1, least(p_minutes, 2880)))),
    pause_reason = left(p_reason, 200), last_error = left(p_reason, 300), last_error_at = now()
  where key = p_key;
$$;
revoke all on function public.source_pause(text, int, text) from public, anon, authenticated; grant execute on function public.source_pause(text, int, text) to service_role;

-- The team: lift a pause by hand.
create or replace function public.source_resume(p_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  update discovery_sources set paused_until = null, pause_reason = null where key = p_key;
end $$;
revoke all on function public.source_resume(text) from public, anon; grant execute on function public.source_resume(text) to authenticated;

-- After every run: a provider that was unavailable pauses (OpenStreetMap at
-- once for 12 hours; any source after 3 failed runs in a row, for 6 hours).
create or replace function public.source_watch() returns trigger
language plpgsql security definer set search_path = public as $$
declare fails int;
begin
  if new.outcome is null or new.outcome is not distinct from old.outcome then return new; end if;
  if new.source = 'osm' and new.outcome in ('provider_error', 'timeout') then
    perform source_pause('osm', 720, coalesce(new.error, 'OpenStreetMap unavailable (' || new.outcome || ')'));
  elsif new.outcome in ('provider_error', 'timeout') then
    select count(*) into fails from (select outcome from discovery_runs where source = new.source and outcome is not null order by started_at desc limit 3) x where outcome in ('provider_error', 'timeout');
    if fails = 3 then perform source_pause(new.source, 360, '3 failed runs in a row: ' || coalesce(new.error, new.outcome)); end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_source_watch on public.discovery_runs;
create trigger trg_source_watch after update of outcome on public.discovery_runs for each row execute function source_watch();

-- A whole list in one go (one run in Runs, not one per business).
create or replace function public.import_business_accounts(p_profile uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare run uuid; res jsonb; items jsonb;
begin
  perform discovery_staff();
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'No rows to import'; end if;
  if jsonb_array_length(p_rows) > 200 then raise exception 'Import up to 200 rows at a time'; end if;
  if p_profile is null or not exists (select 1 from abm_profiles where id = p_profile) then raise exception 'Create an ABM profile first'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', left(trim(x->>'name'), 120), 'website', nullif(left(x->>'website', 300), ''), 'phone', nullif(left(x->>'phone', 40), ''), 'email', nullif(left(x->>'email', 120), ''),
      'area', nullif(left(x->>'area', 60), ''), 'industry', nullif(left(x->>'industry', 60), ''), 'address', nullif(left(x->>'address', 200), ''),
      'osm_ref', case when x->>'osm_ref' ~ '^(node|way|relation)/[0-9]+$' then x->>'osm_ref' end,
      'facts', coalesce((select jsonb_agg(f) from jsonb_array_elements(case when jsonb_typeof(x->'facts') = 'array' then x->'facts' else '[]' end) f
                         where f->>'url' ~ '^https://www\.openstreetmap\.org/(node|way|relation)/[0-9]+$' and f->>'kind' in ('kind', 'in_area')), '[]'),
      'how', left(coalesce(x->>'how', 'imported list'), 80))), '[]')
  into items from jsonb_array_elements(p_rows) x where length(trim(coalesce(x->>'name', ''))) >= 2;
  insert into discovery_runs (icp_id, source, trigger, query, started_by) values (p_profile, 'manual_business', 'import', 'imported list (' || jsonb_array_length(items) || ' rows)', auth.uid()) returning id into run;
  res := abm_save(run, items, 0, null);
  update discovery_runs set outcome = case when (res->>'new')::int > 0 then 'ok' else 'all_rejected' end, cost_basis = 'free' where id = run;
  -- research of the new ones starts on the next scheduled run (every 30 minutes), not hours later
  if (res->>'new')::int > 0 then update abm_profiles set next_run_at = least(next_run_at, now()) where id = p_profile; end if;
  return res;
end $$;
revoke all on function public.import_business_accounts(uuid, jsonb) from public, anon; grant execute on function public.import_business_accounts(uuid, jsonb) to authenticated;

-- Claims and the schedule respect pauses.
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
  if exists (select 1 from discovery_sources where key = p_step and paused_until > now()) then
    return jsonb_build_object('ok', false, 'why', (select name || ' is paused until ' || to_char(paused_until at time zone 'Africa/Lusaka', 'HH24:MI DD Mon') || ': ' || coalesce(pause_reason, 'the provider was unavailable') || '. Import a list meanwhile, or try later.' from discovery_sources where key = p_step));
  end if;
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
  reserve := case p_step when 'company_site' then s.reserve_read_usd * jsonb_array_length(todo) when 'abm_web' then s.reserve_usd when 'abm_people' then s.reserve_usd * jsonb_array_length(todo) else 0 end;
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

create or replace function public.abm_due() returns jsonb
language sql stable security definer set search_path = public as $$
  -- each profile's next step; a source that is off, paused (provider unavailable) or resting is skipped,
  -- and a profile with nothing it can do right now is not started at all
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'step', step)), '[]') from (
    select p.id, case
        when src_ok('company_site') and exists (select 1 from business_accounts a where a.profile_id = p.id and a.website is not null and a.stage = 'discovered' and a.research_tries < 2) then 'company_site'
        when src_ok('abm_people') and abm_people_waiting(p.id) then 'abm_people'
        when src_ok('abm_web') and not abm_web_resting(p.id) and (p.last_step = 'osm' or not src_ok('osm')) then 'abm_web'
        when src_ok('osm') then 'osm'
        when src_ok('abm_web') and not abm_web_resting(p.id) then 'abm_web'
        else null end as step
    from (select * from abm_profiles where status = 'active' and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now()
            and exists (select 1 from discovery_settings where id = 1 and enabled) order by next_run_at limit 2) p) z
  where step is not null;
$$;
revoke all on function public.abm_claim(uuid, text, text) from public, anon; grant execute on function public.abm_claim(uuid, text, text) to authenticated, service_role;
revoke all on function public.abm_due() from public, anon, authenticated; grant execute on function public.abm_due() to service_role;

-- OpenStreetMap failed in the live tests: rest it now (the import covers Lusaka meanwhile).
update public.discovery_sources set paused_until = now() + interval '12 hours', pause_reason = 'OpenStreetMap servers unavailable in the live test (502 and timeouts)'
where key = 'osm' and coalesce(paused_until, now() - interval '1 second') < now()
  and exists (select 1 from public.discovery_runs where source = 'osm' and status = 'failed' and started_at > now() - interval '1 day');


-- ============================================================
-- SECTION 53 of 58 — 20261201j_osm_probe_REVIEW.sql
-- ============================================================
-- ============================================================
-- 53. OpenStreetMap connection test (diagnosis only).
-- The team can ask the server to test the Overpass servers: their status
-- pages only, plus one tiny query when the main server has a free slot.
-- At most once every 15 minutes, so testing respects the operators' limits.
-- Results are kept in automation_runs (job 'osm_probe'). Safe to re-run.
-- ============================================================
create or replace function public.osm_probe_claim() returns jsonb
language plpgsql security definer set search_path = public as $$
declare last timestamptz;
begin
  perform discovery_staff();
  perform pg_advisory_xact_lock(hashtext('osm_probe'));
  select max(ran_at) into last from automation_runs where job in ('osm_probe', 'osm_probe_claim');
  if last > now() - interval '15 minutes' then
    return jsonb_build_object('ok', false, 'why', 'Tested at ' || to_char(last at time zone 'Africa/Lusaka', 'HH24:MI') || '. To respect the operators'' limits, test again after ' || to_char((last + interval '15 minutes') at time zone 'Africa/Lusaka', 'HH24:MI') || '.');
  end if;
  insert into automation_runs (job, ok, detail) values ('osm_probe_claim', true, jsonb_build_object('by', auth.uid()));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.osm_probe_claim() from public, anon; grant execute on function public.osm_probe_claim() to authenticated;

-- ============================================================
-- SECTION 54 of 58 — 20261201k_inquiries_REVIEW.sql
-- ============================================================
-- SQL 54: the inquiries machine.
-- One number to grow: inquiries per day, by where they came from (Google ad,
-- Facebook/Instagram ad, search, WhatsApp status...), next to what each
-- channel cost. Plus: Facebook Page / Instagram / Meta ads reporting (official
-- API, own accounts only), the weekly OpenStreetMap Zambia download for ABM,
-- and the AI web search for buyer posts switched off (it found nobody).

-- ------------------------------------------------------------
-- 1. Settings
-- ------------------------------------------------------------
alter table public.discovery_settings add column if not exists inquiries_goal_day int not null default 5 check (inquiries_goal_day between 1 and 1000);
alter table public.discovery_settings add column if not exists osm_ingest_hash text;
alter table public.discovery_settings add column if not exists osm_ingest_made_at timestamptz;

insert into public.discovery_sources (key, name, state, enabled, cost_note, notes) values
  ('osm_extract', 'OpenStreetMap Zambia download (weekly)', 'needs_credentials', false, 'Free',
   'Once a week a GitHub job downloads the whole Zambia map from Geofabrik, picks out the kinds of business in your ABM profiles and adds new ones here. No Overpass server involved. Data © OpenStreetMap contributors (ODbL).'),
  ('meta', 'Facebook Page, Instagram and Meta ads (reporting)', 'needs_credentials', false, 'Free',
   'Reads your own Page''s and Instagram''s posts (reach, views, likes, shares) and your own Meta ad spend and WhatsApp chats started, through Meta''s official API. Never reads anyone else''s groups or profiles.')
on conflict (key) do update set name = excluded.name, cost_note = excluded.cost_note, notes = excluded.notes;

-- The AI web search for buyer posts: switched off. In Zambia buyers post in
-- Facebook groups and WhatsApp, which no software may read, so it cost money
-- and found no one. It can be switched back on under Lead discovery → Sources.
update public.discovery_sources set enabled = false where key = 'web_search' and enabled;
-- Public Overpass blocks Netlify-type servers; the weekly download replaces it.
-- (The connection test still works.)
update public.discovery_sources set enabled = false, pause_reason = 'Replaced by the weekly OpenStreetMap Zambia download' where key = 'osm' and enabled;

insert into public.automation_jobs (key, name, every_minutes) values
  ('meta_sync', 'Facebook, Instagram and Meta ads: posts, reach, ad spend', 360)
on conflict (key) do update set name = excluded.name;

-- ------------------------------------------------------------
-- 2. Ad spend kept automatically (Meta), next to what you log by hand (Google)
-- ------------------------------------------------------------
alter table public.marketing_spend add column if not exists auto_key text;
alter table public.marketing_spend add column if not exists chats int;          -- WhatsApp/Messenger chats the ads started (Meta's own count)
alter table public.marketing_spend add column if not exists impressions int;
create unique index if not exists marketing_spend_auto_key on public.marketing_spend (auto_key);

-- spend source → inquiry channel
create or replace function public.spend_channel(p_source text) returns text
language sql immutable as $$
  select case when p_source in ('facebook_ad', 'meta_ad', 'instagram_ad') then 'metaads' when p_source in ('google_ad', 'google_ads') then 'googleads' else coalesce(p_source, 'other') end;
$$;

-- ------------------------------------------------------------
-- 3. Our own Facebook and Instagram posts
-- ------------------------------------------------------------
create table if not exists public.social_posts (
  id text primary key,                         -- fb:<post id> / ig:<media id>
  platform text not null check (platform in ('facebook', 'instagram')),
  kind text, caption text, url text, posted_at timestamptz,
  reach int, views int, likes int, comments int, shares int, saves int, clicks int, interactions int,
  synced_at timestamptz not null default now()
);
create index if not exists social_posts_time on public.social_posts (posted_at desc);
alter table public.social_posts enable row level security;
revoke all on public.social_posts from anon, authenticated;
grant select on public.social_posts to authenticated;
drop policy if exists social_posts_staff on public.social_posts;
create policy social_posts_staff on public.social_posts for select to authenticated using (is_staff() or can_market());

create table if not exists public.social_sync (
  id int primary key default 1 check (id = 1),
  tried_at timestamptz, ok_at timestamptz,
  page_name text, ig_name text, ad_account text, currency text,
  parts jsonb not null default '{}', error text
);
insert into public.social_sync (id) values (1) on conflict do nothing;
alter table public.social_sync enable row level security;
revoke all on public.social_sync from anon, authenticated;

-- What the Meta sync found: posts, daily ad spend, and which parts worked.
create or replace function public.social_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x jsonb; n_posts int := 0; n_days int := 0; rate numeric; amt numeric; cur text := upper(coalesce(p->>'currency', ''));
  note text := null;
begin
  for x in select * from jsonb_array_elements(case when jsonb_typeof(p->'posts') = 'array' then p->'posts' else '[]' end) loop
    if coalesce(x->>'id', '') !~ '^(fb|ig):[0-9_]+$' then continue; end if;
    insert into social_posts (id, platform, kind, caption, url, posted_at, reach, views, likes, comments, shares, saves, clicks, interactions, synced_at)
    values (x->>'id', case when x->>'id' like 'ig:%' then 'instagram' else 'facebook' end, left(x->>'kind', 20), left(x->>'caption', 300),
            case when x->>'url' ~ '^https://(www\.|m\.)?(facebook|instagram)\.com/' then left(x->>'url', 300) end, nullif(x->>'posted_at', '')::timestamptz,
            nullif(x->>'reach', '')::int, nullif(x->>'views', '')::int, nullif(x->>'likes', '')::int, nullif(x->>'comments', '')::int,
            nullif(x->>'shares', '')::int, nullif(x->>'saves', '')::int, nullif(x->>'clicks', '')::int, nullif(x->>'interactions', '')::int, now())
    on conflict (id) do update set caption = excluded.caption, url = coalesce(excluded.url, social_posts.url), kind = excluded.kind,
      reach = coalesce(excluded.reach, social_posts.reach), views = coalesce(excluded.views, social_posts.views), likes = coalesce(excluded.likes, social_posts.likes),
      comments = coalesce(excluded.comments, social_posts.comments), shares = coalesce(excluded.shares, social_posts.shares), saves = coalesce(excluded.saves, social_posts.saves),
      clicks = coalesce(excluded.clicks, social_posts.clicks), interactions = coalesce(excluded.interactions, social_posts.interactions), synced_at = now();
    n_posts := n_posts + 1;
  end loop;
  -- ad spend: kept in kwacha, like everything else in Spend and sources
  select usd_zmw_rate into rate from discovery_settings where id = 1;
  for x in select * from jsonb_array_elements(case when jsonb_typeof(p->'ads') = 'array' then p->'ads' else '[]' end) loop
    if coalesce(x->>'day', '') !~ '^\d{4}-\d{2}-\d{2}$' then continue; end if;
    amt := case when cur = 'ZMW' then (x->>'spend')::numeric when cur = 'USD' and rate > 0 then round((x->>'spend')::numeric * rate, 2) end;
    if amt is null then note := 'Ad spend is in ' || coalesce(nullif(cur, ''), 'an unknown currency') || ': set the US$ to kwacha rate in Briefing and results so it can be shown in kwacha.'; continue; end if;
    insert into marketing_spend (source, spent_on, amount, clicks, impressions, chats, notes, auto_key)
    values ('facebook_ad', (x->>'day')::date, amt, coalesce(nullif(x->>'clicks', '')::int, 0), nullif(x->>'impressions', '')::int, nullif(x->>'chats', '')::int,
            'From Meta automatically' || case when cur = 'USD' then ' (US$' || (x->>'spend') || ')' else '' end, 'meta:' || (x->>'day'))
    on conflict (auto_key) do update set amount = excluded.amount, clicks = excluded.clicks, impressions = excluded.impressions, chats = excluded.chats, notes = excluded.notes;
    n_days := n_days + 1;
  end loop;
  update social_sync set tried_at = now(), ok_at = case when p->>'error' is null then now() else ok_at end,
    page_name = coalesce(nullif(p->>'page_name', ''), page_name), ig_name = coalesce(nullif(p->>'ig_name', ''), ig_name),
    ad_account = coalesce(nullif(p->>'ad_account', ''), ad_account), currency = coalesce(nullif(cur, ''), currency),
    parts = coalesce(p->'parts', '{}') || case when note is not null then jsonb_build_object('ads_currency', note) else '{}' end,
    error = left(p->>'error', 300)
  where id = 1;
  return jsonb_build_object('posts', n_posts, 'ad_days', n_days, 'note', note);
end $$;
revoke all on function public.social_save(jsonb) from public, anon, authenticated; grant execute on function public.social_save(jsonb) to service_role;

-- ------------------------------------------------------------
-- 4. Inquiries: the number that matters
-- ------------------------------------------------------------
-- An inquiry = one person (one visitor) who, on a given day, tapped WhatsApp,
-- tapped call, or sent a Find my car / product request. Counted once per
-- person per day, under the channel they arrived from. Plus the WhatsApp
-- chats Meta reports its ads started (people who never opened the site).
create or replace function public.inquiries_report(p_days int default 14) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d int := greatest(1, least(coalesce(p_days, 14), 90)); today date := lusaka_date(now()); d0 date; since timestamptz;
  money boolean := can_see_earnings(); s discovery_settings;
begin
  perform discovery_staff();
  d0 := today - (d - 1);
  since := d0::timestamp at time zone 'Africa/Lusaka';
  select * into s from discovery_settings where id = 1;
  return (
  with inq as (
    select distinct on (e.visitor, lusaka_date(e.created_at)) lusaka_date(e.created_at) as day, coalesce(nullif(e.channel, ''), 'direct') as channel, e.kind
      from traffic_events e where e.created_at >= since and e.kind in ('whatsapp', 'call', 'enquiry')
     order by e.visitor, lusaka_date(e.created_at), e.created_at),
  chats as (select spent_on as day, 'metaads'::text as channel, sum(coalesce(chats, 0))::int as n from marketing_spend where spent_on >= d0 and chats > 0 group by 1),
  ords as (select lusaka_date(created_at) as day, coalesce(nullif(channel, ''), 'marketplace') as channel, count(*) as n, sum(subtotal) as rev
      from orders where created_at >= since and status::text not in ('cancelled', 'fraud_review') group by 1, 2),
  spend as (select spend_channel(source) as channel, sum(amount) as amt, sum(clicks) as clicks from marketing_spend where spent_on >= d0 group by 1),
  per_day as (
    select day, channel, sum(n)::int as n from (select day, channel, count(*) as n from inq group by 1, 2 union all select day, channel, n from chats) z group by 1, 2),
  chans as (
    select channel from per_day union select channel from ords union select channel from spend)
  select jsonb_build_object(
    'days_back', d, 'from', d0, 'to', today, 'goal', s.inquiries_goal_day, 'can_see_money', money,
    'today', (select coalesce(sum(n), 0) from per_day where day = today),
    'yesterday', (select coalesce(sum(n), 0) from per_day where day = today - 1),
    'total', (select coalesce(sum(n), 0) from per_day),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', g.day, 'total', coalesce((select sum(n) from per_day p where p.day = g.day), 0),
                 'by', coalesce((select jsonb_object_agg(channel, n) from per_day p where p.day = g.day), '{}')) order by g.day), '[]')
              from (select generate_series(d0, today, interval '1 day')::date as day) g),
    'channels', (select coalesce(jsonb_agg(x order by (x->>'inquiries')::int desc, (x->>'orders')::int desc), '[]') from (
        select jsonb_build_object('channel', c.channel,
          'inquiries', coalesce((select sum(n) from per_day p where p.channel = c.channel), 0),
          'chats_from_ads', coalesce((select sum(n) from chats h where h.channel = c.channel), 0),
          'orders', coalesce((select sum(n) from ords o where o.channel = c.channel), 0),
          'revenue', case when money then coalesce((select sum(rev) from ords o where o.channel = c.channel), 0) end,
          'spend', (select amt from spend sp where sp.channel = c.channel),
          'clicks', (select clicks from spend sp where sp.channel = c.channel),
          'per_inquiry', (select round(sp.amt / nullif((select sum(n) from per_day p where p.channel = c.channel), 0), 2) from spend sp where sp.channel = c.channel),
          'per_order', (select round(sp.amt / nullif((select sum(n) from ords o where o.channel = c.channel), 0), 2) from spend sp where sp.channel = c.channel)) x
        from chans c) y),
    'kinds', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) n from inq group by 1) k),
    'to_call', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'phone', r.phone, 'kind', r.kind,
                   'wants', coalesce(nullif(concat_ws(' ', r.make, r.model), ''), r.wants, r.category), 'budget', r.budget_max, 'location', r.location, 'when', r.timeframe,
                   'at', r.created_at, 'seen', r.seen_at is not null,
                   'matches', (select count(*) from buyer_matches m where m.request_id = r.id)) order by r.seen_at nulls first, r.created_at desc), '[]')
                from (select * from buyer_requests where status = 'open' and created_at > now() - interval '14 days' order by seen_at nulls first, created_at desc limit 25) r),
    'followups', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'phone', l.phone, 'stage', l.stage, 'interest', l.interest, 'due', l.next_follow_up) order by l.next_follow_up), '[]')
                from (select * from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= today order by next_follow_up limit 25) l),
    'followups_count', (select count(*) from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= today),
    'posts', (select coalesce(jsonb_agg(to_jsonb(p) order by coalesce(p.views, p.reach, 0) desc), '[]')
                from (select id, platform, kind, left(caption, 140) as caption, url, posted_at, reach, views, likes, comments, shares, saves, clicks
                        from social_posts where posted_at > now() - interval '30 days' order by coalesce(views, reach, 0) desc limit 12) p),
    'social', (select jsonb_build_object('state', (select state from discovery_sources where key = 'meta'), 'ok_at', ok_at, 'tried_at', tried_at, 'page', page_name,
                 'instagram', ig_name, 'ad_account', ad_account, 'currency', currency, 'parts', parts, 'error', error) from social_sync where id = 1),
    'tracking', jsonb_build_object(
      'analytics', coalesce((select value #>> '{}' from settings where key = 'analytics_id'), '') ~* '^G-',
      'pixel', coalesce((select value #>> '{}' from settings where key = 'meta_pixel_id'), '') ~ '^\d{10,20}$',
      'usd_rate', s.usd_zmw_rate)
  ) from (select 1) one);
end $$;
revoke all on function public.inquiries_report(int) from public, anon; grant execute on function public.inquiries_report(int) to authenticated;

create or replace function public.save_inquiries_goal(p_goal int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  update discovery_settings set inquiries_goal_day = greatest(1, least(coalesce(p_goal, 5), 1000)) where id = 1;
end $$;
revoke all on function public.save_inquiries_goal(int) from public, anon; grant execute on function public.save_inquiries_goal(int) to authenticated;

-- Last 24 hours, for the daily briefing.
create or replace function public.inquiries_24h() returns jsonb
language sql stable security definer set search_path = public as $$
  with inq as (
    select distinct on (visitor) coalesce(nullif(channel, ''), 'direct') as channel from traffic_events
     where created_at >= now() - interval '24 hours' and kind in ('whatsapp', 'call', 'enquiry') order by visitor, created_at),
  chats as (select coalesce(sum(chats), 0)::int as n from marketing_spend where spent_on = lusaka_date(now()) - 1 and chats > 0)
  select jsonb_build_object(
    'total', (select count(*) from inq) + (select n from chats),
    'by', coalesce((select jsonb_object_agg(channel, n) from (select channel, count(*) n from inq group by 1) z), '{}') || case when (select n from chats) > 0 then jsonb_build_object('metaads_chats', (select n from chats)) else '{}' end,
    'goal', (select inquiries_goal_day from discovery_settings where id = 1),
    'requests_open', (select count(*) from buyer_requests where status = 'open' and seen_at is null));
$$;
revoke all on function public.inquiries_24h() from public, anon, authenticated;

-- The daily briefing gets inquiries at the top (the earlier briefing is kept as is, underneath).
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'build_briefing_core' and pronamespace = 'public'::regnamespace) then
    alter function public.build_briefing() rename to build_briefing_core;
  end if;
  if not exists (select 1 from pg_proc where proname = 'briefing_text_core' and pronamespace = 'public'::regnamespace) then
    alter function public.briefing_text(jsonb, boolean) rename to briefing_text_core;
  end if;
end $$;
revoke all on function public.build_briefing_core() from public, anon, authenticated;
revoke all on function public.briefing_text_core(jsonb, boolean) from public, anon, authenticated;

create or replace function public.build_briefing() returns jsonb
language sql security definer set search_path = public as $$
  select build_briefing_core() || jsonb_build_object('inquiries', inquiries_24h());
$$;
revoke all on function public.build_briefing() from public, anon, authenticated;

create or replace function public.channel_label(c text) returns text
language sql immutable as $$
  select case c when 'googleads' then 'Google ads' when 'metaads' then 'Facebook/Instagram ads' when 'metaads_chats' then 'WhatsApp chats from Meta ads'
    when 'search' then 'Google search' when 'facebook' then 'Facebook' when 'instagram' then 'Instagram' when 'tiktok' then 'TikTok'
    when 'whatsapp' then 'WhatsApp chats' when 'status' then 'WhatsApp status' when 'qr' then 'QR codes' when 'flyer' then 'Flyers'
    when 'direct' then 'Came straight to the site' else initcap(coalesce(c, 'other')) end;
$$;

create or replace function public.briefing_text(b jsonb, p_money boolean default true) returns text
language plpgsql immutable as $$
declare core text := briefing_text_core(b, p_money); i jsonb := b->'inquiries'; part text; k text; v text; parts text := '';
begin
  if i is null then return core; end if;
  for k, v in select key, value from jsonb_each_text(coalesce(i->'by', '{}')) order by value::int desc loop
    parts := parts || case when parts = '' then '' else ', ' end || channel_label(k) || ' ' || v;
  end loop;
  part := 'INQUIRIES (the number to grow)' || E'\n'
    || '• Last 24 hours: ' || (i->>'total') || ' of a daily goal of ' || coalesce(i->>'goal', '5') || case when parts <> '' then ' (' || parts || ')' else '' end || E'\n'
    || '• Buyer requests not yet looked at: ' || coalesce(i->>'requests_open', '0') || E'\n\n';
  return regexp_replace(core, E'RESULTS\n', part || E'RESULTS\n');
end $$;
revoke all on function public.briefing_text(jsonb, boolean) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 5. The weekly OpenStreetMap Zambia download (ABM)
-- ------------------------------------------------------------
-- A narrow key for the GitHub job: it can only read the profiles' business
-- kinds and add businesses. Only its fingerprint is kept here; the key itself
-- is shown once, to the founder, to paste into GitHub.
create or replace function public.osm_ingest_new_key() returns text
language plpgsql security definer set search_path = public as $$
declare k text := 'zmosm_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not is_founder() then raise exception 'Only the founder can make this key' using errcode = '42501'; end if;
  update discovery_settings set osm_ingest_hash = encode(sha256(convert_to(k, 'UTF8')), 'hex'), osm_ingest_made_at = now() where id = 1;
  update discovery_sources set state = 'ready', enabled = true where key = 'osm_extract';
  return k;
end $$;
revoke all on function public.osm_ingest_new_key() from public, anon; grant execute on function public.osm_ingest_new_key() to authenticated;

create or replace function public.osm_ingest_ok(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(length(p_key) between 20 and 120 and exists (select 1 from discovery_settings where id = 1 and osm_ingest_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex'))
     and exists (select 1 from discovery_sources where key = 'osm_extract' and enabled), false);
$$;
revoke all on function public.osm_ingest_ok(text) from public, anon, authenticated; grant execute on function public.osm_ingest_ok(text) to service_role;

create or replace function public.osm_extract_profiles() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'area', area, 'bbox', bbox, 'kinds', kinds, 'disqualify', disqualify)), '[]')
    from abm_profiles where status = 'active' and coalesce(array_length(kinds, 1), 0) > 0;
$$;
revoke all on function public.osm_extract_profiles() from public, anon, authenticated; grant execute on function public.osm_extract_profiles() to service_role;

-- Up to 200 businesses per call; the first call opens the week's run, the
-- next ones add to it. Duplicates (same map id, website, or name in the same
-- area) are recognised by abm_save and skipped, so a weekly refresh only adds
-- what is new.
create or replace function public.osm_extract_save(p_profile uuid, p_rows jsonb, p_run uuid default null, p_note jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare run uuid := p_run; r discovery_runs; items jsonb; res jsonb; prev discovery_runs;
begin
  if not exists (select 1 from abm_profiles where id = p_profile) then raise exception 'Unknown profile'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 200 then raise exception 'Send up to 200 rows at a time'; end if;
  if not exists (select 1 from discovery_sources where key = 'osm_extract' and enabled) then raise exception 'The weekly download is switched off'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', left(trim(x->>'name'), 120), 'website', nullif(left(x->>'website', 300), ''), 'phone', nullif(left(x->>'phone', 40), ''), 'email', nullif(left(x->>'email', 120), ''),
      'area', nullif(left(x->>'area', 60), ''), 'industry', nullif(left(x->>'industry', 60), ''), 'address', nullif(left(x->>'address', 200), ''),
      'osm_ref', case when x->>'osm_ref' ~ '^(node|way|relation)/[0-9]+$' then x->>'osm_ref' end,
      'facts', coalesce((select jsonb_agg(f) from jsonb_array_elements(case when jsonb_typeof(x->'facts') = 'array' then x->'facts' else '[]' end) f
                         where f->>'url' ~ '^https://www\.openstreetmap\.org/(node|way|relation)/[0-9]+$' and f->>'kind' in ('kind', 'in_area', 'capacity')), '[]'),
      'how', 'OpenStreetMap weekly download')), '[]')
  into items from jsonb_array_elements(p_rows) x where length(trim(coalesce(x->>'name', ''))) >= 2 and x->>'osm_ref' ~ '^(node|way|relation)/[0-9]+$';
  if run is null then
    insert into discovery_runs (icp_id, source, trigger, query, cost_usd, cost_basis) values (p_profile, 'osm_extract', 'schedule', 'OpenStreetMap Zambia download (weekly)', 0, 'free') returning id into run;
    prev := null;
  else
    select * into prev from discovery_runs where id = run and source = 'osm_extract' and icp_id = p_profile for update;
    if prev.id is null then raise exception 'Unknown run'; end if;
    update discovery_runs set status = 'running' where id = run;
  end if;
  res := abm_save(run, items, 0, null);
  update discovery_runs d set found = coalesce(prev.found, 0) + d.found, saved = coalesce(prev.saved, 0) + d.saved, duplicates = coalesce(prev.duplicates, 0) + d.duplicates,
    rejected = coalesce(prev.rejected, 0) + d.rejected, cost_usd = 0, cost_basis = 'free',
    outcome = case when coalesce(prev.found, 0) + d.found > 0 then 'ok' else 'no_search_results' end,
    diag = coalesce(p_note, d.diag, '{}')
  where d.id = run returning d.* into r;
  -- research of the new ones starts on the next scheduled ABM run
  if (res->>'new')::int > 0 then update abm_profiles set next_run_at = least(next_run_at, now()) where id = p_profile; end if;
  return res || jsonb_build_object('run', run, 'saved_total', r.saved, 'duplicates_total', r.duplicates);
end $$;
revoke all on function public.osm_extract_save(uuid, jsonb, uuid, jsonb) from public, anon, authenticated; grant execute on function public.osm_extract_save(uuid, jsonb, uuid, jsonb) to service_role;

-- The download's last result (for the ABM screen): when it ran and what it added.
create or replace function public.osm_extract_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform discovery_staff();
  return jsonb_build_object(
    'key_made_at', (select osm_ingest_made_at from discovery_settings where id = 1),
    'enabled', (select enabled from discovery_sources where key = 'osm_extract'),
    'overpass_on', (select enabled from discovery_sources where key = 'osm'),
    'founder', is_founder(),
    'last', (select jsonb_build_object('at', max(x.started_at), 'found', sum(x.found), 'new', sum(x.saved), 'duplicates', sum(x.duplicates), 'profiles', count(*))
               from discovery_runs x where x.source = 'osm_extract' and started_at > (select max(started_at) - interval '3 hours' from discovery_runs where source = 'osm_extract')),
    'total_new', (select coalesce(sum(x.saved), 0) from discovery_runs x where x.source = 'osm_extract'));
end $$;
revoke all on function public.osm_extract_status() from public, anon; grant execute on function public.osm_extract_status() to authenticated;

-- ============================================================
-- SECTION 55 of 58 — 20261202a_marketing_manager_REVIEW.sql
-- ============================================================
-- SQL 55: the Marketing manager role.
-- A marketing manager runs marketing day to day: inquiries, content, campaigns,
-- listings, onboarding affiliates and sellers, and sees sales and how each
-- affiliate performs. Money going OUT stays with the founder: budgets, ad
-- spend, costs, commissions, earnings, payouts and sellers' bank details.
-- Outreach to businesses is drafted by the manager and approved by the founder.
--
-- The role already exists in the database ('marketing'); this gives it what
-- the job needs and takes away what it must not see or change.

-- ------------------------------------------------------------
-- 1. Who is who
-- ------------------------------------------------------------
create or replace function public.is_marketer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text = 'marketing' from profiles where id = auth.uid()), false);
$$;
grant execute on function public.is_marketer() to authenticated;

-- Budgets, spend, costs, commissions and earnings: founder, operations, finance.
create or replace function public.can_see_budget() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'ops', 'finance') from profiles where id = auth.uid()), false);
$$;
grant execute on function public.can_see_budget() to authenticated;

-- Only the founder (or operations) approves outreach and sets commercial terms.
create or replace function public.can_approve() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'ops') from profiles where id = auth.uid()), false);
$$;
grant execute on function public.can_approve() to authenticated;

-- ------------------------------------------------------------
-- 2. Money taken out of reports for those who must not see it
-- ------------------------------------------------------------
-- Removes every money-out figure (spend, budgets, costs, cost per…, earnings,
-- commissions, rewards owed, payouts, profit, fees) at any depth. Sales,
-- orders and revenue stay: the manager is meant to see those.
create or replace function public.mk_money_key(k text) returns boolean
language sql immutable as $$
  select k ~ '^(spend|spent.*|ad_spend|budget.*|.*_budget.*|cost.*|.*_cost.*|.*_usd|per_.*|earn.*|.*_earn.*|roas|owed|reward.*|commission.*|.*_commission.*|payout.*|profit.*|.*_profit.*|margin.*|boost.*|reserve.*|fee.*|.*_fee.*|.*_fee_pct)$';
$$;

create or replace function public.mk_strip(j jsonb) returns jsonb
language plpgsql immutable as $$
declare k text; v jsonb; out jsonb;
begin
  if j is null then return null; end if;
  if jsonb_typeof(j) = 'object' then
    out := '{}';
    for k, v in select key, value from jsonb_each(j) loop
      if mk_money_key(k) then
        out := out || jsonb_build_object(k, case jsonb_typeof(v) when 'object' then '{}'::jsonb when 'array' then '[]'::jsonb else 'null'::jsonb end);
      else
        out := out || jsonb_build_object(k, mk_strip(v));
      end if;
    end loop;
    return out;
  elsif jsonb_typeof(j) = 'array' then
    return coalesce((select jsonb_agg(mk_strip(x) order by i) from jsonb_array_elements(j) with ordinality t(x, i)), '[]');
  end if;
  return j;
end $$;

-- Each report keeps working exactly as before for the founder; for anyone who
-- may not see money, the same report comes back with the money taken out.
-- (The original becomes <name>_core and can no longer be called directly.)
do $$
declare r record; args text; ident text; call text; n int; i int;
begin
  for r in select p.oid, p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' and pg_get_function_result(p.oid) = 'jsonb'
              and p.proname in ('marketing_overview', 'growth_report', 'campaign_stats', 'funnel_report', 'product_coverage', 'inquiries_report',
                                'machine_costs', 'acquisition_revenue', 'discovery_performance', 'giveaway_report', 'giveaway_referral_report', 'action_center')
  loop
    args := pg_get_function_arguments(r.oid);
    ident := pg_get_function_identity_arguments(r.oid);
    n := (select pronargs from pg_proc where oid = r.oid);
    call := '';
    for i in 1..n loop call := call || case when i > 1 then ', ' else '' end || '$' || i; end loop;
    if (select prosrc from pg_proc where oid = r.oid) like '%mk_strip(%' then continue; end if;   -- already wrapped
    -- an older file run again replaced the wrapper with the full report: that one becomes the core
    execute format('drop function if exists public.%I(%s)', r.proname || '_core', ident);
    execute format('alter function public.%I(%s) rename to %I', r.proname, ident, r.proname || '_core');
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', r.proname || '_core', ident);
    execute format('create or replace function public.%I(%s) returns jsonb language sql security definer set search_path = public as $f$ select case when can_see_budget() then %I(%s) else mk_strip(%I(%s)) end $f$',
                   r.proname, args, r.proname || '_core', call, r.proname || '_core', call);
    execute format('revoke all on function public.%I(%s) from public, anon', r.proname, ident);
    execute format('grant execute on function public.%I(%s) to authenticated', r.proname, ident);
  end loop;
end $$;

-- The briefing: the same, and the COSTS lines taken out of the text.
create or replace function public.get_briefing_m(p_day date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b jsonb;
begin
  b := get_briefing_core(p_day);
  if b is null or can_see_budget() then return b; end if;
  return mk_strip(b) || jsonb_build_object('body', regexp_replace(coalesce(b->>'body', ''), E'\nCOSTS\n(•[^\n]*\n)+', E'\n'));
end $$;
do $$ begin
  if (select prosrc from pg_proc where proname = 'get_briefing' and pronamespace = 'public'::regnamespace) like '%get_briefing_core(%' then
    drop function public.get_briefing_m(date);
  else
    drop function if exists public.get_briefing_core(date);
    alter function public.get_briefing(date) rename to get_briefing_core;
    alter function public.get_briefing_m(date) rename to get_briefing;
  end if;
end $$;
revoke all on function public.get_briefing_core(date) from public, anon, authenticated;
revoke all on function public.get_briefing(date) from public, anon; grant execute on function public.get_briefing(date) to authenticated;

-- ------------------------------------------------------------
-- 3. Budgets and spend: founder, operations, finance only
-- ------------------------------------------------------------
drop policy if exists staff_all on public.marketing_spend;
create policy staff_all on public.marketing_spend for all to authenticated using (can_see_budget()) with check (can_see_budget());

drop policy if exists discovery_settings_staff on public.discovery_settings;
create policy discovery_settings_staff on public.discovery_settings for select to authenticated using (can_see_budget());

-- The machine's settings (budget, weights): not for the manager.
create or replace function public.save_discovery_settings_m(payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then raise exception 'Only the founder can change the machine''s settings and budget' using errcode = '42501'; end if;
  perform save_discovery_settings_core(payload);
end $$;
create or replace function public.save_machine_goal_m(p_goal numeric, p_rate numeric default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then raise exception 'Only the founder can change the money goal' using errcode = '42501'; end if;
  perform save_machine_goal_core(p_goal, p_rate);
end $$;
-- Campaign and profile budgets keep their current amount when the manager saves.
create or replace function public.save_discovery_campaign_m(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then
    payload := payload || jsonb_build_object('max_cost_month_usd', coalesce((select max_cost_month_usd from discovery_campaigns where id = nullif(payload->>'id', '')::uuid), 2));
  end if;
  return save_discovery_campaign_core(payload);
end $$;
create or replace function public.save_abm_profile_m(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if not can_see_budget() then
    payload := payload || jsonb_build_object('max_cost_month_usd', coalesce((select max_cost_month_usd from abm_profiles where id = nullif(payload->>'id', '')::uuid), 1));
  end if;
  return save_abm_profile_core(payload);
end $$;

-- Outreach to businesses: the manager drafts, the founder approves.
create or replace function public.set_account_stage_m(p_id uuid, p_stage text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_stage = 'outreach_approved' and not can_approve() then
    raise exception 'The founder approves outreach. Leave it at "Message ready" and they will approve it.' using errcode = '42501';
  end if;
  perform set_account_stage_core(p_id, p_stage, p_note);
end $$;

do $$
declare x record;
begin
  for x in select * from (values ('save_discovery_settings', 'payload jsonb', 'void'), ('save_machine_goal', 'p_goal numeric, p_rate numeric', 'void'),
                                 ('save_discovery_campaign', 'payload jsonb', 'uuid'), ('save_abm_profile', 'payload jsonb', 'uuid'),
                                 ('set_account_stage', 'p_id uuid, p_stage text, p_note text', 'void')) v(fn, ident, ret) loop
    if (select prosrc from pg_proc where proname = x.fn and pronamespace = 'public'::regnamespace) like '%' || x.fn || '_core(%' then
      execute format('drop function public.%I(%s)', x.fn || '_m', x.ident);   -- already wrapped
    else
      execute format('drop function if exists public.%I(%s)', x.fn || '_core', x.ident);
      execute format('alter function public.%I(%s) rename to %I', x.fn, x.ident, x.fn || '_core');
      execute format('alter function public.%I(%s) rename to %I', x.fn || '_m', x.ident, x.fn);
    end if;
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated', x.fn || '_core', x.ident);
    execute format('revoke all on function public.%I(%s) from public, anon', x.fn, x.ident);
    execute format('grant execute on function public.%I(%s) to authenticated', x.fn, x.ident);
  end loop;
end $$;

-- ------------------------------------------------------------
-- 4. Listings: the manager adds and edits products and vehicles
-- ------------------------------------------------------------
drop policy if exists marketer_products_read on public.products;
create policy marketer_products_read on public.products for select to authenticated using (is_marketer());
drop policy if exists marketer_products_insert on public.products;
create policy marketer_products_insert on public.products for insert to authenticated with check (is_marketer() and owner_type = 'founder' and vendor_id is null);
drop policy if exists marketer_products_update on public.products;
create policy marketer_products_update on public.products for update to authenticated using (is_marketer()) with check (is_marketer());

-- What the manager may not set: commission, costs, fees, stock counts, the
-- seller agreement, boosts; and only the founder puts a new listing live
-- (after setting its commission). A live listing stays live when the manager
-- improves its photos or words.
create or replace function public.products_marketer_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not is_marketer() then return new; end if;
  if tg_op = 'INSERT' then
    if new.commission_type is not null or new.commission_value is not null or new.cost_override is not null or new.packaging_cost is not null
       or new.deal_fee_pct is not null or new.vendor_price is not null or new.boost_pct is not null
       or coalesce(new.landed_cost_total, 0) <> 0 or coalesce(new.landed_units, 0) <> 0 or coalesce(new.stock_available, 0) <> 0 then
      raise exception 'Commission, costs and stock are set by the founder' using errcode = '42501';
    end if;
    if new.status not in ('draft', 'submitted') then new.status := 'submitted'; end if;
    new.created_by := auth.uid();
    return new;
  end if;
  if new.commission_type is distinct from old.commission_type or new.commission_value is distinct from old.commission_value
     or new.cost_override is distinct from old.cost_override or new.packaging_cost is distinct from old.packaging_cost
     or new.deal_fee_pct is distinct from old.deal_fee_pct or new.vehicle_affiliate_share_pct is distinct from old.vehicle_affiliate_share_pct
     or new.vehicle_seller_agreement_note is distinct from old.vehicle_seller_agreement_note or new.third_party_owner is distinct from old.third_party_owner
     or new.vendor_price is distinct from old.vendor_price or new.boost_pct is distinct from old.boost_pct or new.boost_until is distinct from old.boost_until
     or new.landed_cost_total is distinct from old.landed_cost_total or new.landed_units is distinct from old.landed_units
     or new.stock_available is distinct from old.stock_available or new.stock_reserved is distinct from old.stock_reserved or new.stock_sold is distinct from old.stock_sold
     or new.stock_returned is distinct from old.stock_returned or new.stock_damaged is distinct from old.stock_damaged or new.stock_lost is distinct from old.stock_lost
     or new.owner_type is distinct from old.owner_type or new.vendor_id is distinct from old.vendor_id then
    raise exception 'Commission, costs, stock and the seller agreement are set by the founder' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    -- the manager may: save a draft, send for go-live, mark sold out, put a sold-out listing back, take a listing off the site
    if not (new.status in ('draft', 'submitted')
            or (new.status = 'out_of_stock' and old.status = 'published')
            or (new.status = 'published' and old.status = 'out_of_stock')) then
      raise exception 'The founder puts new listings live (after setting the commission). Use "Send to go live".' using errcode = '42501';
    end if;
  end if;
  -- vendors' own products: the manager can help with words and photos, not the price
  if old.owner_type = 'vendor' and new.price is distinct from old.price then
    raise exception 'A seller sets the price of their own product' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists trg_products_marketer on public.products;
create trigger trg_products_marketer before insert or update on public.products for each row execute function products_marketer_guard();

-- ------------------------------------------------------------
-- 5. Partners: onboarding affiliates and sellers, and how affiliates perform
-- ------------------------------------------------------------
-- Applications: the manager approves or declines (suspending and ending a
-- partner stay with the founder). Same steps as the founder's review.
create or replace function public.review_application(p_table text, p_id uuid, p_status application_status, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if not (is_founder() or (is_marketer() and p_status in ('approved', 'rejected'))) then raise exception 'Only founders review applications'; end if;
  if p_table = 'vendors' then
    update vendors set status = p_status, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id returning user_id into uid;
    if p_status = 'approved' then
      update vendors set ref_code = coalesce(ref_code, slug, clean_code(split_part(business_name, ' ', 1), business_name, 'vendors')) where id = p_id;
    end if;
    if p_status = 'approved' and uid is not null then update profiles set role = 'vendor' where id = uid and role = 'customer'; end if;
  elsif p_table = 'resellers' then
    update resellers set status = p_status, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id returning user_id into uid;
    if p_status = 'approved' then
      if (select code from resellers where id = p_id) is null then
        declare fname text; v_full text; cand text; k int := 2;
        begin
          select replace(make_slug(split_part(full_name, ' ', 1)), '-', ''), make_slug(full_name) into fname, v_full from resellers where id = p_id;
          fname := coalesce(fname, 'reseller'); v_full := coalesce(v_full, fname);
          cand := fname;
          if exists (select 1 from resellers where code = cand) then cand := v_full; end if;
          while exists (select 1 from resellers where code = cand) loop cand := fname || k; k := k + 1; end loop;
          update resellers set code = cand where id = p_id;
        end;
      end if;
      if uid is not null then update profiles set role = 'reseller' where id = uid and role = 'customer'; end if;
    end if;
  else
    raise exception 'Unknown application type';
  end if;
  if p_reason is not null and p_status = 'rejected' then
    perform log_audit('partner.declined', p_table, p_id, null, null, left(p_reason, 300));
  end if;
end $$;

-- Affiliates and sellers for the manager: contact and application details,
-- sales they brought, nothing about commissions, fees, payouts or bank details.
create or replace function public.mk_partners(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
begin
  if not (is_founder() or is_staff() or is_marketer()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'days', p_days,
    'affiliates', (select coalesce(jsonb_agg(x order by (x->>'sales')::numeric desc nulls last, x->>'joined' desc), '[]') from (
        select jsonb_build_object('id', r.id, 'name', r.full_name, 'phone', r.phone, 'email', r.email, 'location', r.location, 'experience', left(r.experience, 300),
          'code', r.code, 'status', r.status, 'joined', r.created_at, 'source', r.application_source, 'target', r.monthly_target,
          'orders', (select count(*) from orders o where o.reseller_id = r.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review')),
          'sales', (select coalesce(sum(o.subtotal), 0) from orders o where o.reseller_id = r.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review')),
          'orders_all', (select count(*) from orders o where o.reseller_id = r.id and o.status::text not in ('cancelled', 'fraud_review')),
          'last_sale', (select max(o.created_at) from orders o where o.reseller_id = r.id and o.status::text not in ('cancelled', 'fraud_review')),
          'clicks', (select count(*) from traffic_events e where e.ref_code = lower(r.code) and e.kind = 'visit' and e.created_at >= since)) x
        from resellers r) z),
    'sellers', (select coalesce(jsonb_agg(x order by x->>'joined' desc), '[]') from (
        select jsonb_build_object('id', v.id, 'name', v.business_name, 'owner', v.owner_name, 'phone', v.phone, 'email', v.email, 'location', v.location,
          'category', v.category, 'description', left(v.description, 300), 'links', v.links, 'status', v.status, 'joined', v.created_at, 'slug', v.slug,
          'trust', v.trust_level, 'live_products', (select count(*) from products p where p.vendor_id = v.id and p.status = 'published'),
          'products_waiting', (select count(*) from products p where p.vendor_id = v.id and p.status = 'submitted'),
          'orders', (select count(distinct oi.order_id) from order_items oi join orders o on o.id = oi.order_id join products p on p.id = oi.product_id
                      where p.vendor_id = v.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review'))) x
        from vendors v) z));
end $$;
revoke all on function public.mk_partners(int) from public, anon; grant execute on function public.mk_partners(int) to authenticated;

-- ------------------------------------------------------------
-- 6. Sales the manager can see (no costs, fees or commissions)
-- ------------------------------------------------------------
create or replace function public.mk_sales(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d int := greatest(1, least(coalesce(p_days, 30), 365)); today date := lusaka_date(now()); d0 date; since timestamptz;
begin
  if not (is_staff() or is_marketer()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  d0 := today - (d - 1); since := d0::timestamp at time zone 'Africa/Lusaka';
  return (
  with o as (select * from orders where created_at >= since and status::text not in ('cancelled', 'fraud_review'))
  select jsonb_build_object(
    'days', d, 'from', d0, 'to', today,
    'orders', (select count(*) from o), 'sales', (select coalesce(sum(subtotal), 0) from o),
    'today', jsonb_build_object('orders', (select count(*) from o where lusaka_date(created_at) = today), 'sales', (select coalesce(sum(subtotal), 0) from o where lusaka_date(created_at) = today)),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', g.day, 'orders', (select count(*) from o where lusaka_date(o.created_at) = g.day),
                'sales', (select coalesce(sum(subtotal), 0) from o where lusaka_date(o.created_at) = g.day)) order by g.day), '[]')
              from (select generate_series(d0, today, interval '1 day')::date as day) g),
    'by_channel', (select coalesce(jsonb_agg(jsonb_build_object('channel', c, 'orders', n, 'sales', s) order by s desc), '[]')
                   from (select coalesce(nullif(channel, ''), 'marketplace') c, count(*) n, sum(subtotal) s from o group by 1) x),
    'top_products', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'slug', slug, 'qty', q, 'sales', s) order by s desc), '[]') from (
        select p.name, p.slug, sum(oi.quantity) q, sum(oi.line_total) s from order_items oi join o on o.id = oi.order_id join products p on p.id = oi.product_id
        group by p.name, p.slug order by 4 desc limit 10) t),
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('number', order_number, 'at', created_at, 'status', status, 'channel', channel, 'total', subtotal,
                  'affiliate', (select r.full_name from resellers r where r.id = o.reseller_id),
                  'items', (select string_agg(p.name || case when oi.quantity > 1 then ' ×' || oi.quantity else '' end, ', ') from order_items oi join products p on p.id = oi.product_id where oi.order_id = o.id))
                  order by created_at desc), '[]') from (select * from o order by created_at desc limit 30) o)
  ) from (select 1) one);
end $$;
revoke all on function public.mk_sales(int) from public, anon; grant execute on function public.mk_sales(int) to authenticated;

-- ------------------------------------------------------------
-- 7. The tools the manager uses every day
-- ------------------------------------------------------------
-- Listing photos
drop policy if exists "zm product image upload marketer" on storage.objects;
create policy "zm product image upload marketer" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_marketer());

-- Visitors & traffic and the front page: the team's check becomes "team or the manager".
-- (Neither shows money.)
do $$
declare f text; def text;
begin
  foreach f in array array['traffic_summary', 'set_front_page'] loop
    for def in select pg_get_functiondef(p.oid) from pg_proc p where p.proname = f and p.pronamespace = 'public'::regnamespace loop
      if def !~ 'is_marketer' then
        def := regexp_replace(def, 'if not (public\.)?is_staff\(\) then', 'if not (\1is_staff() or \1is_marketer()) then');
        execute def;
      end if;
    end loop;
  end loop;
end $$;

-- ============================================================
-- SECTION 56 of 58 — 20261202b_notifications_REVIEW.sql
-- ============================================================
-- SQL 56: notifications, built properly.
-- One notification per real event, for each person who should know, with:
-- what happened, a short description, the exact time, and a link to the exact
-- item (that business, that request, that order). Read and deleted are kept in
-- the database, so they stay read or deleted on every device. Important ones
-- are also emailed. The bell's "To do" list (counts of open work) stays as it
-- was, minus vendor advertising requests.
--
-- Every trigger here is wrapped so a notification problem can never stop the
-- real thing (an order, an application, a request) from being saved.

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  link text,
  tone text not null default 'normal' check (tone in ('normal', 'urgent', 'money', 'good')),
  dedupe text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  archived_at timestamptz,
  pushed_at timestamptz,
  emailed_at timestamptz,
  unique (user_id, dedupe)
);
create index if not exists notifications_inbox on public.notifications (user_id, created_at desc) where archived_at is null;
create index if not exists notifications_push on public.notifications (created_at) where pushed_at is null;
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
drop policy if exists notifications_own on public.notifications;
create policy notifications_own on public.notifications for select to authenticated using (user_id = auth.uid());

-- Who hears about what. A link is chosen so each person can open it.
create or replace function public.notif_roles(p_kind text) returns text[]
language sql immutable as $$
  select case
    when p_kind in ('order_new', 'enquiry_new', 'product_submitted', 'review_new', 'stock_request', 'job_failed', 'abm_ready') then array['founder', 'ops']
    when p_kind in ('payout_request') then array['founder', 'finance']
    when p_kind in ('vendor_applied', 'affiliate_applied', 'buyer_request_new', 'buyer_match', 'opportunity_strong', 'abm_contact_found', 'briefing_ready', 'followups_due') then array['founder', 'ops', 'marketing']
    when p_kind in ('abm_approved') then array['marketing', 'ops']
    else array['founder'] end;
$$;

-- Also emailed (when the person has emails on).
create or replace function public.notif_emails(p_kind text) returns boolean
language sql immutable as $$
  select p_kind in ('order_new', 'enquiry_new', 'payout_request', 'vendor_applied', 'affiliate_applied', 'buyer_request_new', 'job_failed', 'vendor_order', 'abm_approved');
$$;

-- The one way notifications are made. p_users: specific people (a seller,
-- an affiliate); otherwise everyone whose role should know.
create or replace function public.notify(p_kind text, p_title text, p_body text, p_link text, p_dedupe text,
                                          p_tone text default 'normal', p_users uuid[] default null, p_pushed boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare u record; n int := 0; new_id uuid;
begin
  for u in select p.id, p.email from profiles p
            where (p_users is not null and p.id = any(p_users))
               or (p_users is null and p.role::text = any(notif_roles(p_kind)))
  loop
    insert into notifications (user_id, kind, title, body, link, tone, dedupe, pushed_at)
    values (u.id, p_kind, left(p_title, 140), left(p_body, 400), left(p_link, 300), coalesce(p_tone, 'normal'), left(p_dedupe, 200), case when p_pushed then now() end)
    on conflict (user_id, dedupe) do nothing
    returning id into new_id;
    if new_id is not null then
      n := n + 1;
      if notif_emails(p_kind) and u.email is not null then
        begin   -- an email problem never loses the notification itself
          perform queue_email(u.email, 'notify_' || p_kind, p_title, coalesce(p_body, ''), p_link, u.id);
          update notifications set emailed_at = now() where id = new_id;
        exception when others then null;
        end;
      end if;
    end if;
    new_id := null;
  end loop;
  return n;
exception when others then
  return 0;   -- never block the event that caused it
end $$;
revoke all on function public.notify(text, text, text, text, text, text, uuid[], boolean) from public, anon, authenticated;

-- ------------------------------------------------------------
-- The inbox: list, unread count, read, delete. Your own only.
-- ------------------------------------------------------------
create or replace function public.notif_list(p_limit int default 40, p_before timestamptz default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'title', title, 'body', body, 'link', link, 'tone', tone,
                         'at', created_at, 'read', read_at is not null) order by created_at desc)
              from (select * from notifications where user_id = auth.uid() and archived_at is null and (p_before is null or created_at < p_before)
                    order by created_at desc limit greatest(1, least(coalesce(p_limit, 40), 100))) x), '[]'),
    'unread', (select count(*) from notifications where user_id = auth.uid() and archived_at is null and read_at is null));
$$;
revoke all on function public.notif_list(int, timestamptz) from public, anon; grant execute on function public.notif_list(int, timestamptz) to authenticated;

-- p_ids null = all of mine
create or replace function public.notif_read(p_ids uuid[] default null) returns int
language sql security definer set search_path = public as $$
  with u as (update notifications set read_at = now() where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids)) returning 1)
  select count(*)::int from u;
$$;
revoke all on function public.notif_read(uuid[]) from public, anon; grant execute on function public.notif_read(uuid[]) to authenticated;

create or replace function public.notif_delete(p_ids uuid[] default null) returns int
language sql security definer set search_path = public as $$
  with u as (update notifications set archived_at = now(), read_at = coalesce(read_at, now()) where user_id = auth.uid() and archived_at is null and (p_ids is null or id = any(p_ids)) returning 1)
  select count(*)::int from u;
$$;
revoke all on function public.notif_delete(uuid[]) from public, anon; grant execute on function public.notif_delete(uuid[]) to authenticated;

-- Phone alerts: what has not been pushed yet (the server sends them, then marks them).
create or replace function public.notif_to_push() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'user_id', n.user_id, 'title', n.title, 'body', n.body, 'link', n.link, 'tone', n.tone) order by n.created_at), '[]')
  from notifications n
  where n.pushed_at is null and n.archived_at is null and n.read_at is null and n.created_at > now() - interval '6 hours'
    and exists (select 1 from push_subscriptions s where s.user_id = n.user_id);
$$;
create or replace function public.notif_pushed(p_ids uuid[]) returns void
language sql security definer set search_path = public as $$
  update notifications set pushed_at = now() where id = any(p_ids);
$$;
revoke all on function public.notif_to_push() from public, anon, authenticated; grant execute on function public.notif_to_push() to service_role;
revoke all on function public.notif_pushed(uuid[]) from public, anon, authenticated; grant execute on function public.notif_pushed(uuid[]) to service_role;

-- Once a day (from 07:00 Lusaka): follow-ups due today, one line each person.
create or replace function public.notif_tick() returns jsonb
language plpgsql security definer set search_path = public as $$
declare d date := lusaka_date(now()); due int; acc int; n int := 0;
begin
  if extract(hour from now() at time zone 'Africa/Lusaka') < 7 then return jsonb_build_object('skipped', 'before 07:00'); end if;
  select count(*) into due from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= d;
  select count(*) into acc from business_accounts where stage in ('sent', 'follow_up') and follow_up_on <= d and not coalesce(opted_out, false);
  if due + acc > 0 then
    n := notify('followups_due', (due + acc) || ' follow-up' || case when due + acc = 1 then '' else 's' end || ' due today',
                concat_ws(' · ', case when due > 0 then due || ' customer lead' || case when due = 1 then '' else 's' end end,
                                 case when acc > 0 then acc || ' business' || case when acc = 1 then '' else 'es' end end) || '. Most sales come on the second or third contact.',
                '/admin/marketing/today', 'followups:' || d);
  end if;
  -- keep the inbox tidy: deleted ones go after 30 days, everything after 120
  delete from notifications where (archived_at < now() - interval '30 days') or created_at < now() - interval '120 days';
  return jsonb_build_object('followups', n);
end $$;
revoke all on function public.notif_tick() from public, anon, authenticated; grant execute on function public.notif_tick() to service_role;

-- ------------------------------------------------------------
-- The events
-- ------------------------------------------------------------
create or replace function public.money_k(v numeric) returns text
language sql immutable as $$ select 'K' || to_char(coalesce(v, 0), 'FM999,999,999,990'); $$;

-- New order (staff). The phone alert already went out the moment it was placed.
create or replace function public.trg_notif_order() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform notify('order_new', 'New order #' || new.order_number || ' · ' || money_k(new.total),
    concat_ws(' · ', nullif(new.area, ''), case when coalesce(new.channel, '') <> '' then 'from ' || channel_label(new.channel) end,
              case when new.payment_status::text = 'paid' then 'paid' else 'to confirm' end),
    '/admin/orders/' || new.id, 'order:' || new.id, 'urgent', null, true);
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_order on public.orders;
create trigger trg_notif_order after insert on public.orders for each row execute function trg_notif_order();

-- A seller's product was ordered (the seller).
create or replace function public.trg_notif_vendor_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare v record; o record;
begin
  select vd.user_id, p.name into v from products p join vendors vd on vd.id = p.vendor_id where p.id = new.product_id;
  if v.user_id is null then return new; end if;
  select order_number, needed_by into o from orders where id = new.order_id;
  perform notify('vendor_order', 'New order to prepare #' || o.order_number,
    new.quantity || ' × ' || v.name || case when o.needed_by is not null then ' · needed by ' || to_char(o.needed_by, 'DD Mon') else '' end,
    '/vendor/orders', 'vorder:' || new.order_id, 'urgent', array[v.user_id]);
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_vendor_order on public.order_items;
create trigger trg_notif_vendor_order after insert on public.order_items for each row execute function trg_notif_vendor_order();

create or replace function public.trg_notif_vendor() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status::text = 'pending' then
    perform notify('vendor_applied', 'New seller application: ' || new.business_name,
      concat_ws(' · ', nullif(new.category, ''), nullif(new.location, ''), nullif(new.owner_name, '')),
      '/admin/marketing/partners?tab=sellers&open=' || new.id, 'vendor:' || new.id);
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_vendor on public.vendors;
create trigger trg_notif_vendor after insert on public.vendors for each row execute function trg_notif_vendor();

create or replace function public.trg_notif_reseller() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status::text = 'pending' then
    perform notify('affiliate_applied', 'New affiliate application: ' || new.full_name,
      concat_ws(' · ', nullif(new.location, ''), case when coalesce(new.application_source, '') <> '' then 'found us via ' || new.application_source end),
      '/admin/marketing/partners?tab=affiliates&open=' || new.id, 'reseller:' || new.id);
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_reseller on public.resellers;
create trigger trg_notif_reseller after insert on public.resellers for each row execute function trg_notif_reseller();

-- Products: sent for review (staff); a seller's product approved or sent back (the seller).
create or replace function public.trg_notif_product() returns trigger
language plpgsql security definer set search_path = public as $$
declare who uuid;
begin
  if new.status::text = 'submitted' and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    perform notify('product_submitted', 'Listing waiting for you: ' || new.name,
      case when new.owner_type::text = 'vendor' then 'From a seller' else 'Added by the team. Set the commission and put it live.' end || ' · ' || money_k(new.price),
      '/admin/products?open=' || new.id, 'product:' || new.id || ':' || to_char(now(), 'YYYYMMDDHH24MI'));
  end if;
  if tg_op = 'UPDATE' and new.owner_type::text = 'vendor' and old.status::text = 'submitted' and new.status::text in ('published', 'rejected') then
    select user_id into who from vendors where id = new.vendor_id;
    if who is not null then
      perform notify(case when new.status::text = 'published' then 'product_live' else 'product_changes' end,
        case when new.status::text = 'published' then 'Your product is live: ' || new.name else 'Changes needed: ' || new.name end,
        case when new.status::text = 'rejected' then coalesce(new.rejection_reason, 'Open it to see what to change.') else 'Customers can now find and order it.' end,
        '/vendor/products', 'vproduct:' || new.id || ':' || new.status::text || ':' || to_char(now(), 'YYYYMMDDHH24MI'),
        case when new.status::text = 'published' then 'good' else 'normal' end, array[who]);
    end if;
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_product on public.products;
create trigger trg_notif_product after insert or update of status on public.products for each row execute function trg_notif_product();

create or replace function public.trg_notif_deal() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform notify('enquiry_new', 'New enquiry from ' || coalesce(nullif(new.customer_name, ''), 'a customer'),
    coalesce((select name from products where id = new.product_id), 'A listing') || coalesce(' · "' || left(nullif(new.message, ''), 80) || '"', ''),
    '/admin/deals?open=' || new.id, 'deal:' || new.id, 'urgent');
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_deal on public.deals;
create trigger trg_notif_deal after insert on public.deals for each row execute function trg_notif_deal();

create or replace function public.trg_notif_buyer_request() returns trigger
language plpgsql security definer set search_path = public as $$
declare what text := coalesce(nullif(concat_ws(' ', new.make, new.model), ''), new.wants, new.category, case when new.kind = 'car' then 'a car' else 'a product' end);
begin
  perform notify('buyer_request_new', case when new.kind = 'car' then 'Car request: ' else 'Product request: ' end || what,
    concat_ws(' · ', coalesce(nullif(new.name, ''), 'A buyer'), case when new.budget_max is not null then 'up to ' || money_k(new.budget_max) end, nullif(new.location, ''),
              case new.timeframe when 'now' then 'wants it now' when 'month' then 'this month' else null end),
    '/admin/marketing/wanted?open=' || new.id, 'request:' || new.id, 'urgent');
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_buyer_request on public.buyer_requests;
create trigger trg_notif_buyer_request after insert on public.buyer_requests for each row execute function trg_notif_buyer_request();

-- A listing matches a waiting buyer: one notification per request per day.
create or replace function public.trg_notif_match() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  select id, name, make, model, wants into r from buyer_requests where id = new.request_id;
  perform notify('buyer_match', 'A listing matches ' || coalesce(nullif(r.name, ''), 'a buyer') || '''s request',
    coalesce((select name from products where id = new.product_id), 'A listing') || ' · tell them today',
    '/admin/marketing/wanted?open=' || new.request_id, 'match:' || new.request_id || ':' || lusaka_date(now()), 'urgent');
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_match on public.buyer_matches;
create trigger trg_notif_match after insert on public.buyer_matches for each row execute function trg_notif_match();

create or replace function public.trg_notif_opportunity() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.priority = 'high' and (tg_op = 'INSERT' or old.priority is distinct from 'high') then
    perform notify('opportunity_strong', 'Strong buyer found: ' || coalesce(nullif(concat_ws(' ', new.make, new.model), ''), new.wants, 'see details'),
      concat_ws(' · ', 'score ' || new.score, nullif(new.location, ''), case when new.budget is not null then 'budget ' || money_k(new.budget) end),
      '/admin/marketing/discovery?open=' || new.id, 'opp:' || new.id, 'urgent');
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_opportunity on public.buying_opportunities;
create trigger trg_notif_opportunity after insert or update of priority on public.buying_opportunities for each row execute function trg_notif_opportunity();

-- ABM: ready for approval (approvers); approved, send it (the manager).
create or replace function public.trg_notif_account() returns trigger
language plpgsql security definer set search_path = public as $$
declare ready_now boolean; ready_before boolean;
begin
  ready_now := new.tier = 1 and coalesce(new.draft, '') <> '' and new.stage in ('researched', 'approved', 'channel_verified', 'message_ready');
  ready_before := tg_op = 'UPDATE' and old.tier = 1 and coalesce(old.draft, '') <> '' and old.stage in ('researched', 'approved', 'channel_verified', 'message_ready');
  if ready_now and not ready_before then
    perform notify('abm_ready', 'Approve a message to ' || new.name,
      concat_ws(' · ', 'score ' || new.score || '/100', nullif(new.area, ''), nullif(new.industry, '')),
      '/admin/marketing/abm?open=' || new.id, 'abmready:' || new.id);
  end if;
  if tg_op = 'UPDATE' and new.stage = 'outreach_approved' and old.stage is distinct from 'outreach_approved' then
    perform notify('abm_approved', 'Approved: send the message to ' || new.name,
      'Send it by email from ZaMarket, or WhatsApp/call them, then tap "I sent it".',
      '/admin/marketing/abm?open=' || new.id, 'abmapproved:' || new.id, 'good');
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_account on public.business_accounts;
create trigger trg_notif_account after insert or update of stage, tier, draft on public.business_accounts for each row execute function trg_notif_account();

-- A named decision-maker found: one notification per business per day, naming the first.
create or replace function public.trg_notif_contact() returns trigger
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select id, name into a from business_accounts where id = new.account_id;
  perform notify('abm_contact_found', 'Decision-maker found at ' || a.name,
    new.name || coalesce(', ' || nullif(new.role, ''), '') || '. Check the source, then approve or reject the name.',
    '/admin/marketing/abm?open=' || a.id, 'contact:' || a.id || ':' || lusaka_date(now()));
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_contact on public.account_contacts;
create trigger trg_notif_contact after insert on public.account_contacts for each row execute function trg_notif_contact();

create or replace function public.trg_notif_payout() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform notify('payout_request', 'Payout request: ' || money_k(new.amount),
    coalesce((select full_name from resellers where id = new.reseller_id), (select business_name from vendors where id = new.vendor_id), 'A partner') || coalesce(' · ' || nullif(new.method, ''), ''),
    '/admin/finance?tab=requests', 'payout:' || new.id, 'money');
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_payout on public.payouts;
create trigger trg_notif_payout after insert on public.payouts for each row execute function trg_notif_payout();

create or replace function public.trg_notif_review() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform notify('review_new', 'New review from ' || coalesce(nullif(new.customer_name, ''), 'a customer') || coalesce(' · ' || new.product_rating || '★', ''),
    coalesce(left(nullif(new.comment, ''), 120), 'No comment, just stars.'), '/admin/reviews', 'review:' || new.id);
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_review on public.reviews;
create trigger trg_notif_review after insert on public.reviews for each row execute function trg_notif_review();

create or replace function public.trg_notif_stock_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform notify('stock_request', coalesce(nullif(new.customer_name, ''), 'Someone') || ' is waiting for stock',
    coalesce((select name from products where id = new.product_id), 'A product') || ' · ' || new.quantity || ' wanted', '/admin/inventory', 'stockreq:' || new.id);
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_stock_request on public.stock_requests;
create trigger trg_notif_stock_request after insert on public.stock_requests for each row execute function trg_notif_stock_request();

-- An automatic job failed: once per job per day.
create or replace function public.trg_notif_job() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.last_status in ('failed', 'timeout') and old.last_status is distinct from new.last_status then
    perform notify('job_failed', 'Automatic job ' || case when new.last_status = 'timeout' then 'timed out' else 'failed' end || ': ' || new.name,
      coalesce(left(new.last_error, 200), 'Open the jobs list to see why and run it again.'),
      '/admin/marketing/briefing?tab=jobs', 'job:' || new.key || ':' || lusaka_date(now()), 'urgent');
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_job on public.automation_jobs;
create trigger trg_notif_job after update of last_status on public.automation_jobs for each row execute function trg_notif_job();

create or replace function public.trg_notif_briefing() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform notify('briefing_ready', 'Today''s briefing is ready', 'Inquiries, what needs approval and what the machine did overnight.',
    '/admin/marketing/briefing', 'briefing:' || new.day);
  return new;
exception when others then return new;
end $$;
drop trigger if exists trg_notif_briefing on public.daily_briefings;
create trigger trg_notif_briefing after insert on public.daily_briefings for each row execute function trg_notif_briefing();

-- A first, so the inbox does not open empty.
do $$ begin
  perform notify('welcome', 'Notifications are now organised',
    'Each one shows what happened and when, and opens the exact item. Read and deleted stay that way on every device.',
    '/admin', 'welcome:v1', 'good');
end $$;


-- ============================================================
-- SECTION 57 of 58 — 20261202c_acquisition_controls_REVIEW.sql
-- ============================================================

-- 57. Acquisition controls and office lunch pilot. Apply after SQL 56.
begin;

-- Use role-filtered RPCs for research records and campaign budgets.
create or replace function public.mk_discovery_runs(p_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (can_market() or can_see_budget()) then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(
    case when can_see_budget() then x.data
         else mk_strip(x.data) - 'error' - 'diag' || jsonb_build_object(
           'error', case when x.status = 'failed' then 'Run failed. See the recorded outcome.' when x.status = 'skipped' then 'Run skipped.' end)
    end order by x.started_at desc), '[]')
    from (select r.status, r.started_at, to_jsonb(r) - 'worker_started_at' ||
                 jsonb_build_object('campaign', jsonb_build_object('name', c.name)) as data
          from discovery_runs r left join discovery_campaigns c on c.id = r.campaign_id
          where p_id is null or r.id = p_id order by r.started_at desc limit 40) x);
end $$;

create or replace function public.mk_discovery_campaigns() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform discovery_staff();
  return (select coalesce(jsonb_agg(case when can_see_budget() then to_jsonb(c)
    else to_jsonb(c) - 'max_cost_month_usd' end order by c.created_at desc), '[]') from discovery_campaigns c);
end $$;

create or replace function public.mk_abm_profiles() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform discovery_staff();
  return (select coalesce(jsonb_agg(case when can_see_budget() then to_jsonb(p)
    else to_jsonb(p) - 'max_cost_month_usd' - 'last_error' end order by p.created_at), '[]') from abm_profiles p);
end $$;

create or replace function public.mk_discovery_spent() returns numeric
language sql stable security definer set search_path = public as $$
  select case when can_see_budget() then discovery_spent(null) end;
$$;

revoke select on public.discovery_runs, public.discovery_campaigns, public.abm_profiles from public, anon, authenticated;
revoke all on function public.discovery_spent(uuid) from public, anon, authenticated;
revoke all on function public.mk_discovery_runs(uuid), public.mk_discovery_campaigns(), public.mk_abm_profiles(), public.mk_discovery_spent() from public, anon;
grant execute on function public.mk_discovery_runs(uuid), public.mk_discovery_campaigns(), public.mk_abm_profiles(), public.mk_discovery_spent() to authenticated;

-- Each paid discovery/ABM run can enter the provider code once.
alter table public.discovery_runs add column if not exists worker_started_at timestamptz;
create or replace function public.start_discovery_worker(p_run uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update discovery_runs set worker_started_at = now()
  where id = p_run and status = 'running' and worker_started_at is null
    and started_at >= now() - interval '10 minutes';
  return found;
end $$;
revoke all on function public.start_discovery_worker(uuid) from public, anon, authenticated;
grant execute on function public.start_discovery_worker(uuid) to service_role;

-- A small office lunch pipeline on top of the existing ABM account and CRM.
alter table public.business_accounts
  add column if not exists acquisition_owner_id uuid references public.profiles(id) on delete set null,
  add column if not exists acquisition_campaign_id uuid references public.campaigns(id) on delete set null,
  add column if not exists acquisition_next_action text,
  add column if not exists acquisition_due_on date;

create or replace function public.save_office_acquisition(p_account uuid, p_campaign uuid, p_action text, p_due date, p_owner uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare a business_accounts; assigned uuid;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select b.* into a from business_accounts b join abm_profiles p on p.id = b.profile_id
    where b.id = p_account and p.offer = 'lunch' for update of b;
  if not found then raise exception 'Choose an office lunch account'; end if;
  if a.opted_out or a.stage in ('lost', 'disqualified') then raise exception 'This office is closed to outreach'; end if;
  if a.acquisition_owner_id is not null and a.acquisition_owner_id <> auth.uid() and not can_approve() then
    raise exception 'This office is assigned to someone else' using errcode = '42501';
  end if;
  assigned := coalesce(p_owner, a.acquisition_owner_id, auth.uid());
  if p_owner is not null and not can_approve() then raise exception 'Founder or Operations assigns the owner' using errcode = '42501'; end if;
  if not exists (select 1 from profiles where id = assigned and role::text in ('founder', 'ops', 'marketing')) then
    raise exception 'Choose a member of the marketing team';
  end if;
  if p_campaign is null or not exists (select 1 from campaigns where id = p_campaign and status = 'active' and goal = 'customers') then
    raise exception 'Choose an active campaign';
  end if;
  if coalesce(length(trim(p_action)), 0) not between 3 and 180 or p_due is null then
    raise exception 'Enter a next action and due date';
  end if;
  update business_accounts set acquisition_owner_id = assigned,
    acquisition_campaign_id = p_campaign, acquisition_next_action = trim(p_action), acquisition_due_on = p_due,
    updated_at = now() where id = a.id;
  if a.lead_id is not null then
    update leads set owner_id = assigned,
      campaign_id = p_campaign, next_follow_up = p_due, updated_at = now() where id = a.lead_id;
  end if;
  insert into account_activities(account_id, kind, detail)
    values(a.id, 'plan', trim(p_action) || ' · due ' || p_due::text);
end $$;

create or replace function public.office_acquisition_queue() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.due, x.name), '[]') from (
    select b.id, b.name, b.stage, b.acquisition_next_action as action,
      coalesce(b.acquisition_due_on, b.follow_up_on) as due, c.name as campaign, p.full_name as owner
    from business_accounts b left join profiles p on p.id = b.acquisition_owner_id
      left join campaigns c on c.id = b.acquisition_campaign_id
    where (can_approve() or b.acquisition_owner_id = auth.uid()) and b.acquisition_next_action is not null
      and not b.opted_out and b.stage not in ('won', 'lost', 'disqualified')
    order by due, b.name limit 50
  ) x);
end $$;
revoke all on function public.save_office_acquisition(uuid, uuid, text, date, uuid), public.office_acquisition_queue() from public, anon;
grant execute on function public.save_office_acquisition(uuid, uuid, text, date, uuid), public.office_acquisition_queue() to authenticated;

create or replace function public.sync_office_acquisition_lead() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.lead_id is not null and new.acquisition_owner_id is not null then
    update leads set owner_id = coalesce(owner_id, new.acquisition_owner_id),
      campaign_id = coalesce(campaign_id, new.acquisition_campaign_id),
      next_follow_up = coalesce(new.acquisition_due_on, next_follow_up),
      updated_at = now() where id = new.lead_id;
  end if;
  return new;
end $$;
revoke all on function public.sync_office_acquisition_lead() from public, anon, authenticated;
drop trigger if exists trg_sync_office_acquisition_lead on public.business_accounts;
create trigger trg_sync_office_acquisition_lead after update of lead_id on public.business_accounts
for each row when (new.lead_id is distinct from old.lead_id) execute function public.sync_office_acquisition_lead();
-- Explicitly attach cleared bookings to an owned opportunity. One booking has
-- one credited account. Renewals are additional bookings for the same office.
create table if not exists public.office_acquisition_bookings (
  plan_id uuid primary key references public.meal_plans(id) on delete cascade,
  account_id uuid not null references public.business_accounts(id),
  campaign_id uuid not null references public.campaigns(id),
  variable_cost_zmw numeric(14,2) check (variable_cost_zmw >= 0),
  recorded_by uuid references public.profiles(id),
  recorded_at timestamptz not null default now()
);
alter table public.office_acquisition_bookings enable row level security;
revoke all on public.office_acquisition_bookings from public, anon, authenticated;

create or replace function public.credit_office_booking(p_account uuid, p_plan_number bigint, p_variable_cost numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; m meal_plans; existing office_acquisition_bookings;
begin
  if not can_approve() then raise exception 'Founder or Operations approval is required' using errcode = '42501'; end if;
  select * into a from business_accounts where id = p_account for update;
  if not found then raise exception 'Office account not found'; end if;
  if a.acquisition_owner_id is null or a.acquisition_campaign_id is null then
    raise exception 'Assign the office to a campaign first';
  end if;
  select * into m from meal_plans where plan_number = p_plan_number for update;
  if not found or m.status not in ('first_paid', 'paid') or (
    exists (select 1 from orders where meal_plan_id = m.id)
    and not exists (select 1 from orders where meal_plan_id = m.id and payment_status = 'paid'
      and status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'))
  ) then
    raise exception 'Choose a booking with recorded payment';
  end if;
  select * into existing from office_acquisition_bookings where plan_id = m.id;
  if existing.plan_id is not null then
    if existing.account_id = a.id then
      if p_variable_cost is not null and p_variable_cost is distinct from existing.variable_cost_zmw then
        update office_acquisition_bookings set variable_cost_zmw = p_variable_cost where plan_id = m.id;
        insert into account_activities(account_id, user_id, kind, detail)
          values(a.id, auth.uid(), 'cost_reconciled', 'Costs reconciled for lunch booking #' || m.plan_number);
      end if;
      return;
    end if;
    raise exception 'That booking is already credited to another account';
  end if;
  insert into office_acquisition_bookings(plan_id, account_id, campaign_id, variable_cost_zmw, recorded_by)
    values(m.id, a.id, a.acquisition_campaign_id, p_variable_cost, auth.uid());
  insert into account_activities(account_id, user_id, kind, detail)
    values(a.id, auth.uid(), 'payment', 'Payment recorded for lunch booking #' || m.plan_number);
end $$;

create or replace function public.office_acquisition_results() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.name), '[]') from (
    select c.id, c.name, count(distinct b.account_id) as paying_offices,
      count(*) as bookings, count(*) - count(distinct b.account_id) as repeat_bookings,
      case when can_see_budget() then count(*) filter (where b.variable_cost_zmw is not null) end as costed_bookings,
      case when can_see_budget() and count(*) = count(b.variable_cost_zmw)
        then sum(coalesce(paid.total, m.total) - b.variable_cost_zmw) end as contribution_zmw
    from office_acquisition_bookings b join meal_plans m on m.id = b.plan_id
      join campaigns c on c.id = b.campaign_id join business_accounts a on a.id = b.account_id
      left join lateral (
        select sum(o.total) as total from orders o where o.meal_plan_id = m.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review')
      ) paid on true
    where (can_approve() or a.acquisition_owner_id = auth.uid()) and m.status in ('first_paid', 'paid')
      and (not exists (select 1 from orders o where o.meal_plan_id = m.id)
        or exists (select 1 from orders o where o.meal_plan_id = m.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review')))
    group by c.id, c.name
  ) x);
end $$;
revoke all on function public.credit_office_booking(uuid, bigint, numeric), public.office_acquisition_results() from public, anon;
grant execute on function public.credit_office_booking(uuid, bigint, numeric), public.office_acquisition_results() to authenticated;


create or replace function public.abm_score(a business_accounts, p abm_profiles) returns jsonb
language plpgsql stable set search_path = public as $abm$
declare s discovery_settings; w jsonb; br jsonb := '[]'; total numeric := 0; pts numeric; k text; staff int;
  has_kind boolean := exists (select 1 from jsonb_array_elements(a.facts) f where f->>'kind' = 'kind');
begin
  select * into s from discovery_settings where id = 1; w := s.abm_weights;
  -- industry
  pts := case when a.industry is not null and p.kinds is not null and exists (select 1 from unnest(p.kinds) x where lower(a.industry) = lower(x) or lower(a.industry) like '%' || split_part(lower(x), '=', 2) || '%') then 1
              when a.industry is not null then 0.4 else 0 end;
  total := total + pts * (w->>'industry')::numeric; br := br || jsonb_build_object('part', 'Kind of business', 'points', round(pts * (w->>'industry')::numeric), 'of', (w->>'industry')::int, 'why', case when pts = 1 then 'One of the kinds this profile targets (' || a.industry || ')' when pts > 0 then 'A business, but not a kind this profile targets' else 'Kind of business unknown' end);
  -- location
  pts := case when a.facts @> '[{"kind":"in_area"}]' then 1 when lower(coalesce(a.address, '') || ' ' || coalesce(a.area, '')) like '%' || lower(coalesce(p.area, 'lusaka')) || '%' then 0.8 else 0 end;
  total := total + pts * (w->>'location')::numeric; br := br || jsonb_build_object('part', 'Location', 'points', round(pts * (w->>'location')::numeric), 'of', (w->>'location')::int, 'why', case when pts = 1 then 'Mapped inside ' || coalesce(p.area, 'the area') when pts > 0 then 'Address in ' || p.area else 'Location not confirmed' end);
  -- need (only facts from their own pages count)
  pts := case when a.facts @> '[{"kind":"need"}]' then 1 else 0 end;
  total := total + pts * (w->>'need')::numeric; br := br || jsonb_build_object('part', 'Evidence of need', 'points', round(pts * (w->>'need')::numeric), 'of', (w->>'need')::int, 'why', case when pts = 1 then 'Their own pages show it: ' || (select f->>'fact' from jsonb_array_elements(a.facts) f where f->>'kind' = 'need' limit 1) else 'No evidence yet: to be checked with them' end);
  -- capacity
  staff := substring(regexp_replace(coalesce(a.size_note, ''), '([0-9]),([0-9]{3})', '\1\2', 'g') from $size$^\s*([0-9]{1,7})(?![0-9,])\s*(?:(?:[-–—]|to)\s*[0-9]{1,7}\s*)?(?:\+\s*)?(?:employees?|staff|people|workers?)?\s*$$size$)::int;
  pts := case when staff >= 50 then 1 when staff >= 15 then 0.7 when a.facts @> '[{"kind":"capacity"}]' then 0.5 else 0 end;
  total := total + pts * (w->>'capacity')::numeric; br := br || jsonb_build_object('part', 'Size and capacity', 'points', round(pts * (w->>'capacity')::numeric), 'of', (w->>'capacity')::int, 'why', case when a.size_note is not null then 'They state: ' || a.size_note when pts > 0 then 'Their pages suggest an established business' else 'Size unknown (not guessed)' end);
  -- access
  pts := case when a.email is not null and a.phone is not null then 1 when a.email is not null or a.phone is not null then 0.7 when a.website is not null then 0.3 else 0 end;
  total := total + pts * (w->>'access')::numeric; br := br || jsonb_build_object('part', 'Way to reach them', 'points', round(pts * (w->>'access')::numeric), 'of', (w->>'access')::int, 'why', case when pts >= 0.7 then 'Public business contact: ' || concat_ws(', ', a.phone, a.email) when pts > 0 then 'Website only (contact form or visit)' else 'No public contact found yet' end);
  -- timing / signals
  pts := case when a.facts @> '[{"kind":"signal"}]' then 1 else 0 end;
  total := total + pts * (w->>'timing')::numeric; br := br || jsonb_build_object('part', 'Buying signal or timing', 'points', round(pts * (w->>'timing')::numeric), 'of', (w->>'timing')::int, 'why', case when pts = 1 then (select f->>'fact' from jsonb_array_elements(a.facts) f where f->>'kind' = 'signal' limit 1) else 'No signal seen' end);
  total := least(100, greatest(0, round(total) + coalesce(a.adjust, 0)));
  if coalesce(a.adjust, 0) <> 0 then br := br || jsonb_build_object('part', 'Your adjustment', 'points', a.adjust, 'of', 0, 'why', coalesce(a.adjust_note, 'Adjusted by hand')); end if;
  return jsonb_build_object('score', total, 'breakdown', br, 'tier', case when total >= (s.abm_tiers->>'tier1')::int then 1 when total >= (s.abm_tiers->>'tier2')::int then 2 else 3 end);
end $abm$;

create or replace function public.inquiries_report_core(p_days int default 14) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d int := greatest(1, least(coalesce(p_days, 14), 90)); today date := lusaka_date(now()); d0 date; since timestamptz;
  money boolean := can_see_earnings(); s discovery_settings;
begin
  perform discovery_staff();
  d0 := today - (d - 1);
  since := d0::timestamp at time zone 'Africa/Lusaka';
  select * into s from discovery_settings where id = 1;
  return (
  with inq as (
    select distinct on (e.visitor, lusaka_date(e.created_at)) lusaka_date(e.created_at) as day, coalesce(nullif(e.channel, ''), 'direct') as channel, e.kind
      from traffic_events e where e.created_at >= since and e.kind in ('whatsapp', 'call', 'enquiry')
     order by e.visitor, lusaka_date(e.created_at), e.created_at),
  chats as (select spent_on as day, 'metaads'::text as channel, sum(coalesce(chats, 0))::int as n from marketing_spend where spent_on >= d0 and chats > 0 group by 1),
  ords as (select lusaka_date(created_at) as day, coalesce(nullif(channel, ''), 'marketplace') as channel, count(*) as n, sum(subtotal) as rev
      from orders where created_at >= since and payment_status = 'paid' and status::text not in ('cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review') group by 1, 2),
  spend as (select spend_channel(source) as channel, sum(amount) as amt, sum(clicks) as clicks from marketing_spend where spent_on >= d0 group by 1),
  per_day as (
    select day, channel, sum(n)::int as n from (select day, channel, count(*) as n from inq group by 1, 2 union all select day, channel, n from chats) z group by 1, 2),
  chans as (
    select channel from per_day union select channel from ords union select channel from spend)
  select jsonb_build_object(
    'days_back', d, 'from', d0, 'to', today, 'goal', s.inquiries_goal_day, 'can_see_money', money,
    'today', (select coalesce(sum(n), 0) from per_day where day = today),
    'yesterday', (select coalesce(sum(n), 0) from per_day where day = today - 1),
    'total', (select coalesce(sum(n), 0) from per_day),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', g.day, 'total', coalesce((select sum(n) from per_day p where p.day = g.day), 0),
                 'by', coalesce((select jsonb_object_agg(channel, n) from per_day p where p.day = g.day), '{}')) order by g.day), '[]')
              from (select generate_series(d0, today, interval '1 day')::date as day) g),
    'channels', (select coalesce(jsonb_agg(x order by (x->>'inquiries')::int desc, (x->>'orders')::int desc), '[]') from (
        select jsonb_build_object('channel', c.channel,
          'inquiries', coalesce((select sum(n) from per_day p where p.channel = c.channel), 0),
          'chats_from_ads', coalesce((select sum(n) from chats h where h.channel = c.channel), 0),
          'orders', coalesce((select sum(n) from ords o where o.channel = c.channel), 0),
          'revenue', case when money then coalesce((select sum(rev) from ords o where o.channel = c.channel), 0) end,
          'spend', (select amt from spend sp where sp.channel = c.channel),
          'clicks', (select clicks from spend sp where sp.channel = c.channel),
          'per_inquiry', (select round(sp.amt / nullif((select sum(n) from per_day p where p.channel = c.channel), 0), 2) from spend sp where sp.channel = c.channel),
          'per_order', (select round(sp.amt / nullif((select sum(n) from ords o where o.channel = c.channel), 0), 2) from spend sp where sp.channel = c.channel)) x
        from chans c) y),
    'kinds', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) n from inq group by 1) k),
    'to_call', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'phone', r.phone, 'kind', r.kind,
                   'wants', coalesce(nullif(concat_ws(' ', r.make, r.model), ''), r.wants, r.category), 'budget', r.budget_max, 'location', r.location, 'when', r.timeframe,
                   'at', r.created_at, 'seen', r.seen_at is not null,
                   'matches', (select count(*) from buyer_matches m where m.request_id = r.id)) order by r.seen_at nulls first, r.created_at desc), '[]')
                from (select * from buyer_requests where status = 'open' and created_at > now() - interval '14 days' order by seen_at nulls first, created_at desc limit 25) r),
    'followups', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'phone', l.phone, 'stage', l.stage, 'interest', l.interest, 'due', l.next_follow_up) order by l.next_follow_up), '[]')
                from (select * from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= today order by next_follow_up limit 25) l),
    'followups_count', (select count(*) from leads where stage::text in ('new', 'contacted', 'engaged') and next_follow_up <= today),
    'posts', (select coalesce(jsonb_agg(to_jsonb(p) order by coalesce(p.views, p.reach, 0) desc), '[]')
                from (select id, platform, kind, left(caption, 140) as caption, url, posted_at, reach, views, likes, comments, shares, saves, clicks
                        from social_posts where posted_at > now() - interval '30 days' order by coalesce(views, reach, 0) desc limit 12) p),
    'social', (select jsonb_build_object('state', (select state from discovery_sources where key = 'meta'), 'ok_at', ok_at, 'tried_at', tried_at, 'page', page_name,
                 'instagram', ig_name, 'ad_account', ad_account, 'currency', currency, 'parts', parts, 'error', error) from social_sync where id = 1),
    'tracking', jsonb_build_object(
      'analytics', coalesce((select value #>> '{}' from settings where key = 'analytics_id'), '') ~* '^G-',
      'pixel', coalesce((select value #>> '{}' from settings where key = 'meta_pixel_id'), '') ~ '^\d{10,20}$',
      'usd_rate', s.usd_zmw_rate)
  ) from (select 1) one);
end $$;

create or replace function public.acq_attribute(p_days int default 120) returns jsonb
language plpgsql security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 120), 730)));
  bad text[] := array['cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'];
  r record; src jsonb; e jsonb; n int := 0; d int := 0; m int := 0;
begin
  -- orders (shop, including lunch orders)
  for r in select o.*, c.phone, ot.visitor, ot.via from orders o left join customers c on c.id = o.customer_id left join order_touches ot on ot.order_id = o.id where o.created_at >= since loop
    if r.status::text = any (bad) then delete from acq_conversions where order_id = r.id; continue; end if;
    select jsonb_build_object('engine', 'abm', 'ref', b.account_id, 'method', 'lead', 'evidence', 'Confirmed office lunch booking LP' || m.plan_number) into src
      from office_acquisition_bookings b join meal_plans m on m.id = b.plan_id where b.plan_id = r.meal_plan_id;
    if src is null then src := acq_source(r.phone, r.created_at, r.visitor, r.via, r.id); end if;
    if src is null then delete from acq_conversions where order_id = r.id; continue; end if;
    e := acq_order_earnings(r.id);
    insert into acq_conversions (kind, order_id, number, engine, ref_id, method, evidence, converted_at, paid, sales, earnings, earnings_final)
    values ('order', r.id, r.order_number, src->>'engine', (src->>'ref')::uuid, src->>'method', src->>'evidence', r.created_at,
            r.payment_status::text = 'paid', coalesce(r.subtotal, 0) - coalesce(r.discount, 0), (e->>'earnings')::numeric, (e->>'final')::boolean)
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
    select jsonb_build_object('engine', 'abm', 'ref', b.account_id, 'method', 'lead', 'evidence', 'Confirmed office lunch booking LP' || r.plan_number) into src
      from office_acquisition_bookings b where b.plan_id = r.id;
    if src is null then src := acq_source(r.customer_phone, r.created_at, null, null, null); end if;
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


alter table public.buyer_matches add column if not exists possible boolean not null default false;
alter table public.buyer_matches drop constraint if exists buyer_matches_status_check;
alter table public.buyer_matches add constraint buyer_matches_status_check check (status in ('new','sent','dismissed','invalidated'));

create or replace function public.buyer_fit(q buyer_requests, p products)
returns jsonb language plpgsql stable set search_path = public as $$
declare v jsonb := coalesce(p.page->'vehicle', '{}'); nm text := lower(coalesce(p.name, '')); txt text;
  reasons text[] := '{}'; score int := 50; yr int; possible boolean := false; over numeric := null; ws text[]; hit int := 0; inname int := 0; w text;
  money text := 'K' || to_char(p.price, 'FM999,999,999');
begin
  -- live, sellable, from an approved seller, in stock where stock is counted
  if p.status <> 'published' or coalesce(p.lunch_only, false) then return null; end if;
  if p.vendor_id is not null and not exists (select 1 from vendors where id = p.vendor_id and status = 'approved') then return null; end if;
  if coalesce(p.tracks_stock, false) and p.fulfilment = 'in_stock' and coalesce(p.stock_available, 0) <= 0 then return null; end if;
  if p.price is null or p.price <= 0 then return null; end if;

  if q.kind = 'car' then
    if p.offering_type is distinct from 'vehicle' then return null; end if;
    if coalesce(q.make, '') <> '' then
      if not (lower(coalesce(v->>'make', '')) = lower(q.make) or nm like '%' || lower(q.make) || '%') then return null; end if;
    end if;
    if coalesce(q.model, '') <> '' then
      if not (lower(coalesce(v->>'model', '')) like '%' || lower(q.model) || '%' or nm like '%' || lower(q.model) || '%') then return null; end if;
    end if;
    if coalesce(q.make, '') <> '' or coalesce(q.model, '') <> '' then reasons := reasons || trim(coalesce(nullif(v->>'make', ''), initcap(q.make), '') || ' ' || coalesce(nullif(v->>'model', ''), initcap(coalesce(q.model, '')))); end if;
    -- a body type is required when it is all they named
    if coalesce(q.body, '') <> '' then
      if lower(coalesce(v->>'body', '')) like lower(split_part(q.body, ' ', 1)) || '%' then score := score + 10; reasons := reasons || (v->>'body');
      elsif coalesce(q.make, '') = '' and coalesce(q.model, '') = '' then return null;
      else possible := true; reasons := reasons || 'Requested body type needs checking'; end if;
    end if;
    yr := coalesce(substring(coalesce(v->>'year', '') from '^(19[0-9]{2}|20[0-9]{2})$')::int, nullif(substring(nm from '(19[89][0-9]|20[0-4][0-9])'), '')::int);
    if q.year_min is not null then
      if yr is null then possible := true; reasons := reasons || 'Year not stated, ask the seller';
      elsif yr < q.year_min then return null;
      else score := score + 10; reasons := reasons || (yr || ' (you said ' || q.year_min || ' or newer)'); end if;
    elsif yr is not null then reasons := reasons || yr::text; end if;
    if coalesce(q.fuel, '') <> '' and lower(coalesce(v->>'fuel', '')) = lower(q.fuel) then score := score + 5; reasons := reasons || (v->>'fuel'); end if;
    if coalesce(q.transmission, '') <> '' and lower(coalesce(v->>'transmission', '')) = lower(q.transmission) then score := score + 5; reasons := reasons || (v->>'transmission'); end if;
    if coalesce(q.location, '') <> '' and lower(coalesce(v->>'location', p.page->>'location_text', '')) like '%' || lower(q.location) || '%' then score := score + 5; reasons := reasons || ('In ' || q.location); end if;
  else
    if p.offering_type = 'vehicle' then return null; end if;
    ws := buyer_words(coalesce(q.wants, '') || ' ' || coalesce(q.category, ''));
    if coalesce(array_length(ws, 1), 0) = 0 then return null; end if;
    txt := nm || ' ' || lower(coalesce(p.category, '')) || ' ' || lower(coalesce(p.description, ''));
    foreach w in array ws loop
      if txt ~ ('\m' || w) then hit := hit + 1; end if;
      if (nm || ' ' || lower(coalesce(p.category, ''))) ~ ('\m' || w) then inname := inname + 1; end if;
    end loop;
    -- at least one word in its name or department, and most of what they asked for somewhere on the page
    if inname = 0 or hit * 2 < array_length(ws, 1) then return null; end if;
    score := score + least(30, hit * 10);
    reasons := reasons || ('Matches "' || left(coalesce(q.wants, q.category), 40) || '"');
  end if;

  if q.kind = 'car' and ((nullif(q.fuel, '') is not null and lower(q.fuel) is distinct from lower(v->>'fuel'))
    or (nullif(q.transmission, '') is not null and lower(q.transmission) is distinct from lower(v->>'transmission'))) then
    possible := true; reasons := reasons || 'Fuel or transmission preference needs checking';
  end if;
  if q.budget_max is not null and q.budget_max > 0 then
    if p.price > q.budget_max * 1.15 then return null; end if;
    if p.price > q.budget_max then possible := true; over := p.price - q.budget_max; score := score - 15; reasons := reasons || (money || ', K' || to_char(over, 'FM999,999,999') || ' over your budget');
    else score := score + 10 + round(10 * (1 - p.price / q.budget_max))::int; reasons := reasons || (money || ', within your K' || to_char(q.budget_max, 'FM999,999,999')); end if;
  else reasons := reasons || money; end if;
  return jsonb_build_object('score', greatest(1, score), 'reasons', to_jsonb(reasons), 'over', over, 'possible', possible);
end $$;

create or replace function public.buyer_add_match(q buyer_requests, p products, f jsonb, p_tell boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare mid uuid;
begin
  insert into buyer_matches (request_id, product_id, score, reasons, over_budget, price, shown_at_request, status, possible)
  values (q.id, p.id, (f->>'score')::int, array(select jsonb_array_elements_text(f->'reasons')), nullif(f->>'over', '')::numeric, p.price, not p_tell, case when p_tell then 'new' else 'sent' end, coalesce((f->>'possible')::boolean, false))
  on conflict (request_id, product_id) do nothing returning id into mid;
  if mid is null then return false; end if;
  if p_tell then
    if q.lead_id is not null then
      insert into lead_activities (lead_id, kind, note) values (q.lead_id, 'system', left('Match for their request: ' || p.name || ' (K' || to_char(p.price, 'FM999,999,999') || '). Tell them.', 1000));
      update leads set next_follow_up = lusaka_date(now()), updated_at = now() where id = q.lead_id and stage in ('new', 'contacted', 'engaged');
    end if;
    if q.notify and coalesce(q.email, '') <> '' and not coalesce((f->>'possible')::boolean, false) then
      perform queue_email(q.email, 'buyer_match',
        case when q.kind = 'car' then 'A car that matches your request is on ZaMarket' else 'Something you asked for is on ZaMarket' end,
        'Hi ' || coalesce(nullif(split_part(trim(coalesce(q.name, '')), ' ', 1), ''), 'there') || ',' || E'\n\n'
        || 'You asked us to tell you when ' || case when q.kind = 'car' then 'a car like this' else 'this' end || ' came in. This one was just listed:' || E'\n\n'
        || p.name || E'\n' || array_to_string(array(select jsonb_array_elements_text(f->'reasons')), E'\n') || E'\n\n'
        || 'Reply on WhatsApp or tap the button to see it.' || E'\n\n'
        || 'Don''t want these any more? Open zamarket.shop/find/stop/' || q.code || ' and we will stop.',
        '/p/' || p.slug);
      update buyer_matches set emailed_at = now() where id = mid;
    end if;
  end if;
  return true;
end $$;

create or replace function public.refresh_saved_buyer_matches() returns trigger
language plpgsql security definer set search_path = public as $$
declare entry record; fit jsonb;
begin
  for entry in select q.*, m.id as match_id, m.status as match_status from buyer_matches m
    join buyer_requests q on q.id = m.request_id
    where m.product_id = new.id and m.status <> 'dismissed' and q.status = 'open'
  loop
    select buyer_fit(q, new) into fit from buyer_requests q where q.id = entry.id;
    if fit is null then
      update buyer_matches set status = 'invalidated' where id = entry.match_id;
    else
      update buyer_matches set score = (fit->>'score')::int, price = new.price,
        reasons = array(select jsonb_array_elements_text(fit->'reasons')),
        over_budget = (fit->>'over')::numeric, possible = (fit->>'possible')::boolean,
        status = case when entry.match_status = 'invalidated' then
          case when emailed_at is null then 'new' else 'sent' end else entry.match_status end
        where id = entry.match_id;
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.refresh_saved_buyer_matches() from public, anon, authenticated;
drop trigger if exists trg_refresh_saved_buyer_matches on public.products;
create trigger trg_refresh_saved_buyer_matches after update of status, price, page, name, stock_available, tracks_stock, fulfilment, vendor_id, category, description, offering_type, lunch_only on public.products
for each row execute function public.refresh_saved_buyer_matches();

create or replace function public.save_account_draft(p_id uuid, p_draft text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform discovery_staff();
  if length(trim(coalesce(p_draft, ''))) < 20 then raise exception 'The message is too short'; end if;
  update business_accounts set draft = left(trim(p_draft), 2000), stage = case when stage in ('discovered', 'researched', 'outreach_approved', 'sent', 'follow_up') and draft is distinct from left(trim(p_draft), 2000) then 'message_ready' else stage end, updated_at = now() where id = p_id;
  insert into account_activities (account_id, kind, detail) values (p_id, 'draft', 'Message edited');
end $$;

create or replace function public.email_account(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; assigned uuid;
begin
  perform discovery_staff();
  select * into a from business_accounts where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if a.opted_out then raise exception 'They asked not to be contacted'; end if;
  if a.email is null then raise exception 'No public email for this business'; end if;
  if a.stage not in ('outreach_approved', 'sent', 'follow_up') then raise exception 'Approve the message first'; end if;
  if exists (select 1 from account_activities where account_id = a.id and kind = 'emailed' and created_at > now() - interval '2 days') then raise exception 'Already emailed in the last 2 days'; end if;
  perform queue_email(a.email, 'abm_outreach', case (select offer from abm_profiles where id = a.profile_id) when 'lunch' then 'Lunch for your office' else 'ZaMarket' end, a.draft, '/');
  insert into account_activities (account_id, kind, detail) values (a.id, 'emailed', 'Queued to ' || a.email);
  perform set_account_stage(a.id, case when a.stage = 'outreach_approved' then 'sent' else 'follow_up' end, 'by email');
end $$;

create or replace function public.submit_buyer_request(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_kind text := case payload->>'kind' when 'car' then 'car' else 'product' end;
  v_name text := left(trim(coalesce(payload->>'name', '')), 80);
  v_phone text := norm_phone(payload->>'phone');
  v_email text := nullif(lower(trim(coalesce(payload->>'email', ''))), '');
  v_make text := nullif(left(trim(coalesce(payload->>'make', '')), 40), '');
  v_model text := nullif(left(trim(coalesce(payload->>'model', '')), 60), '');
  v_wants text := nullif(left(trim(coalesce(payload->>'wants', '')), 400), '');
  v_budget numeric := nullif(regexp_replace(coalesce(payload->>'budget', ''), '[^0-9.]', '', 'g'), '')::numeric;
  v_year int := nullif(regexp_replace(coalesce(payload->>'year_min', ''), '[^0-9]', '', 'g'), '')::int;
  v_time text := case when payload->>'timeframe' in ('now', 'month', 'quarter', 'looking') then payload->>'timeframe' end;
  v_what text; v_lead uuid; r buyer_requests; out jsonb;
begin
  if v_name = '' then raise exception 'Please enter your name'; end if;
  if length(v_phone) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email doesn''t look right. Leave it empty if you prefer WhatsApp.'; end if;
  if v_kind = 'car' and v_make is null and v_model is null and coalesce(payload->>'body', '') = '' then raise exception 'Tell us the make, the model or the type of car'; end if;
  if v_kind = 'product' and coalesce(length(v_wants), 0) < 3 then raise exception 'Tell us what you are looking for'; end if;
  if v_year is not null and (v_year < 1980 or v_year > extract(year from now())::int + 1) then v_year := null; end if;
  if (select count(*) from buyer_requests where phone = v_phone and created_at > now() - interval '1 hour') >= 4 then
    raise exception 'We already have your requests. We will get back to you soon.';
  end if;
  v_what := case when v_kind = 'car'
    then 'Find my car: ' || concat_ws(' ', v_make, v_model, nullif(payload->>'body', ''), case when v_year is not null then v_year || '+' end, case when v_budget is not null then 'up to K' || to_char(v_budget, 'FM999,999,999') end)
    else 'Find my product: ' || v_wants || case when v_budget is not null then ' (up to K' || to_char(v_budget, 'FM999,999,999') || ')' else '' end end;
  v_lead := upsert_lead(v_name, v_phone, 'organic', left(v_what, 240), null, null, null, null, v_email, case when v_kind = 'car' then 'find_car' else 'find_product' end);
  perform lead_ref(v_lead, payload->>'ref');
  insert into lead_activities (lead_id, kind, note) values (v_lead, 'note', left(v_what || coalesce('. When: ' || v_time, '') || coalesce('. ' || nullif(payload->>'note', ''), ''), 1000));
  insert into buyer_requests (kind, lead_id, name, phone, email, wants, make, model, body, year_min, budget_max, fuel, transmission, category, location, timeframe, notify, ref, landing)
  values (v_kind, v_lead, v_name, v_phone, v_email, v_wants, v_make, v_model, nullif(left(payload->>'body', 40), ''), v_year, v_budget,
          nullif(left(payload->>'fuel', 20), ''), nullif(left(payload->>'transmission', 20), ''), nullif(left(payload->>'category', 60), ''),
          nullif(left(payload->>'location', 40), ''), v_time, coalesce((payload->>'notify')::boolean, true),
          nullif(lower(left(payload->>'ref', 40)), ''), nullif(left(payload->>'landing', 200), ''))
  returning * into r;
  perform buyer_match_request(r.id, false);
  select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'slug', p.slug, 'price', p.price, 'image', p.images[1], 'reasons', to_jsonb(m.reasons), 'over', m.over_budget, 'possible', m.possible) order by m.score desc), '[]')
    into out from (select * from buyer_matches where request_id = r.id order by possible, score desc limit 6) m join products p on p.id = m.product_id;
  return jsonb_build_object('code', r.code, 'reference', 'W' || upper(right(r.code, 5)), 'matches', out);
end $$;

create or replace function public.discovery_claim(p_campaign uuid, p_source text, p_trigger text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s discovery_settings; c discovery_campaigns; src discovery_sources; run uuid; spent numeric; cspent numeric; qq discovery_queries; reserve numeric := 0;
  is_service boolean := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
begin
  if not is_service then perform discovery_staff(); end if;
  perform pg_advisory_xact_lock(hashtext('discovery_spend'));   -- one claim at a time, so two runs can't both squeeze under the cap
  select * into s from discovery_settings where id = 1;
  if not s.enabled then return jsonb_build_object('ok', false, 'why', 'The machine is switched off in Settings'); end if;
  select * into src from discovery_sources where key = p_source;
  if not found or src.state <> 'ready' then return jsonb_build_object('ok', false, 'why', 'That source is not available'); end if;
  if not src.enabled then return jsonb_build_object('ok', false, 'why', src.name || ' is switched off in Sources'); end if;
  if p_source = 'web_search' then reserve := s.reserve_usd; else reserve := s.reserve_read_usd; end if;   -- both follow what runs really cost
  if p_campaign is not null then
    select * into c from discovery_campaigns where id = p_campaign for update;
    if not found then return jsonb_build_object('ok', false, 'why', 'Campaign not found'); end if;
    if p_trigger = 'schedule' and c.status <> 'active' then return jsonb_build_object('ok', false, 'why', 'Campaign paused'); end if;
    if c.running_until > now() then return jsonb_build_object('ok', false, 'why', 'This campaign is already running. Try again in a few minutes.'); end if;
    if p_source = 'web_search' and not (p_source = any (c.sources)) then return jsonb_build_object('ok', false, 'why', 'Web search is not chosen for this campaign'); end if;
  end if;
  -- spent includes what running searches have reserved
  spent := discovery_spent(null);
  if spent + reserve > s.monthly_budget_usd then
    insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
    values (p_campaign, p_source, p_trigger, 'skipped', 'Monthly research budget reached', auth.uid(), now());
    if p_campaign is not null and p_trigger = 'schedule' then
      update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign;
    end if;
    return jsonb_build_object('ok', false, 'why', 'The monthly spending limit is reached. Raise it in Settings or wait for next month.');
  end if;
  if p_campaign is not null then
    cspent := discovery_spent(p_campaign);
    if cspent + reserve > c.max_cost_month_usd then
      insert into discovery_runs (campaign_id, source, trigger, status, error, started_by, finished_at)
      values (p_campaign, p_source, p_trigger, 'skipped', 'Campaign monthly research limit reached', auth.uid(), now());
      if p_trigger = 'schedule' then update discovery_campaigns set next_run_at = (date_trunc('month', now() at time zone 'Africa/Lusaka') + interval '1 month') at time zone 'Africa/Lusaka' where id = p_campaign; end if;
      return jsonb_build_object('ok', false, 'why', 'This campaign''s monthly limit is reached.');
    end if;
    if p_source = 'web_search' then
      qq := discovery_pick_query(c.id);
      if qq.id is null then return jsonb_build_object('ok', false, 'why', 'Every search phrase for this campaign has been retired. Add new phrases or bring some back.'); end if;
    end if;
    update discovery_campaigns set running_until = now() + interval '4 minutes', query_cursor = query_cursor + 1, updated_at = now() where id = c.id;
  end if;
  insert into discovery_runs (campaign_id, source, trigger, query, query_id, cost_usd, started_by)
  values (p_campaign, p_source, p_trigger, qq.query, qq.id, reserve, auth.uid()) returning id into run;
  return jsonb_build_object('ok', true, 'run', run, 'query', qq.query, 'max_age_days', s.max_age_days,
    'campaign', case when p_campaign is null then null else (to_jsonb(c) - 'max_cost_month_usd') - 'created_by' end);
end $$;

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
  if exists (select 1 from discovery_sources where key = p_step and paused_until > now()) then
    return jsonb_build_object('ok', false, 'why', (select name || ' is paused until ' || to_char(paused_until at time zone 'Africa/Lusaka', 'HH24:MI DD Mon') || ': ' || coalesce(pause_reason, 'the provider was unavailable') || '. Import a list meanwhile, or try later.' from discovery_sources where key = p_step));
  end if;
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
  reserve := case p_step when 'company_site' then s.reserve_read_usd * jsonb_array_length(todo) when 'abm_web' then s.reserve_usd when 'abm_people' then s.reserve_usd * jsonb_array_length(todo) else 0 end;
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
  return jsonb_build_object('ok', true, 'run', run, 'step', p_step, 'kind', kind, 'todo', todo, 'profile', (to_jsonb(p) - 'max_cost_month_usd' - 'last_error'));
end $$;

-- An SEO/Meta job lease may also be delivered twice by the background host.
alter table public.automation_jobs add column if not exists worker_started_at timestamptz;
create or replace function public.start_automation_worker(p_key text, p_sent_at timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update automation_jobs set worker_started_at = now() where key = p_key
    and running_until > now() and last_attempt_at <= p_sent_at + interval '1 millisecond'
    and (worker_started_at is null or worker_started_at < last_attempt_at);
  return found;
end $$;
revoke all on function public.start_automation_worker(text, timestamptz) from public, anon, authenticated;
grant execute on function public.start_automation_worker(text, timestamptz) to service_role;

create or replace function public.set_account_stage_core(p_id uuid, p_stage text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a business_accounts; s discovery_settings; v_lead uuid; delays int[];
begin
  perform discovery_staff();
  select * into a from business_accounts where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if p_stage not in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved', 'sent', 'follow_up', 'replied', 'meeting', 'proposal', 'won', 'lost', 'disqualified', 'opted_out') then raise exception 'Unknown stage'; end if;
  if p_stage in ('sent', 'follow_up') and a.opted_out then raise exception 'They asked not to be contacted'; end if;
  if p_stage = 'sent' and a.stage not in ('outreach_approved', 'sent', 'follow_up') then raise exception 'Approve the message first'; end if;
  select * into s from discovery_settings where id = 1; delays := coalesce(s.abm_followups, '{3,7}');
  if p_stage = 'opted_out' then
    update business_accounts set opted_out = true, stage = 'lost', follow_up_on = null, updated_at = now() where id = a.id;
  elsif p_stage = 'sent' then
    update business_accounts set stage = 'sent', sent_at = coalesce(sent_at, now()), follow_up_on = case when a.follow_ups < coalesce(array_length(delays, 1), 2) then lusaka_date(now()) + delays[a.follow_ups + 1] end, updated_at = now() where id = a.id;
  elsif p_stage = 'follow_up' then
    if a.stage not in ('sent', 'follow_up') or a.follow_up_on is null then
      raise exception 'Send an approved message before recording a follow-up';
    end if;
    update business_accounts set stage = 'follow_up', follow_ups = a.follow_ups + 1,
      follow_up_on = case when a.follow_ups + 1 < coalesce(array_length(delays, 1), 2) then lusaka_date(now()) + delays[a.follow_ups + 2] else null end, updated_at = now() where id = a.id;
  else
    update business_accounts set stage = p_stage, follow_up_on = case when p_stage in ('replied', 'meeting', 'proposal', 'won', 'lost', 'disqualified') then null else follow_up_on end,
      value_note = case when p_stage in ('won', 'lost') then coalesce(nullif(left(trim(coalesce(p_note, '')), 300), ''), value_note) else value_note end, updated_at = now() where id = a.id;
    -- a reply makes them an office lead in Customer Finder (one place to work them)
    if p_stage in ('replied', 'meeting', 'proposal', 'won') and a.lead_id is null then
      insert into leads (name, company, phone, area, list, channel, stage, interest, notes, next_follow_up)
      values (a.name, a.name, a.phone, a.area, 'office', 'cold', 'engaged', case (select offer from abm_profiles where id = a.profile_id) when 'lunch' then 'Weekly lunch' else 'Business account' end,
              left('From ABM. ' || coalesce((a.brief->>'what_they_do'), ''), 400), lusaka_date(now()) + 1)
      returning id into v_lead;
      update business_accounts set lead_id = v_lead where id = a.id;
    end if;
  end if;
  insert into account_activities (account_id, kind, detail) values (a.id, 'stage', p_stage || coalesce(': ' || nullif(trim(p_note), ''), ''));
end $$;

create or replace function public.mk_partners(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
begin
  if not (is_founder() or is_staff() or is_marketer()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'days', p_days,
    'affiliates', (select coalesce(jsonb_agg(x order by (x->>'sales')::numeric desc nulls last, x->>'joined' desc), '[]') from (
        select jsonb_build_object('id', r.id, 'name', r.full_name, 'phone', r.phone, 'email', r.email, 'location', r.location, 'experience', left(r.experience, 300),
          'code', r.code, 'status', r.status, 'joined', r.created_at, 'source', r.application_source, 'target', r.monthly_target,
          'orders', (select count(*) from orders o where o.reseller_id = r.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review')),
          'sales', (select coalesce(sum(o.subtotal), 0) from orders o where o.reseller_id = r.id and o.created_at >= since and o.status::text not in ('cancelled', 'fraud_review')),
          'orders_all', (select count(*) from orders o where o.reseller_id = r.id and o.status::text not in ('cancelled', 'fraud_review')),
          'last_sale', (select max(o.created_at) from orders o where o.reseller_id = r.id and o.status::text not in ('cancelled', 'fraud_review')),
          'clicks', (select count(*) from traffic_events e where e.ref_code = lower(r.code) and e.kind = 'visit' and e.created_at >= since)) x
        from resellers r) z),
    'sellers', (select coalesce(jsonb_agg(x order by x->>'joined' desc), '[]') from (
        select jsonb_build_object('id', v.id, 'name', v.business_name, 'owner', v.owner_name, 'phone', v.phone, 'email', v.email, 'location', v.location,
          'category', v.category, 'description', left(v.description, 300), 'links', v.links, 'status', v.status, 'joined', v.created_at, 'slug', v.slug,
          'trust', v.trust_level, 'live_products', (select count(*) from products p where p.vendor_id = v.id and p.status = 'published'),
          'first_paid_order', (select min(o.created_at) from orders o join order_items i on o.id = i.order_id where i.vendor_id = v.id and o.payment_status = 'paid' and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review')),
          'products_waiting', (select count(*) from products p where p.vendor_id = v.id and p.status = 'submitted'),
          'orders', (select count(distinct oi.order_id) from order_items oi join orders o on o.id = oi.order_id join products p on p.id = oi.product_id
                      where p.vendor_id = v.id and o.created_at >= since and o.payment_status = 'paid' and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review'))) x
        from vendors v) z));
end $$;

commit;

-- ============================================================
-- SECTION 58 of 58 — 20261202d_growth_coordination_REVIEW.sql
-- ============================================================

-- 58. Campaign plans, channel work and approval. Apply after SQL 57.
begin;

alter table public.vendors add column if not exists application_source text not null default 'direct';
alter table public.vendors add column if not exists application_campaign text not null default 'organic';

create table if not exists public.growth_plans (
  campaign_id uuid primary key references public.campaigns(id) on delete restrict,
  objective text not null check (objective in ('buyer','service','seller','affiliate','partner','reactivate','referral','category')),
  offer text not null check (length(offer) between 3 and 200),
  audience text not null check (length(audience) between 3 and 200),
  region text not null check (length(region) between 2 and 100),
  qualification text not null check (length(qualification) between 3 and 600),
  target int not null check (target between 1 and 100000),
  owner_id uuid not null references public.profiles(id),
  due_on date not null,
  state text not null default 'draft' check (state in ('draft','active','paused','completed','archived')),
  approved_budget_zmw numeric(14,2) not null default 0 check (approved_budget_zmw >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.growth_tasks (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.growth_plans(campaign_id) on delete restrict,
  channel text not null check (channel in ('abm','inbound','seo','social','ads','referrals','partners','seller','followup')),
  title text not null,
  rationale text not null,
  route text not null,
  external_action boolean not null default false,
  state text not null default 'ready' check (state in ('ready','awaiting_approval','approved','done','skipped')),
  approved_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  unique(campaign_id, channel)
);
create index if not exists growth_tasks_campaign on public.growth_tasks(campaign_id, state);

create table if not exists public.growth_events (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references public.growth_plans(campaign_id),
  task_id uuid references public.growth_tasks(id),
  actor_id uuid references public.profiles(id),
  action text not null,
  evidence text,
  created_at timestamptz not null default now()
);
create index if not exists growth_events_recent on public.growth_events(campaign_id, id desc);

alter table public.growth_plans enable row level security;
alter table public.growth_tasks enable row level security;
alter table public.growth_events enable row level security;
revoke all on public.growth_plans, public.growth_tasks, public.growth_events from public, anon, authenticated;

create or replace function public.save_growth_plan(payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  plan growth_plans;
  campaign uuid := (payload->>'campaign_id')::uuid;
  objective_key text := payload->>'objective';
  operator_id uuid;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(campaign::text, 58));
  if not exists (select 1 from campaigns where id = campaign and status in ('draft','active','paused')) then
    raise exception 'Choose an existing draft, active or paused campaign';
  end if;
  select * into plan from growth_plans where campaign_id = campaign for update;
  if found and (plan.state <> 'draft' or (plan.owner_id <> auth.uid() and not can_approve())) then
    raise exception 'Only the owner or Operations can edit a draft';
  end if;
  operator_id := coalesce(plan.owner_id, auth.uid());
  if nullif(payload->>'owner_id','') is not null then
    if not can_approve() then raise exception 'Only founder or Operations can assign a plan'; end if;
    operator_id := (payload->>'owner_id')::uuid;
  end if;
  if not exists (select 1 from profiles where id = operator_id and role::text in ('founder','ops','marketing')) then
    raise exception 'Choose a member of the growth team';
  end if;
  insert into growth_plans(campaign_id, objective, offer, audience, region, qualification, target, owner_id, due_on)
  values(campaign, objective_key, trim(payload->>'offer'), trim(payload->>'audience'), trim(payload->>'region'),
    trim(payload->>'qualification'), (payload->>'target')::int, operator_id, (payload->>'due_on')::date)
  on conflict(campaign_id) do update set objective = excluded.objective, offer = excluded.offer, audience = excluded.audience,
    region = excluded.region, qualification = excluded.qualification, target = excluded.target, owner_id = excluded.owner_id,
    due_on = excluded.due_on, updated_at = now();

  -- Drafts can be regenerated. Once activated, work and approval history are retained.
  delete from growth_tasks where campaign_id = campaign;
  insert into growth_tasks(campaign_id, channel, title, rationale, route, external_action, state)
  select campaign, item.channel, item.title, item.rationale, '/admin/marketing/' || item.route, item.external_action,
    case when item.external_action then 'awaiting_approval' else 'ready' end
  from (values
    ('abm','Research suitable organizations','Record fit, public contact evidence and buying intent separately.','abm',false,array['service','seller','partner']),
    ('inbound','Work inbound requests','Start with people who have already expressed interest. Confirm fit and availability.','inquiries',false,array['buyer','service','category']),
    ('seo','Review search demand and landing pages','Use measured search performance and real inventory when choosing a page.','seo-engine',false,array['buyer','service','category']),
    ('social','Prepare a tracked social post','Use a link for this offer so inquiries and checkout can be traced. Publish through the platform after approval.','launch',true,array['buyer','service','seller','affiliate','category']),
    ('ads','Review a paid acquisition test','Confirm the audience, landing page, conversion goal and platform spending limit before running any ads.','inquiries',true,array['buyer','service','category']),
    ('referrals','Prepare referral outreach','Choose eligible customers and confirm the reward terms already approved for the offer.','launch',true,array['referral','reactivate']),
    ('partners','Review affiliate and partner opportunities','Record the partner, offer, responsibilities and how introductions will be credited.','partners',false,array['affiliate','partner']),
    ('seller','Check seller activation','Follow each approved seller through a live listing and the first paid order.','partners',false,array['seller']),
    ('followup','Qualify leads and verify outcomes','Assign an owner, set the next action, and reconcile commercial outcomes against their original records.','leads',false,array['buyer','service','seller','affiliate','partner','reactivate','referral','category'])
  ) item(channel,title,rationale,route,external_action,objectives)
  where objective_key = any(item.objectives);
  insert into growth_events(campaign_id, actor_id, action) values(campaign, auth.uid(), 'plan_saved');
  return campaign;
end $$;

create or replace function public.set_growth_plan(p_campaign uuid, p_state text, p_budget numeric default null) returns void
language plpgsql security definer set search_path = public as $$
declare plan growth_plans;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = p_campaign for update;
  if not found or (plan.owner_id <> auth.uid() and not can_approve()) then raise exception 'Plan access denied'; end if;
  if p_state = 'active' and not exists (select 1 from campaigns where id = p_campaign and status = 'active') then
    raise exception 'Activate the tracking campaign first';
  end if;
  if p_budget is not null and (not can_approve() or p_budget < 0 or p_budget = 'NaN'::numeric or p_state <> 'active') then
    raise exception 'Founder or Operations sets the plan budget at authorization';
  end if;
  if not (
    (p_state = 'active' and plan.state in ('draft','paused') and can_approve()) or
    (p_state = 'paused' and plan.state = 'active') or
    (p_state = 'completed' and plan.state in ('active','paused') and can_approve()) or
    (p_state = 'archived' and plan.state = 'completed' and can_approve())
  ) then raise exception 'That plan transition is unavailable'; end if;
  update growth_plans set state = p_state, approved_budget_zmw = coalesce(p_budget, approved_budget_zmw),
    updated_at = now() where campaign_id = p_campaign;
  insert into growth_events(campaign_id, actor_id, action) values(p_campaign, auth.uid(), 'plan_' || p_state);
end $$;

-- Internal spending records for provider work performed outside ZaMarket.
create table if not exists public.growth_spend (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.growth_plans(campaign_id),
  category text not null check (category in ('research','ads','referrals','contractors','other')),
  item text not null check (length(item) between 3 and 180),
  reserved_zmw numeric(14,2) not null check (reserved_zmw > 0 and reserved_zmw <> 'NaN'::numeric),
  actual_zmw numeric(14,2) check (actual_zmw >= 0 and actual_zmw <> 'NaN'::numeric),
  state text not null default 'reserved' check (state in ('reserved','reconciled','cancelled')),
  recorded_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists growth_spend_campaign on public.growth_spend(campaign_id);
alter table public.growth_spend enable row level security;
revoke all on public.growth_spend from public, anon, authenticated;

create or replace function public.set_growth_task(p_task uuid, p_state text, p_evidence text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  task growth_tasks;
  plan growth_plans;
  proof text := nullif(trim(left(p_evidence, 600)), '');
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = (select campaign_id from growth_tasks where id = p_task) for update;
  if not found or (plan.owner_id <> auth.uid() and not can_approve()) then raise exception 'Plan access denied'; end if;
  if plan.state <> 'active' or not exists (select 1 from campaigns where id = plan.campaign_id and status = 'active') then
    raise exception 'Activate the plan and tracking campaign before working these tasks';
  end if;
  select * into task from growth_tasks where id = p_task for update;
  if not found then raise exception 'Task not found'; end if;
  if not (
    (p_state = 'approved' and task.state = 'awaiting_approval' and can_approve() and proof is not null
      and (task.channel <> 'ads' or exists (select 1 from growth_spend s where s.campaign_id = plan.campaign_id and s.category = 'ads' and s.state = 'reserved'))) or
    (p_state = 'done' and task.state in ('ready','approved') and proof is not null) or
    (p_state = 'skipped' and task.state in ('ready','awaiting_approval','approved') and proof is not null)
  ) then raise exception 'That action needs approval, a permitted state and an evidence note'; end if;
  update growth_tasks set state = p_state, approved_by = case when p_state = 'approved' then auth.uid() else approved_by end,
    updated_at = now() where id = p_task;
  insert into growth_events(campaign_id, task_id, actor_id, action, evidence)
  values(task.campaign_id, p_task, auth.uid(), 'task_' || p_state, proof);
end $$;

create or replace function public.growth_workspace(p_campaign uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare plan growth_plans;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  if p_campaign is null then
    return jsonb_build_object(
      'campaigns', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'state', p.state)
        order by c.created_at desc), '[]') from campaigns c left join growth_plans p on p.campaign_id = c.id
        where (p.campaign_id is null and c.status in ('draft','active','paused')) or
          (p.campaign_id is not null and (can_approve() or p.owner_id = auth.uid()))),
      'team', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.full_name) order by t.full_name), '[]')
        from profiles t where can_approve() and t.role::text in ('founder','ops','marketing')));
  end if;
  select * into plan from growth_plans where campaign_id = p_campaign;
  if not found then return null; end if;
  if plan.owner_id <> auth.uid() and not can_approve() then raise exception 'Plan access denied'; end if;
  return jsonb_build_object(
    'plan', case when can_see_budget() then to_jsonb(plan) else to_jsonb(plan) - 'approved_budget_zmw' end,
    'tasks', (select coalesce(jsonb_agg(to_jsonb(t) order by t.channel), '[]') from growth_tasks t where t.campaign_id = p_campaign),
    'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.id desc), '[]')
      from (select id, action, evidence, created_at, task_id from growth_events where campaign_id = p_campaign and (can_see_budget() or action not like 'spend_%') order by id desc limit 30) e),
    'crm', (select coalesce(jsonb_object_agg(stage, amount), '{}')
      from (select stage, count(*) as amount from leads l where l.campaign_id = p_campaign
        and (can_approve() or l.owner_id = auth.uid() or l.owner_id is null) group by stage) s),
    'crm_queue', (select coalesce(jsonb_agg(to_jsonb(a) order by a.due nulls last, a.id), '[]') from (
      select l.id, l.name, l.stage, l.next_follow_up as due, p.full_name as owner
      from leads l left join profiles p on p.id = l.owner_id where l.campaign_id = p_campaign
        and l.stage::text in ('new','contacted','engaged')
        and (can_approve() or l.owner_id = auth.uid() or l.owner_id is null)
      order by l.next_follow_up nulls last, l.created_at limit 30) a),
    'attributed_orders', (select count(*) from orders o where o.campaign_id = p_campaign and o.payment_status = 'paid'
      and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review')),
    'sellers_activated', (select count(*) from vendors s join campaigns c on c.id = p_campaign
      where s.application_campaign = c.code and s.status = 'approved' and exists (
        select 1 from order_items i join orders o on o.id = i.order_id where i.vendor_id = s.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review'))),
    'affiliates_selling', (select count(*) from resellers r join campaigns c on c.id = p_campaign
      where r.application_campaign = c.code and r.status = 'approved' and exists (
        select 1 from orders o where o.reseller_id = r.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review'))),
    'paid_offices', (select count(distinct b.account_id) from office_acquisition_bookings b join meal_plans m on m.id = b.plan_id
      where b.campaign_id = p_campaign and m.status in ('first_paid','paid')
      and (not exists (select 1 from orders o where o.meal_plan_id = m.id) or exists (
        select 1 from orders o where o.meal_plan_id = m.id and o.payment_status = 'paid'
          and o.status::text not in ('cancelled','refunded','returned','failed_delivery','fraud_review')))));
end $$;

revoke all on function public.save_growth_plan(jsonb), public.set_growth_plan(uuid,text,numeric),
  public.set_growth_task(uuid,text,text), public.growth_workspace(uuid) from public, anon;
grant execute on function public.save_growth_plan(jsonb), public.set_growth_plan(uuid,text,numeric),
  public.set_growth_task(uuid,text,text), public.growth_workspace(uuid) to authenticated;
create or replace function public.apply_without_account(p_kind text, p_name text, p_phone text, p_area text,
  p_details text default null, p_source text default null, p_campaign text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v uuid; who text; tell text;
begin
  if p_kind not in ('reseller', 'vendor') then return false; end if;
  if length(norm_phone(p_phone)) < 10 or length(trim(coalesce(p_name, ''))) < 2 then return false; end if;
  who := case when p_kind = 'vendor' then 'seller' else 'affiliate' end;
  -- One application per phone every 10 minutes is plenty.
  if exists (select 1 from leads where phone = norm_phone(p_phone) and source = who || '_application' and created_at > now() - interval '10 minutes') then return true; end if;
  v := upsert_lead(left(trim(p_name), 80), p_phone,
    case when lower(coalesce(p_source, '')) ~ '(facebook|instagram|meta|fb|ig|ad)' then 'paid' else 'organic' end,
    left('Wants to become a ZaMarket ' || who || coalesce(' · ' || nullif(trim(p_area), ''), '') || coalesce(' · ' || nullif(trim(p_details), ''), '')
      || coalesce(' · from ' || nullif(trim(p_source), ''), '') || coalesce(' / ' || nullif(trim(p_campaign), ''), ''), 300),
    (select id from campaigns where code = lower(trim(p_campaign)) and status = 'active' and goal = case when p_kind = 'vendor' then 'vendors' else 'resellers' end), null, null, null, null, who || '_application');
  if v is null then return false; end if;
  update leads set area = coalesce(nullif(left(trim(p_area), 80), ''), area), next_follow_up = current_date, updated_at = now() where id = v;
  -- Tell the team at once, by email, if an alert address is set.
  select nullif(trim(both '"' from value::text), '') into tell from settings where key = 'alert_email';
  if tell is not null then
    perform queue_email(tell, 'application',
      'New ' || who || ' application: ' || left(trim(p_name), 60),
      E'Name: ' || left(trim(p_name), 80) || E'\nPhone: ' || norm_phone(p_phone) || E'\nArea: ' || coalesce(nullif(trim(p_area), ''), '-')
        || coalesce(E'\nAbout: ' || nullif(left(trim(p_details), 200), ''), '') || coalesce(E'\nCame from: ' || nullif(trim(p_source), ''), '')
        || E'\n\nCall or WhatsApp them today. They are in Leads.',
      '/admin/leads');
  end if;
  return true;
end $$;

create or replace function public.link_growth_lead(p_lead uuid, p_campaign uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  lead leads;
  plan growth_plans;
begin
  if not can_market() then raise exception 'Marketing access is required' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = p_campaign for share;
  if not found or (plan.owner_id <> auth.uid() and not can_approve()) then raise exception 'Plan access denied'; end if;
  if plan.state not in ('draft','active') then raise exception 'Link leads to a draft or active plan'; end if;
  select * into lead from leads where id = p_lead for update;
  if not found or (lead.owner_id is not null and lead.owner_id <> auth.uid() and not can_approve()) then
    raise exception 'Lead access denied';
  end if;
  if lead.campaign_id = p_campaign then return; end if;
  if lead.campaign_id is not null and not can_approve() then
    raise exception 'Ask Operations to reassign an already attributed lead';
  end if;
  update leads set campaign_id = p_campaign, owner_id = coalesce(owner_id, plan.owner_id), updated_at = now() where id = p_lead;
  insert into lead_activities(lead_id, user_id, kind, note) values(p_lead, auth.uid(), 'system', 'Linked to acquisition plan');
  insert into growth_events(campaign_id, actor_id, action) values(p_campaign, auth.uid(), 'lead_linked');
end $$;
revoke all on function public.link_growth_lead(uuid,uuid) from public, anon;
grant execute on function public.link_growth_lead(uuid,uuid) to authenticated;

create or replace function public.reserve_growth_spend(p_campaign uuid, p_id uuid, p_category text, p_item text, p_amount numeric) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  plan growth_plans;
  prior growth_spend;
  used numeric;
  amount numeric := round(p_amount, 2);
  description text := nullif(trim(p_item), '');
begin
  if not can_approve() then raise exception 'Founder or Operations authorizes spending' using errcode = '42501'; end if;
  select * into plan from growth_plans where campaign_id = p_campaign for update;
  if not found or plan.state <> 'active' or not exists (select 1 from campaigns where id = p_campaign and status = 'active') then
    raise exception 'Activate the plan and tracking campaign before authorizing spend';
  end if;
  if p_id is null or amount is null or amount <= 0 or amount = 'NaN'::numeric then raise exception 'Enter a positive reservation amount'; end if;
  select * into prior from growth_spend where id = p_id;
  if found then
    if prior.campaign_id = p_campaign and prior.category = p_category and prior.item = description and prior.reserved_zmw = amount then return prior.id; end if;
    raise exception 'This reservation reference is already in use';
  end if;
  select coalesce(sum(case when state = 'reconciled' then actual_zmw else reserved_zmw end),0)
    into used from growth_spend where campaign_id = p_campaign and state <> 'cancelled';
  if used + amount > plan.approved_budget_zmw then raise exception 'This amount exceeds the remaining campaign budget'; end if;
  insert into growth_spend(id,campaign_id,category,item,reserved_zmw,recorded_by)
    values(p_id,p_campaign,p_category,description,amount,auth.uid());
  insert into growth_events(campaign_id, actor_id, action) values(p_campaign, auth.uid(), 'spend_reserved');
  return p_id;
end $$;

create or replace function public.finish_growth_spend(p_id uuid, p_actual numeric, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare
  item growth_spend;
  amount numeric := round(p_actual,2);
  proof text := nullif(trim(left(p_note,600)), '');
begin
  if not can_approve() then raise exception 'Founder or Operations reconciles spending' using errcode = '42501'; end if;
  perform 1 from growth_plans where campaign_id = (select campaign_id from growth_spend where id = p_id) for update;
  select * into item from growth_spend where id = p_id for update;
  if not found then raise exception 'Reservation not found'; end if;
  if item.state <> 'reserved' then
    if item.actual_zmw is not distinct from amount then return; end if;
    raise exception 'The reservation has already been closed';
  end if;
  if proof is null or amount < 0 or amount = 'NaN'::numeric then raise exception 'Record the receipt or cancellation evidence'; end if;
  update growth_spend set actual_zmw = amount, state = case when amount is null then 'cancelled' else 'reconciled' end where id = p_id;
  insert into growth_events(campaign_id,actor_id,action,evidence)
    values(item.campaign_id,auth.uid(),case when amount is null then 'spend_cancelled' else 'spend_reconciled' end, proof);
end $$;

create or replace function public.growth_spend_report(p_campaign uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not can_see_budget() then raise exception 'Budget access is required' using errcode = '42501'; end if;
  return (select jsonb_build_object(
    'budget', p.approved_budget_zmw,
    'reserved', coalesce(sum(i.reserved_zmw) filter(where i.state = 'reserved'), 0),
    'actual', coalesce(sum(i.actual_zmw) filter(where i.state = 'reconciled'), 0),
    'items', coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc) filter(where i.id is not null), '[]'))
    from growth_plans p left join growth_spend i on i.campaign_id = p.campaign_id
    where p.campaign_id = p_campaign group by p.campaign_id);
end $$;
revoke all on function public.reserve_growth_spend(uuid,uuid,text,text,numeric),
  public.finish_growth_spend(uuid,numeric,text), public.growth_spend_report(uuid) from public, anon;
grant execute on function public.reserve_growth_spend(uuid,uuid,text,text,numeric),
  public.finish_growth_spend(uuid,numeric,text), public.growth_spend_report(uuid) to authenticated;

commit;
