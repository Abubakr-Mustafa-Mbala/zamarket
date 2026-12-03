-- 61. Automatic first emails to offices. Apply after SQL 57–60.
-- The founder approves the wording once, in the profile, and switches it on.
-- From then on the server emails each researched office that has a public
-- email (Tier 1 and 2 by default): one first email, and one short follow-up
-- after the first follow-up delay if nobody has replied. Never more.
-- Weekdays 08:00–16:00 Lusaka time only, one email every few minutes, up to a
-- daily cap. Every email names who we are, why they are getting it, and has a
-- one-click unsubscribe; replying STOP works too (mark it in the app).
begin;

alter table public.abm_profiles
  add column if not exists auto_email boolean not null default false,
  add column if not exists email_subject text,
  add column if not exists email_body text,
  add column if not exists email_followup text,
  add column if not exists email_per_day int not null default 15,
  add column if not exists email_min_tier int not null default 2,
  add column if not exists email_on_by uuid,
  add column if not exists email_on_at timestamptz;
do $$ begin
  alter table public.abm_profiles add constraint abm_profiles_email_per_day check (email_per_day between 1 and 50);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.abm_profiles add constraint abm_profiles_email_min_tier check (email_min_tier between 1 and 3);
exception when duplicate_object then null; end $$;

alter table public.business_accounts add column if not exists stop_token uuid not null default gen_random_uuid();
create unique index if not exists business_accounts_stop_token on public.business_accounts (stop_token);
alter table public.email_outbox add column if not exists unsubscribe text;
alter table public.email_outbox add column if not exists account_id uuid;
create index if not exists email_outbox_outreach on public.email_outbox (created_at desc) where kind = 'abm_outreach';

