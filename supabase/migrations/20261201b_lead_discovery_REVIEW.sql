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
