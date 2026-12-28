-- The home dashboard's "To pay now" and "Affiliate payouts" now count bonuses,
-- and commissions whose waiting time is over. The owner's test account is left out.
do $$ declare d text; n text; begin
  select pg_get_functiondef(oid) into d from pg_proc where proname = 'office_today' and pronamespace = 'public'::regnamespace;
  if d like '%bonus_credits%' then return; end if;
  n := replace(d, '(select coalesce(sum(amount), 0) from commissions where status::text in (''verified'', ''approved''))',
    '(select coalesce(sum(c.amount), 0) from commissions c left join orders co on co.id = c.order_id where c.status::text in (''verified'', ''approved'') or (c.status::text = ''pending'' and c.eligible_at <= now() and (co.id is null or co.status::text = ''completed''))) + (select coalesce(sum(b.amount), 0) from bonus_credits b join resellers br on br.id = b.reseller_id where b.status = ''eligible'' and b.payee_type = ''reseller'' and not br.is_test)');
  n := replace(n, '(select coalesce(sum(amount), 0) from commissions where status::text = ''pending'')',
    '(select coalesce(sum(c.amount), 0) from commissions c left join orders co on co.id = c.order_id where c.status::text = ''pending'' and not coalesce(c.eligible_at <= now() and (co.id is null or co.status::text = ''completed''), false))');
  n := replace(n, '(select coalesce(sum(net_payable), 0) from settlements where status::text in (''pending'', ''eligible'', ''approved''))',
    '(select coalesce(sum(net_payable), 0) from settlements where status::text in (''pending'', ''eligible'', ''approved'')) + (select coalesce(sum(b.amount), 0) from bonus_credits b where b.status = ''eligible'' and b.payee_type = ''vendor'')');
  if (length(n) - length(replace(n, 'bonus_credits', ''))) / 13 <> 2 or n not like '%not coalesce(c.eligible_at%' then raise exception 'office_today was not updated'; end if;
  execute n;
end $$;
