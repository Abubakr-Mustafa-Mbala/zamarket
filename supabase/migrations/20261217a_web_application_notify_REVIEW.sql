-- SQL 82: an application sent on the website without an account (saved as a
-- lead) now also rings the bell, like an application made with an account.
-- The notification opens Marketing > Partners on that application.
-- Safe to run more than once.
do $$
declare
  d text := replace(pg_get_functiondef('public.apply_without_account(text,text,text,text,text,text,text)'::regprocedure), E'\r', '');
  anchor text := '  select nullif(trim(both ';
  add text := $a$  -- And in the app, at once: the bell, linked to this application.
  begin
    perform notify(case when p_kind = 'vendor' then 'vendor_applied' else 'affiliate_applied' end,
      'New ' || who || ' application: ' || left(trim(p_name), 60),
      concat_ws(' · ', nullif(trim(p_area), ''), 'applied on the website, no account yet: call or WhatsApp them'),
      '/admin/marketing/partners?tab=' || case when p_kind = 'vendor' then 'sellers' else 'affiliates' end || '&open=' || v,
      'web-application:' || v);
  exception when others then null;
  end;
$a$;
begin
  if strpos(d, 'web-application:') > 0 then return; end if;
  if strpos(d, anchor) = 0 then raise exception 'apply_without_account: anchor not found'; end if;
  d := replace(d, anchor, add || anchor);
  d := replace(d, 'Call or WhatsApp them today. They are in Leads.', 'Call or WhatsApp them today. They are in Marketing > Partners, and in Leads.');
  execute d;
end $$;

-- Today's application (applied before this fix) gets its notification now.
select notify('affiliate_applied', 'New affiliate application: ' || left(name, 60),
  concat_ws(' · ', nullif(area, ''), 'applied on the website, no account yet: call or WhatsApp them'),
  '/admin/marketing/partners?tab=affiliates&open=' || id, 'web-application:' || id)
from leads where source = 'affiliate_application' and stage = 'new' and created_at > now() - interval '2 days';
