-- Posters in the academy: a poster carries a price, so it leaves the academy
-- by itself when that price changes or the listing is no longer for sale.
create or replace function public.share_kit_live() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'kind', k.kind, 'title', k.title, 'caption', k.caption, 'cta', k.cta, 'slug', k.slug,
      'item_kind', k.item_kind, 'file', k.file, 'voice_file', k.voice_file, 'thumb', k.thumb, 'photo', k.photo, 'end', k.end_info,
      'seconds', k.seconds, 'end_at', k.end_at, 'has_sound', k.has_sound, 'at', k.created_at) order by k.created_at desc), '[]'::jsonb)
  from public.share_kit k
  where k.active and case
    when k.kind = 'poster' then exists (select 1 from public.public_products p where (p.slug = k.slug or p.id::text = k.slug)
      and p.price = (k.end_info->>'price_num')::numeric)
    else k.item_kind <> 'product' or k.slug is null
      or exists (select 1 from public.public_products p where p.slug = k.slug or p.id::text = k.slug) end
$$;
revoke all on function public.share_kit_live() from public;
grant execute on function public.share_kit_live() to anon, authenticated;
notify pgrst, 'reload schema';
