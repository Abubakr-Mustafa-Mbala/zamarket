-- Why are no office emails going out? The answer, on the Emails sent tab.
--
-- 1. The scheduler leaves a note every time it runs (every 2 minutes): when,
--    and what the automatic email step did (sent one, outside hours, nothing
--    to send, or an error). If the note is old, the scheduler has stopped.
-- 2. A count of offices that could be emailed right now, and why the others
--    can't: no email address, tier too low, already emailed, unsubscribed.

create table if not exists public.job_heartbeats (
  key text primary key,
  at timestamptz not null default now(),
  result jsonb
);
alter table public.job_heartbeats enable row level security;
revoke all on public.job_heartbeats from anon, authenticated;

create or replace function public.mk_email_pool() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t timestamp := now() at time zone 'Africa/Lusaka';
  r jsonb := '[]';
  p abm_profiles;
  hb job_heartbeats;
begin
  perform discovery_staff();
  select * into hb from job_heartbeats where key = 'office_emails';
  for p in select * from abm_profiles where status = 'active' order by created_at loop
    r := r || jsonb_build_object(
      'profile', p.name,
      'on', coalesce(p.auto_email, false) and p.email_body is not null,
      'per_day', p.email_per_day,
      'min_tier', p.email_min_tier,
      'sent_today', (select count(*) from account_activities x join business_accounts b on b.id = x.account_id
                      where b.profile_id = p.id and x.kind = 'emailed' and x.detail like 'Automatic%'
                        and x.created_at >= (date_trunc('day', t) at time zone 'Africa/Lusaka')),
      'ready', (select count(*) from business_accounts b
                 where b.profile_id = p.id and not b.opted_out and b.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
                   and b.stage in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved')
                   and b.tier <= p.email_min_tier
                   and not exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed')),
      'ready_if_tier_3', (select count(*) from business_accounts b
                 where b.profile_id = p.id and not b.opted_out and b.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
                   and b.stage in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved')
                   and b.tier = 3 and p.email_min_tier < 3
                   and not exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed')),
      'no_email', (select count(*) from business_accounts b
                 where b.profile_id = p.id and not b.opted_out and (b.email is null or b.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
                   and b.tier <= p.email_min_tier and b.stage not in ('won', 'lost')),
      'lower_tier', (select count(*) from business_accounts b
                 where b.profile_id = p.id and not b.opted_out and b.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
                   and b.tier > p.email_min_tier
                   and not exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed')),
      'emailed', (select count(distinct b.id) from business_accounts b join account_activities x on x.account_id = b.id and x.kind = 'emailed'
                 where b.profile_id = p.id),
      'unsubscribed', (select count(*) from business_accounts b where b.profile_id = p.id and b.opted_out)
    );
  end loop;
  return jsonb_build_object(
    'now', t,
    'sending_hours', not (extract(isodow from t) > 5 or extract(hour from t) < 8 or extract(hour from t) >= 16),
    'last_run', hb.at,
    'last_result', hb.result,
    'profiles', r);
end $$;
revoke all on function public.mk_email_pool() from public, anon;
grant execute on function public.mk_email_pool() to authenticated;

-- The answer straight away, in the SQL editor results:
-- emails queued per day this week, then how many offices are ready to email.
select (created_at at time zone 'Africa/Lusaka')::date as day, count(*) as office_emails,
       count(*) filter (where sent_at is not null) as sent, count(*) filter (where error is not null and sent_at is null) as problems
  from email_outbox where kind = 'abm_outreach' and created_at > now() - interval '8 days'
 group by 1 order by 1;

select p.name as profile, p.auto_email as switched_on, p.email_min_tier as up_to_tier,
  (select count(*) from business_accounts b where b.profile_id = p.id and not b.opted_out and b.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     and b.stage in ('researched','approved','channel_verified','message_ready','outreach_approved') and b.tier <= p.email_min_tier
     and not exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed')) as ready_to_email_now,
  (select count(*) from business_accounts b where b.profile_id = p.id and not b.opted_out and b.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     and b.tier > p.email_min_tier and not exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed')) as have_email_but_lower_tier,
  (select count(*) from business_accounts b where b.profile_id = p.id and not b.opted_out and b.email is null and b.tier <= p.email_min_tier) as right_tier_but_no_email,
  (select count(distinct x.account_id) from account_activities x join business_accounts b on b.id = x.account_id where b.profile_id = p.id and x.kind = 'emailed') as already_emailed
  from abm_profiles p where p.status = 'active' order by p.created_at;
