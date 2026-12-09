-- SQL 69: why ABM and lead discovery did not run (read only, changes nothing).
select 'Master switch (discovery_settings.enabled)' as item, enabled::text as value from discovery_settings where id = 1
union all select 'Monthly budget (US$)', monthly_budget_usd::text from discovery_settings where id = 1
union all select 'Spent this month on searches (US$)', coalesce(round(sum(cost_usd)::numeric, 2), 0)::text from discovery_runs where started_at >= date_trunc('month', now())
union all select 'Active ABM profiles', count(*)::text from abm_profiles where status = 'active'
union all select 'ABM profiles due now', count(*)::text from abm_profiles where status = 'active' and next_run_at <= now() and coalesce(running_until, now() - interval '1 second') < now()
union all select 'Next ABM run due at (Lusaka)', to_char(min(next_run_at) at time zone 'Africa/Lusaka', 'DD Mon HH24:MI') from abm_profiles where status = 'active'
union all select 'Active lead discovery campaigns', count(*)::text from discovery_campaigns where status = 'active'
union all select 'Last scheduled run of anything (Lusaka)', to_char(max(started_at) at time zone 'Africa/Lusaka', 'DD Mon HH24:MI') from discovery_runs where trigger = 'schedule'
union all select 'Last scheduled run started by the bell/emails job (Lusaka)', to_char(max(ran_at) at time zone 'Africa/Lusaka', 'DD Mon HH24:MI') from automation_runs where job = 'growth_jobs';

select name, status, last_step, fail_count, to_char(next_run_at at time zone 'Africa/Lusaka', 'DD Mon HH24:MI') as next_run, running_until, max_cost_month_usd from abm_profiles order by name;

select key, enabled, state, to_char(last_ok_at at time zone 'Africa/Lusaka', 'DD Mon HH24:MI') as last_ok, to_char(last_error_at at time zone 'Africa/Lusaka', 'DD Mon HH24:MI') as last_error_at, left(last_error, 200) as last_error from discovery_sources order by key;

select source, trigger, status, to_char(started_at at time zone 'Africa/Lusaka', 'DD Mon HH24:MI') as started, found, saved, cost_usd, left(error, 200) as error from discovery_runs order by started_at desc limit 20;
