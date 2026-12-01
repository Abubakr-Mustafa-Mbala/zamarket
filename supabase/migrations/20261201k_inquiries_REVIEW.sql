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
