create table if not exists public.manager_days (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  done text[] not null default '{}',
  calls int not null default 0,
  posts int not null default 0,
  note text,
  reported_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.manager_days enable row level security;
drop policy if exists manager_days_own on public.manager_days;
create policy manager_days_own on public.manager_days for select using (user_id = auth.uid() or is_staff());

create table if not exists public.manager_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 2 and 160),
  link text,
  members int check (members is null or members >= 0),
  selling text not null default 'yes' check (selling in ('yes', 'some_days', 'no')),
  joined_on date not null default lusaka_date(now()),
  last_shared date,
  shares int not null default 0,
  removed boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists manager_groups_user on public.manager_groups (user_id, removed);
alter table public.manager_groups enable row level security;
drop policy if exists manager_groups_read on public.manager_groups;
create policy manager_groups_read on public.manager_groups for select using (user_id = auth.uid() or is_staff());

create or replace function public.manager_day_tick(p_task text, p_done boolean)
returns text[] language plpgsql security definer set search_path to 'public' as $$
declare v text[]; today date := lusaka_date(now());
begin
  if not exists (select 1 from managers where user_id = auth.uid() and status = 'active') then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_task is null or length(p_task) > 60 then raise exception 'Unknown task'; end if;
  insert into manager_days (user_id, day) values (auth.uid(), today) on conflict do nothing;
  update manager_days set
    done = case when p_done then array(select distinct unnest(done || p_task)) else array_remove(done, p_task) end,
    updated_at = now()
  where user_id = auth.uid() and day = today returning done into v;
  return v;
end $$;

create or replace function public.manager_day_save(p_calls int, p_posts int, p_note text, p_reported boolean default false)
returns void language plpgsql security definer set search_path to 'public' as $$
declare today date := lusaka_date(now());
begin
  if not exists (select 1 from managers where user_id = auth.uid() and status = 'active') then raise exception 'Not allowed' using errcode = '42501'; end if;
  insert into manager_days (user_id, day) values (auth.uid(), today) on conflict do nothing;
  update manager_days set calls = greatest(0, least(coalesce(p_calls, calls), 500)), posts = greatest(0, least(coalesce(p_posts, posts), 100)),
         note = left(nullif(trim(coalesce(p_note, note)), ''), 600),
         reported_at = case when p_reported then now() else reported_at end, updated_at = now()
   where user_id = auth.uid() and day = today;
end $$;

create or replace function public.manager_group_add(p_name text, p_link text, p_members int, p_selling text)
returns uuid language plpgsql security definer set search_path to 'public' as $$
declare v uuid;
begin
  if not exists (select 1 from managers where user_id = auth.uid() and status = 'active') then raise exception 'Not allowed' using errcode = '42501'; end if;
  if coalesce(p_link, '') <> '' and p_link !~* '^https?://([a-z0-9-]+\.)*(facebook\.com|fb\.com)/' then raise exception 'Paste the group link from Facebook (it starts with https://www.facebook.com/groups/)'; end if;
  insert into manager_groups (user_id, name, link, members, selling)
  values (auth.uid(), trim(p_name), nullif(trim(coalesce(p_link, '')), ''), p_members, coalesce(nullif(p_selling, ''), 'yes'))
  returning id into v;
  return v;
end $$;

create or replace function public.manager_group_update(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if p_action = 'shared' then
    update manager_groups set last_shared = lusaka_date(now()), shares = shares + case when last_shared = lusaka_date(now()) then 0 else 1 end
     where id = p_id and user_id = auth.uid();
  elsif p_action = 'unshared' then
    update manager_groups set last_shared = null, shares = greatest(shares - 1, 0) where id = p_id and user_id = auth.uid() and last_shared = lusaka_date(now());
  elsif p_action = 'remove' then
    update manager_groups set removed = true where id = p_id and user_id = auth.uid();
  elsif p_action = 'restore' then
    update manager_groups set removed = false where id = p_id and user_id = auth.uid();
  else
    raise exception 'Unknown action';
  end if;
end $$;

create or replace function public.manager_day()
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare m managers; today date := lusaka_date(now()); d manager_days;
begin
  select * into m from managers where user_id = auth.uid() and status = 'active';
  if m.user_id is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into d from manager_days where user_id = m.user_id and day = today;
  return jsonb_build_object(
    'today', today,
    'weekday', trim(to_char(today, 'Day')),
    'day_off', m.day_off,
    'done', coalesce(to_jsonb(d.done), '[]'::jsonb),
    'calls', coalesce(d.calls, 0), 'posts', coalesce(d.posts, 0), 'note', d.note, 'reported_at', d.reported_at,
    'links', jsonb_build_object(
      'facebook', (select value #>> '{}' from settings where key = 'social_facebook'),
      'instagram', (select value #>> '{}' from settings where key = 'social_instagram'),
      'tiktok', (select value #>> '{}' from settings where key = 'social_tiktok')),
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'link', g.link, 'members', g.members, 'selling', g.selling,
                  'joined_on', g.joined_on, 'last_shared', g.last_shared, 'shares', g.shares) order by (g.last_shared = today) nulls first, g.last_shared nulls first, g.joined_on desc), '[]')
                 from manager_groups g where g.user_id = m.user_id and not g.removed),
    'groups_joined_today', (select count(*) from manager_groups where user_id = m.user_id and not removed and joined_on = today),
    'groups_shared_today', (select count(*) from manager_groups where user_id = m.user_id and not removed and last_shared = today),
    'quiet', (select coalesce(jsonb_agg(q order by q.last_sale nulls first, q.joined), '[]') from (
        select r.id, r.full_name as name, r.phone, r.location as area, r.created_at as joined,
               (select max(o.created_at) from orders o where o.reseller_id = r.id and o.status::text not in ('cancelled', 'fraud_review')) as last_sale,
               (select count(*) from traffic_events e where e.ref_code = lower(r.code) and e.kind = 'visit' and e.created_at >= now() - interval '7 days') as clicks
          from resellers r
         where r.status::text = 'approved'
           and not exists (select 1 from orders o where o.reseller_id = r.id and o.created_at >= now() - interval '14 days' and o.status::text not in ('cancelled', 'fraud_review'))
           and not exists (select 1 from manager_days md where md.user_id = m.user_id and md.day > today - 7 and ('aff:' || r.id::text) = any (md.done))
         order by 6 nulls first limit 8) q)
  );
end $$;

revoke all on function public.manager_day_tick(text, boolean), public.manager_day_save(int, int, text, boolean), public.manager_group_add(text, text, int, text),
  public.manager_group_update(uuid, text), public.manager_day() from public, anon;
grant execute on function public.manager_day_tick(text, boolean), public.manager_day_save(int, int, text, boolean), public.manager_group_add(text, text, int, text),
  public.manager_group_update(uuid, text), public.manager_day() to authenticated;
