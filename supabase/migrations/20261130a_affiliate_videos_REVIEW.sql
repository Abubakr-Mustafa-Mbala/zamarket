-- ============================================================
-- 43. Affiliates make their own videos.
-- An approved affiliate can use the video maker for any LIVE product, car or
-- lunch plan, with their own link (the AI helps write and match photos, with
-- a daily limit). The AI voice stays with the team: an affiliate asks for it
-- with a request, and the founder makes it. Requests also email the founder.
-- Sellers are not given the video maker.
-- Also: the video helpers added lately (the cook's words, car facts, car
-- lines) are allowed for the team again.
-- Safe to re-run.
-- ============================================================

alter table public.ai_assist_uses drop constraint if exists ai_assist_uses_task_check;
alter table public.ai_assist_uses add constraint ai_assist_uses_task_check check (task in ('lead', 'listing', 'voice', 'video'));

drop function if exists public.claim_ai_assist(text);
create or replace function public.claim_ai_assist(p_task text, p_item uuid default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); staff boolean; a uuid; per_hour int := 12; per_day int := 30;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  staff := is_staff() or can_market();
  a := my_reseller_id();
  if p_task in ('lead', 'voice') then
    if not staff then raise exception 'Marketing permission required' using errcode = '42501'; end if;
  elsif p_task = 'listing' then
    if not (staff or exists (select 1 from vendors where user_id = uid and status = 'approved')) then
      raise exception 'Only sellers and staff can use this' using errcode = '42501';
    end if;
  elsif p_task = 'video' then
    -- The team: anything. An affiliate: only a live product, car or lunch plan.
    if not staff then
      if a is null or not exists (select 1 from resellers where id = a and status = 'approved') then
        raise exception 'Only approved affiliates can make videos' using errcode = '42501';
      end if;
      if p_item is null or not (exists (select 1 from products where id = p_item and status = 'published')
                                or exists (select 1 from meal_deals where id = p_item and status = 'published')) then
        raise exception 'Videos can only be made of live listings' using errcode = '42501';
      end if;
      per_hour := 30; per_day := 80;
    end if;
  else
    raise exception 'Unknown task';
  end if;
  perform pg_advisory_xact_lock(hashtext('assist:' || uid::text));
  if staff then per_hour := 60; per_day := 300; end if;
  if (select count(*) from ai_assist_uses where user_id = uid and created_at >= now() - interval '1 hour') >= per_hour
     or (select count(*) from ai_assist_uses where user_id = uid and created_at >= now() - interval '1 day') >= per_day then
    return false;
  end if;
  insert into ai_assist_uses (user_id, task) values (uid, p_task);
  return true;
end $$;
revoke all on function public.claim_ai_assist(text, uuid) from public, anon;
grant execute on function public.claim_ai_assist(text, uuid) to authenticated;

-- An affiliate's request to the team: "read my video with the AI voice", or
-- "make a video of this for me".
create table if not exists public.video_requests (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid references vendors(id) on delete cascade,
  product_id uuid references products(id) on delete set null,
  deal_id uuid references meal_deals(id) on delete set null,
  kind text not null default 'ai_voice' check (kind in ('ai_voice', 'video')),
  note text,
  status text not null default 'open' check (status in ('open', 'done', 'declined')),
  reply text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  done_at timestamptz
);
-- Who asked: an affiliate (a first version of this section had sellers).
alter table public.video_requests add column if not exists reseller_id uuid references resellers(id) on delete cascade;
alter table public.video_requests alter column vendor_id drop not null;
create index if not exists video_requests_open_idx on public.video_requests(status, created_at desc);
alter table public.video_requests enable row level security;
revoke all on public.video_requests from anon;
grant select on public.video_requests to authenticated;
drop policy if exists video_requests_read on public.video_requests;
create policy video_requests_read on public.video_requests for select to authenticated
  using (is_staff() or can_market() or reseller_id = my_reseller_id());

create or replace function public.request_video(p_kind text, p_product uuid default null, p_deal uuid default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare a uuid := my_reseller_id(); r uuid; tell text; what text; who text;
begin
  if a is null or not exists (select 1 from resellers where id = a and status = 'approved') then raise exception 'Only approved affiliates can ask for this' using errcode = '42501'; end if;
  if p_kind not in ('ai_voice', 'video') then raise exception 'Unknown request'; end if;
  if p_product is null and p_deal is null then raise exception 'Pick a listing first'; end if;
  if p_product is not null and not exists (select 1 from products where id = p_product and status = 'published') then raise exception 'This listing is not live' using errcode = '42501'; end if;
  if p_deal is not null and not exists (select 1 from meal_deals where id = p_deal and status = 'published') then raise exception 'This lunch plan is not live' using errcode = '42501'; end if;
  if (select count(*) from video_requests where reseller_id = a and status = 'open') >= 10 then raise exception 'You already have 10 requests waiting. We will get to them soon.'; end if;
  insert into video_requests (reseller_id, product_id, deal_id, kind, note)
  values (a, p_product, p_deal, p_kind, nullif(left(trim(coalesce(p_note, '')), 400), '')) returning id into r;
  select coalesce((select name from products where id = p_product), (select title from meal_deals where id = p_deal), 'a listing') into what;
  select coalesce(nullif(trim(full_name), ''), 'An affiliate') into who from resellers where id = a;
  select nullif(trim(both '"' from value::text), '') into tell from settings where key = 'alert_email';
  if tell is not null then
    perform queue_email(tell, 'video_request',
      who || ' asks for ' || case when p_kind = 'ai_voice' then 'an AI voice-over' else 'a video' end,
      who || ' asks for ' || case when p_kind = 'ai_voice' then 'the AI voice on a video of ' else 'a video of ' end || what || '.'
        || coalesce(E'\nNote: ' || nullif(trim(p_note), ''), '') || E'\n\nOpen the video maker to see it.',
      '/admin/videos');
  end if;
  return r;
end $$;
revoke all on function public.request_video(text, uuid, uuid, text) from public, anon;
grant execute on function public.request_video(text, uuid, uuid, text) to authenticated;

create or replace function public.answer_video_request(p_id uuid, p_status text, p_reply text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (is_staff() or can_market()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_status not in ('open', 'done', 'declined') then raise exception 'Unknown status'; end if;
  update video_requests set status = p_status, reply = nullif(left(trim(coalesce(p_reply, '')), 400), ''),
    done_at = case when p_status = 'open' then null else now() end where id = p_id;
end $$;
revoke all on function public.answer_video_request(uuid, text, text) from public, anon;
grant execute on function public.answer_video_request(uuid, text, text) to authenticated;
