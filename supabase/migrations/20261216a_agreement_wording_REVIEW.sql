-- SQL 81. Agreement wording tidy-up: no stray space before a comma when a
-- product name was saved with spaces at the end, and no double full stop when
-- an Order ahead description already ends with one. Also trims the names and
-- descriptions already saved, so receipts, emails and videos read cleanly.
-- Needs SQL 80.

do $$
declare
  d text := pg_get_functiondef('public.agreement_terms(sale_agreements)'::regprocedure);
  a1 text := $q$' × ' || a.item_name || ', matching exactly this description: ' || coalesce(a.item_spec, '') || '. The seller owes$q$;
  b1 text := $q$' × ' || trim(a.item_name) || ', matching exactly this description: ' || regexp_replace(trim(coalesce(a.item_spec, '')), '[.\s]+$', '') || '. The seller owes$q$;
  a2 text := $q$' as their agent to buy ' || a.quantity || ' × ' || a.item_name || ' for them.'$q$;
  b2 text := $q$' as their agent to buy ' || a.quantity || ' × ' || trim(a.item_name) || ' for them.'$q$;
begin
  if strpos(d, b1) > 0 then return; end if;
  if strpos(d, a1) = 0 or strpos(d, a2) = 0 then raise exception 'agreement_terms anchor not found'; end if;
  execute replace(replace(d, a1, b1), a2, b2);
end $$;

update public.products set name = trim(name) where name <> trim(name);
update public.products set salam_spec = trim(salam_spec) where salam_spec <> trim(salam_spec);

select to_jsonb(agreement_terms(jsonb_populate_record(null::sale_agreements, jsonb_build_object(
  'kind', 'salam', 'quantity', 1, 'item_name', 'Test item  ', 'item_spec', 'Grey, size L.', 'price', 100,
  'seller_name', 'Shop', 'paid_at', now(), 'deliver_by', current_date + 15, 'deliver_to', 'Lusaka'))))->>0 as first_term;
