-- Videos (and later posters) the team gives to affiliates. They are shown in
-- the academy (Al-Halaqa), where each download gets the affiliate's own link.
begin;
create table if not exists public.share_kit (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('video', 'poster')),
  title text not null check (length(trim(title)) between 2 and 140),
  caption text not null default '' check (length(caption) <= 3000),
  cta text not null default '' check (length(cta) <= 60),
  slug text,                       -- the page on ZaMarket it promotes; empty = the marketplace
  item_kind text not null default 'product',
  file text not null,              -- in the public bucket share-kit
  voice_file text,                 -- the same sound without the nasheed, when there is one
  thumb text,
  photo text,                      -- the product photo on the closing card
  end_info jsonb not null default '{}'::jsonb,
  seconds numeric not null default 0,
  end_at numeric,                  -- when the closing card starts
  has_sound boolean not null default true,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists share_kit_live_idx on public.share_kit (kind, created_at desc) where active;
alter table public.share_kit enable row level security;
revoke all on public.share_kit from anon, authenticated;
grant select on public.share_kit to authenticated;
grant insert, update on public.share_kit to authenticated;
drop policy if exists "team manages the share kit" on public.share_kit;
create policy "team manages the share kit" on public.share_kit for all to authenticated
  using (is_staff() or can_market()) with check (is_staff() or can_market());

-- What the academy shows. Only what is switched on; a product that is no
-- longer for sale leaves by itself. Nothing internal is returned.
create or replace function public.share_kit_live() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'kind', k.kind, 'title', k.title, 'caption', k.caption, 'cta', k.cta, 'slug', k.slug,
      'item_kind', k.item_kind, 'file', k.file, 'voice_file', k.voice_file, 'thumb', k.thumb, 'photo', k.photo, 'end', k.end_info,
      'seconds', k.seconds, 'end_at', k.end_at, 'has_sound', k.has_sound, 'at', k.created_at) order by k.created_at desc), '[]'::jsonb)
  from public.share_kit k
  where k.active and (k.item_kind <> 'product' or k.slug is null
    or exists (select 1 from public.public_products p where p.slug = k.slug or p.id::text = k.slug))
$$;
revoke all on function public.share_kit_live() from public;
grant execute on function public.share_kit_live() to anon, authenticated;

-- The academy knows an affiliate by their private academy code (32 letters
-- and numbers, theirs alone). It gives back only what their own link needs.
create or replace function public.academy_affiliate(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('code', r.code, 'name', split_part(trim(r.full_name), ' ', 1), 'phone', r.phone)
  from public.resellers r
  where length(coalesce(p_code, '')) >= 24 and r.academy_code = p_code and r.status = 'approved' and r.code is not null
  limit 1
$$;
revoke all on function public.academy_affiliate(text) from public;
grant execute on function public.academy_affiliate(text) to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('share-kit', 'share-kit', true, 62914560, array['video/mp4', 'audio/mp4', 'image/jpeg', 'image/png'])
  on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "zm share kit team add" on storage.objects;
create policy "zm share kit team add" on storage.objects for insert to authenticated with check (bucket_id = 'share-kit' and (is_staff() or can_market()));
notify pgrst, 'reload schema';
commit;
