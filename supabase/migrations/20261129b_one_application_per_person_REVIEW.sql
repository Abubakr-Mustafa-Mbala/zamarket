-- ============================================================
-- 40. One application per person.
-- After signing in with Google, the application page could send the same
-- application twice, so one person showed up as two affiliates (two alerts,
-- two rows). With two rows the dashboard could not tell which one was theirs,
-- and suspending one could lock them out.
-- This keeps one row per person (the approved one, or the one people have
-- already used: link visits, orders, coupons; otherwise the oldest), removes
-- untouched extra copies, and detaches any used copy from the account
-- (marked terminated, its history kept). Then the database refuses a second
-- application from the same account.
-- Safe to re-run.
-- ============================================================

do $$
declare r record;
begin
  for r in
    select id, used from (
      select x.id,
        (exists (select 1 from link_hits h where h.reseller_id = x.id) or exists (select 1 from orders o where o.reseller_id = x.id)) as used,
        row_number() over (partition by x.user_id order by (x.status = 'approved') desc,
          (exists (select 1 from link_hits h where h.reseller_id = x.id) or exists (select 1 from orders o where o.reseller_id = x.id)) desc,
          (x.code is not null) desc, x.created_at) as n
      from resellers x where x.user_id is not null
    ) d where n > 1
  loop
    begin
      if r.used then raise sqlstate '23503'; end if;
      delete from resellers where id = r.id;
    exception when foreign_key_violation then
      update resellers set user_id = null, status = 'terminated' where id = r.id;
    end;
  end loop;

  for r in
    select id from (
      select x.id, row_number() over (partition by x.user_id order by (x.status = 'approved') desc,
          (exists (select 1 from products p where p.vendor_id = x.id)) desc, x.created_at) as n
      from vendors x where x.user_id is not null
    ) d where n > 1
  loop
    begin
      delete from vendors where id = r.id;
    exception when foreign_key_violation then
      update vendors set user_id = null, status = 'terminated' where id = r.id;
    end;
  end loop;
end $$;

create unique index if not exists resellers_one_per_user on resellers (user_id) where user_id is not null;
create unique index if not exists vendors_one_per_user on vendors (user_id) where user_id is not null;

-- Whoever is signed in always gets their approved row first.
create or replace function my_reseller_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from resellers where user_id = auth.uid() order by (status = 'approved') desc, created_at limit 1;
$$;
create or replace function my_vendor_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from vendors where user_id = auth.uid() order by (status = 'approved') desc, created_at limit 1;
$$;
