-- 39. Apply without signing in first.
--
-- Affiliate and seller applications used to need a Google sign-in before
-- anything was saved. Facebook and Instagram open links in their own
-- browser, where Google refuses to sign anyone in, so people who came from an
-- advert filled in the form and then hit a wall. Now the application is saved
-- at once as a lead (name, phone, area, what they want), it shows in Leads
-- and Today's tasks to call back today, and you get an email. The Google
-- login is made later, after approval, in a normal browser.
create or replace function public.apply_without_account(p_kind text, p_name text, p_phone text, p_area text,
  p_details text default null, p_source text default null, p_campaign text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v uuid; who text; tell text;
begin
  if p_kind not in ('reseller', 'vendor') then return false; end if;
  if length(norm_phone(p_phone)) < 10 or length(trim(coalesce(p_name, ''))) < 2 then return false; end if;
  who := case when p_kind = 'vendor' then 'seller' else 'affiliate' end;
  -- One application per phone every 10 minutes is plenty.
  if exists (select 1 from leads where phone = norm_phone(p_phone) and source = who || '_application' and created_at > now() - interval '10 minutes') then return true; end if;
  v := upsert_lead(left(trim(p_name), 80), p_phone,
    case when lower(coalesce(p_source, '')) ~ '(facebook|instagram|meta|fb|ig|ad)' then 'paid' else 'organic' end,
    left('Wants to become a ZaMarket ' || who || coalesce(' · ' || nullif(trim(p_area), ''), '') || coalesce(' · ' || nullif(trim(p_details), ''), '')
      || coalesce(' · from ' || nullif(trim(p_source), ''), '') || coalesce(' / ' || nullif(trim(p_campaign), ''), ''), 300),
    null, null, null, null, null, who || '_application');
  if v is null then return false; end if;
  update leads set area = coalesce(nullif(left(trim(p_area), 80), ''), area), next_follow_up = current_date, updated_at = now() where id = v;
  -- Tell the team at once, by email, if an alert address is set.
  select nullif(trim(both '"' from value::text), '') into tell from settings where key = 'alert_email';
  if tell is not null then
    perform queue_email(tell, 'application',
      'New ' || who || ' application: ' || left(trim(p_name), 60),
      E'Name: ' || left(trim(p_name), 80) || E'\nPhone: ' || norm_phone(p_phone) || E'\nArea: ' || coalesce(nullif(trim(p_area), ''), '-')
        || coalesce(E'\nAbout: ' || nullif(left(trim(p_details), 200), ''), '') || coalesce(E'\nCame from: ' || nullif(trim(p_source), ''), '')
        || E'\n\nCall or WhatsApp them today. They are in Leads.',
      '/admin/leads');
  end if;
  return true;
end $$;
revoke all on function public.apply_without_account(text, text, text, text, text, text, text) from public;
grant execute on function public.apply_without_account(text, text, text, text, text, text, text) to anon, authenticated;
