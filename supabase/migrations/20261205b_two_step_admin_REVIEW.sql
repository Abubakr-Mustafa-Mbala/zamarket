-- Two-step sign-in for the admin side.
--
-- Once someone has an authenticator app set up (a verified TOTP factor), every
-- staff check below also needs this session to have entered a code (aal2).
-- Without a code, the account works like a customer account: no orders, no
-- customer details, no money. Accounts without two-step sign-in are unchanged.

create or replace function public.mfa_ok() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified');
$$;
revoke all on function public.mfa_ok() from public, anon;
grant execute on function public.mfa_ok() to authenticated;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder','ops','finance','delivery') from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;

create or replace function public.can_market() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder','ops','marketing') from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;

create or replace function public.sees_all_leads() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder','ops') from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;

create or replace function public.is_founder() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'founder' from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;

create or replace function public.can_approve() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'ops') from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;

create or replace function public.can_see_budget() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'ops', 'finance') from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;

create or replace function public.can_see_earnings() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text in ('founder', 'finance') from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;

create or replace function public.is_marketer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role::text = 'marketing' from profiles where id = auth.uid()), false) and public.mfa_ok();
$$;
