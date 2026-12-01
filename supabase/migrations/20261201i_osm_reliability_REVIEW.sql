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
