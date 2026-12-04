-- 63. AI fixes for the page check, approved by you.
-- Every day, for each open problem the AI can fix with words (a missing, short
-- or long title or description, a page with too few words, a landing page
-- waiting for its introduction), the server gathers the facts we already hold
-- (the listing, the seller, the price, the vehicle details, the article, the
-- live listings on a landing page) and asks the AI to rewrite ONLY from those
-- facts. The answer is checked: any number, phone, address or promise not in
-- the facts and it is thrown away. What survives waits here as Before / After.
-- Nothing changes on the site until the founder (or operations) approves it.
-- Problems that need a code change are listed as such, for the developer.
begin;

create table if not exists public.seo_fixes (
  id bigserial primary key,
  url text not null,
  target_type text not null check (target_type in ('product', 'post', 'landing')),
  target_id uuid not null,
  issue_kinds text[] not null default '{}',
  changes jsonb not null,          -- { field: { label, before, after } }
  why text,
  status text not null default 'pending' check (status in ('pending', 'applied', 'rejected', 'stale')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);
create unique index if not exists seo_fixes_one_pending on public.seo_fixes (url) where status = 'pending';
alter table public.seo_fixes enable row level security;
drop policy if exists seo_fixes_read on public.seo_fixes;
create policy seo_fixes_read on public.seo_fixes for select using (is_staff() or can_market());

insert into public.automation_jobs (key, name, every_minutes) values ('seo_fix', 'Write fixes for page problems (you approve)', 1440)
on conflict (key) do update set name = excluded.name;

-- Server: the problems the AI may fix, each with the facts it may use (and nothing else).
create or replace function public.seo_fix_targets(p_limit int default 8) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare out jsonb := '[]'; r record; v_slug text; parts text[]; p products; po posts; l seo_landing_pages; vname text;
begin
  for r in
    select i.url, array_agg(distinct i.kind) kinds
      from seo_issues i
     where i.status = 'open' and i.kind in ('no_title', 'short_title', 'long_title', 'no_description', 'short_description', 'thin')
       and not exists (select 1 from seo_fixes f where f.url = i.url and (f.status = 'pending' or (f.status = 'rejected' and f.decided_at > now() - interval '30 days') or (f.status = 'applied' and f.decided_at > now() - interval '3 days')))
     group by i.url order by max(case i.severity when 'high' then 3 when 'medium' then 2 else 1 end) desc, min(i.first_seen)
     limit 40
  loop
    exit when jsonb_array_length(out) >= p_limit;
    parts := array_remove(string_to_array(regexp_replace(r.url, '^https?://[^/]+/?', ''), '/'), '');
    v_slug := parts[array_length(parts, 1)];
    if parts[1] = 'blog' and array_length(parts, 1) = 2 then
      select * into po from posts where posts.slug = parts[2] and status = 'published';
      continue when not found;
      continue when r.kinds <@ array['thin'];   -- the AI does not write article bodies
      out := out || jsonb_build_object('url', r.url, 'type', 'post', 'id', po.id, 'kinds', to_jsonb(r.kinds),
        'current', jsonb_build_object('seo_title', po.meta_title, 'seo_description', po.meta_description),
        'facts', jsonb_build_object('article_title', po.title, 'excerpt', po.excerpt, 'article_start', left(regexp_replace(po.body, '<[^>]+>|[#*_>`]', ' ', 'g'), 1500)));
    elsif parts[1] in ('cars', 'buy') and array_length(parts, 1) = 2 then
      select * into l from seo_landing_pages where seo_landing_pages.slug = parts[2];
      continue when not found;
      out := out || jsonb_build_object('url', r.url, 'type', 'landing', 'id', l.id, 'kinds', to_jsonb(r.kinds),
        'current', jsonb_build_object('seo_title', l.title, 'seo_description', l.description, 'intro', l.intro),
        'facts', jsonb_build_object('page_heading', l.h1, 'kind', l.kind, 'filter', l.filter, 'listings', (select coalesce(jsonb_agg(x - 'slug' - 'image'), '[]') from jsonb_array_elements(seo_items(l.filter, l.kind, 12)) x)));
    else
      select * into p from products where products.slug = v_slug and status in ('published', 'out_of_stock');
      continue when not found;
      select coalesce(v.business_name, null) into vname from vendors v where v.id = p.vendor_id;
      out := out || jsonb_build_object('url', r.url, 'type', 'product', 'id', p.id, 'kinds', to_jsonb(r.kinds),
        'current', jsonb_build_object('seo_title', p.page->'seo'->>'title', 'seo_description', p.page->'seo'->>'description', 'description', p.description),
        'facts', jsonb_strip_nulls(jsonb_build_object('name', p.name, 'description', p.description, 'price_zmw', p.price, 'category', p.category,
          'kind', p.offering_type, 'seller', coalesce(vname, 'ZaMarket'), 'city', 'Lusaka', 'vehicle', p.page->'vehicle', 'highlights', p.page->'highlights')));
    end if;
  end loop;

  -- landing pages waiting for an introduction (publishing needs one): drafted too
  for l in select * from seo_landing_pages s where s.status = 'suggested' and length(coalesce(s.intro, '')) < 120
             and jsonb_array_length(seo_items(s.filter, s.kind, 2)) >= 1
             and not exists (select 1 from seo_fixes f where f.target_id = s.id and (f.status = 'pending' or (f.status = 'rejected' and f.decided_at > now() - interval '30 days')))
           order by s.demand desc, s.created_at limit 10 loop
    exit when jsonb_array_length(out) >= p_limit;
    out := out || jsonb_build_object('url', 'https://zamarket.shop/' || case when l.kind = 'cars' then 'cars' else 'buy' end || '/' || l.slug, 'type', 'landing', 'id', l.id, 'kinds', '["needs_intro"]'::jsonb,
      'current', jsonb_build_object('seo_title', l.title, 'seo_description', l.description, 'intro', l.intro),
      'facts', jsonb_build_object('page_heading', l.h1, 'kind', l.kind, 'filter', l.filter, 'listings', (select coalesce(jsonb_agg(x - 'slug' - 'image'), '[]') from jsonb_array_elements(seo_items(l.filter, l.kind, 12)) x)));
  end loop;
  return out;
end $$;
revoke all on function public.seo_fix_targets(int) from public, anon, authenticated;
grant execute on function public.seo_fix_targets(int) to service_role;

-- Server: keep the checked suggestions.
create or replace function public.seo_fix_save(p_fixes jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f jsonb; n int := 0;
begin
  for f in select * from jsonb_array_elements(coalesce(p_fixes, '[]')) loop
    insert into seo_fixes (url, target_type, target_id, issue_kinds, changes, why)
    values (f->>'url', f->>'type', (f->>'id')::uuid, array(select jsonb_array_elements_text(coalesce(f->'kinds', '[]'))), f->'changes', left(f->>'why', 400))
    on conflict do nothing;
    if found then n := n + 1; end if;
  end loop;
  return jsonb_build_object('saved', n);
end $$;
revoke all on function public.seo_fix_save(jsonb) from public, anon, authenticated;
grant execute on function public.seo_fix_save(jsonb) to service_role;

-- You approve (optionally after editing the words) or reject a suggestion.
create or replace function public.decide_seo_fix(p_id bigint, p_approve boolean, p_changes jsonb default null, p_publish boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f seo_fixes; c jsonb; v text; k text;
begin
  if not can_approve() then raise exception 'Only the founder or operations can approve page changes'; end if;
  select * into f from seo_fixes where id = p_id for update;
  if not found or f.status <> 'pending' then raise exception 'This suggestion was already decided'; end if;
  if not p_approve then
    update seo_fixes set status = 'rejected', decided_at = now(), decided_by = auth.uid() where id = p_id;
    return jsonb_build_object('rejected', true);
  end if;
  c := f.changes;
  -- your edits replace the AI's words, field by field
  if p_changes is not null then
    for k in select jsonb_object_keys(p_changes) loop
      if c ? k then c := jsonb_set(c, array[k, 'after'], to_jsonb(left(trim(p_changes->>k), 3000))); end if;
    end loop;
  end if;
  for k in select jsonb_object_keys(c) loop
    v := nullif(trim(c->k->>'after'), '');
    continue when v is null;
    if f.target_type = 'product' then
      if k = 'seo_title' then update products set page = jsonb_set(coalesce(page, '{}'), '{seo}', coalesce(page->'seo', '{}') || jsonb_build_object('title', left(v, 70))), updated_at = now() where id = f.target_id;
      elsif k = 'seo_description' then update products set page = jsonb_set(coalesce(page, '{}'), '{seo}', coalesce(page->'seo', '{}') || jsonb_build_object('description', left(v, 170))), updated_at = now() where id = f.target_id;
      elsif k = 'description' then update products set description = left(v, 3000), updated_at = now() where id = f.target_id;
      end if;
    elsif f.target_type = 'post' then
      if k = 'seo_title' then update posts set meta_title = left(v, 70) where id = f.target_id;
      elsif k = 'seo_description' then update posts set meta_description = left(v, 170) where id = f.target_id;
      end if;
    elsif f.target_type = 'landing' then
      if k = 'seo_title' then update seo_landing_pages set title = left(v, 70), updated_at = now() where id = f.target_id;
      elsif k = 'seo_description' then update seo_landing_pages set description = left(v, 170), updated_at = now() where id = f.target_id;
      elsif k = 'intro' then update seo_landing_pages set intro = left(v, 1500), updated_at = now() where id = f.target_id;
      elsif k = 'faq' and jsonb_typeof(c->k->'after_list') = 'array' then update seo_landing_pages set faq = c->k->'after_list', updated_at = now() where id = f.target_id;
      end if;
    end if;
  end loop;
  if f.target_type = 'landing' and p_publish then
    perform save_landing_page(jsonb_build_object('id', f.target_id, 'status', 'published'));
  end if;
  update seo_fixes set status = 'applied', changes = c, decided_at = now(), decided_by = auth.uid() where id = p_id;
  -- check the page again within the hour, the way Google sees it
  insert into seo_check_queue (url, product_id) values (f.url, case when f.target_type = 'product' then f.target_id end)
  on conflict (url) do update set queued_at = now(), checked_at = null;
  return jsonb_build_object('applied', true);
end $$;
revoke all on function public.decide_seo_fix(bigint, boolean, jsonb, boolean) from public, anon;
grant execute on function public.decide_seo_fix(bigint, boolean, jsonb, boolean) to authenticated;

commit;

select (select count(*) from seo_issues where status = 'open') as open_problems,
       (select count(*) from seo_issues where status = 'open' and kind in ('no_title', 'short_title', 'long_title', 'no_description', 'short_description', 'thin')) as ai_can_fix,
       (select count(*) from seo_landing_pages where status = 'suggested') as landing_pages_waiting;
