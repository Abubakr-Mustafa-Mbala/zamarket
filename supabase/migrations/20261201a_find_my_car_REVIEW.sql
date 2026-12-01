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