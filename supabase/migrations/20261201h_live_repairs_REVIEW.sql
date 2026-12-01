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
