-- SQL 71: ABM stopped because the profile's own monthly limit (US$1) was used up
-- on 6 Dec; every half hour since, it has been skipped. This raises that one
-- profile's limit to US$5. The overall machine limit stays US$15 a month.
update abm_profiles set max_cost_month_usd = 5, updated_at = now() where status = 'active' and max_cost_month_usd < 5;
select name, max_cost_month_usd as limit_usd,
  (select round(coalesce(sum(cost_usd), 0)::numeric, 2) from discovery_runs r where r.icp_id = p.id and r.started_at >= date_trunc('month', now())) as spent_this_month_usd
from abm_profiles p;