-- The wording, ready to approve. {business} becomes the business's name.
update public.abm_profiles set
  email_subject = coalesce(email_subject, 'Fresh lunch for the {business} team'),
  email_body = coalesce(email_body, $body$Dear {business} Team,

I hope this email finds you well.

My name is Abubakr Mbala, and I'm reaching out from ZaMarket, a Lusaka-based online marketplace.

I'd like to introduce something that could make a meaningful difference to your team's working day.

Lunch breaks should be spent enjoying a meal, not searching for one. Yet finding lunch can mean leaving the office, waiting in queues, or settling for whatever is available nearby.

We've partnered with Rasma Cakery & Pastry to offer a simpler alternative: delicious, freshly prepared, home-style lunches delivered directly to your workplace.

Our meals are prepared by Halima, a trained and experienced cook with over five years of cooking experience, bringing her passion for good food and attention to quality into every meal.

Here's what your team stands to enjoy:

- More time to relax: Spend lunch breaks enjoying meals rather than searching for them.
- Fresh, home-style cooking: Enjoy satisfying meals prepared with care.
- Variety throughout the week: Different meal options to look forward to.
- Convenience at work: Have lunch delivered directly to the workplace.
- Less daily planning: Choose meals in advance and enjoy a more organized lunch routine.
- No financial commitment from your company: Employees can order individually or coordinate group orders.

We'd love for you to see what we've prepared. Explore our menu and discover how the service works:
https://zamarket.shop/go/office-lunch

Would you be open to sharing this lunch option with your team? I'd be delighted to answer any questions or connect with the person responsible for staff welfare.

Thank you for your time, and I wish you a pleasant day.

Kind regards,
Abubakr Mbala
ZaMarket | In partnership with Rasma Cakery & Pastry
096 189 0260
hello@zamarket.shop
https://zamarket.shop$body$)
where offer = 'lunch';

-- Switch automatic emails on or off and approve the wording (founder or operations only).
create or replace function public.set_abm_auto_email(p_id uuid, payload jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_on boolean := coalesce((payload->>'auto_email')::boolean, false);
begin
  if not can_approve() then raise exception 'Only the founder can switch on automatic emails'; end if;
  if v_on and (coalesce(trim(payload->>'email_subject'), '') = '' or length(trim(coalesce(payload->>'email_body', ''))) < 80) then
    raise exception 'Write the subject and the email first';
  end if;
  update abm_profiles set
    auto_email = v_on,
    email_subject = left(trim(coalesce(payload->>'email_subject', email_subject)), 150),
    email_body = left(coalesce(payload->>'email_body', email_body), 4000),
    email_followup = left(nullif(trim(coalesce(payload->>'email_followup', email_followup)), ''), 3000),
    email_per_day = least(greatest(coalesce((payload->>'email_per_day')::int, email_per_day), 1), 50),
    email_min_tier = least(greatest(coalesce((payload->>'email_min_tier')::int, email_min_tier), 1), 3),
    email_on_by = case when v_on then auth.uid() else email_on_by end,
    email_on_at = case when v_on and not auto_email then now() else email_on_at end,
    updated_at = now()
  where id = p_id;
  if not found then raise exception 'Profile not found'; end if;
end $$;
revoke all on function public.set_abm_auto_email(uuid, jsonb) from public, anon;
grant execute on function public.set_abm_auto_email(uuid, jsonb) to authenticated;

-- Run by the server every couple of minutes: at most ONE email per run.
create or replace function public.abm_auto_email() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t timestamp := now() at time zone 'Africa/Lusaka';
  p abm_profiles; a business_accounts; delays int[]; sent_today int; is_followup boolean;
  v_subject text; v_body text; stop text;
begin
  if extract(isodow from t) > 5 or extract(hour from t) < 8 or extract(hour from t) >= 16 then return jsonb_build_object('skipped', 'outside sending hours'); end if;
  select coalesce(abm_followups, '{3,7}') into delays from discovery_settings where id = 1;
  delays := coalesce(delays, '{3,7}');
  for p in select * from abm_profiles where auto_email and status = 'active' and email_body is not null order by created_at loop
    select count(*) into sent_today from account_activities x join business_accounts b on b.id = x.account_id
     where b.profile_id = p.id and x.kind = 'emailed' and x.detail like 'Automatic%' and x.created_at >= (date_trunc('day', t) at time zone 'Africa/Lusaka');
    continue when sent_today >= p.email_per_day;

    -- a follow-up that is due first, then a new office, best score first
    select b.* into a from business_accounts b
     where b.profile_id = p.id and not b.opted_out and b.email is not null and b.stage = 'sent' and coalesce(b.follow_ups, 0) = 0
       and b.follow_up_on is not null and b.follow_up_on <= lusaka_date(now()) and p.email_followup is not null
       and exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed' and x.detail like 'Automatic first%')
       and not exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed' and x.created_at > now() - interval '2 days')
     order by b.follow_up_on, b.score desc limit 1 for update skip locked;
    is_followup := found;
    if not is_followup then
      select b.* into a from business_accounts b
       where b.profile_id = p.id and not b.opted_out and b.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
         and b.stage in ('researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved')
         and b.tier <= p.email_min_tier
         and not exists (select 1 from account_activities x where x.account_id = b.id and x.kind = 'emailed')
         and not exists (select 1 from business_accounts o where o.id <> b.id and lower(o.email) = lower(b.email)
                          and (o.opted_out or exists (select 1 from account_activities y where y.account_id = o.id and y.kind = 'emailed')))
       order by b.score desc, b.created_at limit 1 for update skip locked;
      continue when not found;
    end if;

    v_subject := replace(case when is_followup then 'Re: ' || p.email_subject else p.email_subject end, '{business}', a.name);
    v_body := replace(case when is_followup then p.email_followup else p.email_body end, '{business}', a.name);
    stop := 'https://zamarket.shop/api/abm-stop?t=' || a.stop_token;
    insert into email_outbox (to_email, kind, subject, body, link, unsubscribe, account_id)
    values (lower(trim(a.email)), 'abm_outreach', left(v_subject, 200), v_body, '/go/office-lunch', stop, a.id);
    insert into account_activities (account_id, kind, detail)
    values (a.id, 'emailed', case when is_followup then 'Automatic follow-up to ' else 'Automatic first email to ' end || a.email);
    if is_followup then
      update business_accounts set stage = 'follow_up', follow_ups = 1,
        follow_up_on = case when coalesce(array_length(delays, 1), 2) > 1 then lusaka_date(now()) + delays[2] else null end, updated_at = now()
      where id = a.id;
    else
      update business_accounts set stage = 'sent', sent_at = coalesce(sent_at, now()), follow_ups = 0,
        follow_up_on = lusaka_date(now()) + delays[1], updated_at = now()
      where id = a.id;
    end if;
    return jsonb_build_object('emailed', a.name, 'followup', is_followup);
  end loop;
  return jsonb_build_object('emailed', null);
end $$;
revoke all on function public.abm_auto_email() from public, anon, authenticated;
grant execute on function public.abm_auto_email() to service_role;

-- Every email sent to an office: to whom, when, whether it went, and what happened next.
create or replace function public.mk_outreach_emails(p_days int default 60) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform discovery_staff();
  return (select coalesce(jsonb_agg(r order by r.at desc), '[]') from (
    select o.id, o.created_at as at, o.sent_at, o.error, o.attempts, o.to_email as email, o.subject,
           b.id as account_id, coalesce(b.name, o.to_email) as business, b.stage, b.opted_out, b.follow_up_on, b.tier, b.score
      from email_outbox o
      left join lateral (select * from business_accounts x where x.id = o.account_id or (o.account_id is null and lower(x.email) = o.to_email) order by (x.id = o.account_id) desc nulls last limit 1) b on true
     where o.kind = 'abm_outreach' and o.created_at > now() - make_interval(days => greatest(coalesce(p_days, 60), 1))
     limit 1000) r);
end $$;
revoke all on function public.mk_outreach_emails(int) from public, anon;
grant execute on function public.mk_outreach_emails(int) to authenticated;

-- The unsubscribe link: they are never emailed again.
create or replace function public.abm_stop(p_token uuid) returns text
language plpgsql security definer set search_path = public as $$
declare a business_accounts;
begin
  select * into a from business_accounts where stop_token = p_token;
  if not found then return null; end if;
  if not a.opted_out then
    update business_accounts set opted_out = true, stage = case when stage in ('won') then stage else 'lost' end, follow_up_on = null, updated_at = now() where id = a.id;
    insert into account_activities (account_id, kind, detail) values (a.id, 'opted_out', 'Unsubscribed with the link in our email');
  end if;
  return a.name;
end $$;
revoke all on function public.abm_stop(uuid) from public, anon, authenticated;
grant execute on function public.abm_stop(uuid) to service_role;

commit;

select name as profile, auto_email as switched_on, email_per_day as per_day, email_subject as subject from abm_profiles order by created_at;
