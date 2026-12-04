-- 64. A landing page's introduction, written from the listings on it.
-- Opening "Review and publish" fills the introduction box with plain facts from
-- the live listings that fit the page (how many, the years, the price range,
-- a few names). You read it, change anything, and publish. Nothing is invented.
begin;

create or replace function public.landing_intro_draft(p_id uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare l seo_landing_pages; items jsonb; n int; lo numeric; hi numeric; y0 int; y1 int; names text; k text := 'K';
begin
  perform discovery_staff();
  select * into l from seo_landing_pages where id = p_id;
  if not found then return null; end if;
  items := seo_items(l.filter, l.kind, 48);
  n := jsonb_array_length(items);
  if n = 0 then return null; end if;
  select min((x->>'price')::numeric), max((x->>'price')::numeric),
         min(nullif(x->>'year', '')::int), max(nullif(x->>'year', '')::int),
         string_agg(x->>'name', ', ') filter (where rn <= 3)
    into lo, hi, y0, y1, names
    from (select x, row_number() over () rn from jsonb_array_elements(items) x) z;
  return trim(concat_ws(' ',
    'Browse ' || l.h1 || ' on ZaMarket.',
    'Right now ' || n || case when l.kind = 'cars' then case when n = 1 then ' car fits' else ' cars fit' end else case when n = 1 then ' item fits' else ' items fit' end end || ' this page'
      || case when y0 is not null and y1 is not null and y0 <> y1 then ', from ' || y0 || ' to ' || y1 when y0 is not null then ', from ' || y0 else '' end
      || case when lo is null then '' when lo = hi then ', priced at ' || k || to_char(round(lo), 'FM999,999,999') else ', priced from ' || k || to_char(round(lo), 'FM999,999,999') || ' to ' || k || to_char(round(hi), 'FM999,999,999') end || '.',
    case when names is not null then 'They include ' || names || '.' end,
    case when l.kind = 'cars'
      then 'Each listing shows the seller''s photos and the details they gave, such as the mileage and the transmission. Tap a car to see it and send an enquiry through ZaMarket.'
      else 'Each listing shows the seller''s photos and details. Tap one to see it and order through ZaMarket.' end,
    'A real person confirms everything with you before any money moves.'));
end $$;
revoke all on function public.landing_intro_draft(uuid) from public, anon;
grant execute on function public.landing_intro_draft(uuid) to authenticated;

commit;
