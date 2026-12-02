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
