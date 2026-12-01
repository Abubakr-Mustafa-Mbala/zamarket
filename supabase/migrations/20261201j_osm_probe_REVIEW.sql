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
