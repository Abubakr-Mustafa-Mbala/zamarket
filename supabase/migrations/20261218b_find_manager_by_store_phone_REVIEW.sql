-- SQL 85 (run live): find the person to make Marketing Manager by the phone on
-- their store or affiliate record too, matching the last 9 digits typed anywhere in the saved number (stores with two numbers too).
create or replace function public.find_manager_candidate(p_q text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare q text := trim(coalesce(p_q, '')); d text := right(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), 9);
begin
  if not is_founder() then raise exception 'Only Abubakr can do this'; end if;
  if length(q) < 3 then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(x) from (
    select p.id, p.full_name, p.email, coalesce(nullif(p.phone, ''), v.phone, r.phone) as phone, p.role::text as role, v.business_name as store
      from profiles p
      left join lateral (select business_name, phone from vendors where user_id = p.id order by created_at limit 1) v on true
      left join lateral (select phone from resellers where user_id = p.id order by created_at limit 1) r on true
     where p.role::text not in ('founder', 'ops', 'finance', 'delivery')
       and (p.email ilike '%' || q || '%' or p.full_name ilike '%' || q || '%' or v.business_name ilike '%' || q || '%'
            or (length(d) >= 6 and (right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '%' || d || '%'
                                 or exists (select 1 from vendors vv where vv.user_id = p.id and regexp_replace(coalesce(vv.phone, ''), '\D', '', 'g') like '%' || d || '%')
                                 or exists (select 1 from resellers rr where rr.user_id = p.id and regexp_replace(coalesce(rr.phone, ''), '\D', '', 'g') like '%' || d || '%'))))
     limit 8) x), '[]'::jsonb);
end $$;
