-- The daily briefing is email only. SQL 77.
-- It was also posted on the bell every morning, so the founder saw it twice.
-- New briefings no longer make a bell notification, and the old ones are
-- archived (kept, not deleted). The email and the job itself are unchanged.
drop trigger if exists trg_notif_briefing on public.daily_briefings;
update public.notifications set archived_at = coalesce(archived_at, now()), read_at = coalesce(read_at, now())
 where kind = 'briefing_ready' and archived_at is null;
select (select count(*) from notifications where kind = 'briefing_ready' and archived_at is null) as still_showing,
       exists (select 1 from pg_trigger where tgname = 'trg_notif_briefing') as trigger_left;
