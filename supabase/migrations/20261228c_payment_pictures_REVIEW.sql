-- 1. The email that goes with a payment says what each bonus is for.
do $$ declare d text := pg_get_functiondef('public.pay_out(text,uuid[],text,text,uuid[])'::regprocedure); n text; begin
  if d like '%This includes%' then return; end if;
  n := replace(d, '''. Your payout statement is attached as a PDF.',
    '''.'' || coalesce((select E''\n\nThis includes:'' || string_agg(E''\nK'' || to_char((l->>''amount'')::numeric, ''FM999,999,990.00'') || '' '' || lower(left(l->>''label'', 1)) || trim(substr(l->>''label'', 2)), '''') || E''\n\n'' from jsonb_array_elements(st.lines) l where l->>''label'' like ''Bonus: %''), '' '') || E''Your payout statement is attached as a PDF.');
  if n = d then raise exception 'pay_out was not updated'; end if;
  execute n;
end $$;

-- 2. Payments we made, to post as proof. No name, phone, order number or
-- transaction reference ever leaves the database, and what a seller was paid
-- never comes with the product. Payments to the owner himself are left out:
-- they prove nothing. The Marketing Manager can read this and nothing else
-- about payments.
create or replace function public.payment_proofs(p_id uuid default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when not (can_market() or is_staff()) then null else coalesce(jsonb_agg(x order by x->>'paid_at' desc), '[]'::jsonb) end from (
    select jsonb_build_object('id', s.id, 'number', s.number, 'payee_type', s.payee_type, 'total', s.total, 'method', s.method, 'paid_at', s.paid_at,
      'lines', (select coalesce(jsonb_agg(case when s.payee_type = 'reseller' then jsonb_build_object('label', l->>'label', 'amount', l->'amount') else jsonb_build_object('n', 1) end), '[]'::jsonb) from jsonb_array_elements(s.lines) l)) as x
    from payout_statements s left join resellers r on r.id = s.reseller_id left join vendors v on v.id = s.vendor_id
    where (p_id is null or s.id = p_id)
      and not exists (select 1 from profiles f where f.role::text = 'founder' and (f.id in (r.user_id, v.user_id) or lower(f.email) = lower(coalesce(r.email, v.email))))
    order by s.paid_at desc limit 100) z
$$;
revoke all on function public.payment_proofs(uuid) from public, anon;
grant execute on function public.payment_proofs(uuid) to authenticated;
notify pgrst, 'reload schema';
