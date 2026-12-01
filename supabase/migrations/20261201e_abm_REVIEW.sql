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
