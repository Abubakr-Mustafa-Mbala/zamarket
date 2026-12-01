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