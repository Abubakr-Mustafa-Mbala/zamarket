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
