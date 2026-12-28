-- "Are we making money?" for any dates, for the founder only. What customers
-- paid, who it went to, what ZaMarket kept, what it cost to run, and what is
-- left. Sales come from sale_money, so this page and the order always agree.
do $$ declare d text := pg_get_functiondef('public.sale_money(uuid,int)'::regprocedure); n text; begin
  if d like '%app.money_synced%' then return; end if;
  n := replace(d, 'for g in select user_id from managers where status in (''active'', ''ended'') loop perform manager_sync(g.user_id); end loop;',
    'if coalesce(current_setting(''app.money_synced'', true), '''') <> ''yes'' then for g in select user_id from managers where status in (''active'', ''ended'') loop perform manager_sync(g.user_id); end loop; end if;');
  n := replace(n, 'left_over := left_over - bonus_sum;', 'for g in select referrer_name as name, referrer_phone as phone, reward, status::text as st from referrals where order_id = o.id and status::text in (''eligible'', ''paid'') and coalesce(reward, 0) > 0 loop
      bonus_sum := bonus_sum + g.reward;
      parts := parts || jsonb_build_array(jsonb_build_object(''who'', ''friend'', ''name'', coalesce(g.name, ''Customer''), ''phone'', g.phone, ''amount'', g.reward, ''state'', case when g.st = ''paid'' then ''paid'' else ''ready'' end));
    end loop;
    left_over := left_over - bonus_sum;');
  if n not like '%app.money_synced%' or n not like '%''friend''%' then raise exception 'sale_money was not updated'; end if;
  execute n;
end $$;

create or replace function public.money_result(p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o record; m managers; s jsonb; sales jsonb := '[]'::jsonb; tot jsonb; cars numeric; costs jsonb := '[]'::jsonb; x record; mon date; amt numeric; part_amt numeric; n_paid int; n_due int;
  today date := lusaka_date(now()); kept numeric := 0; spent numeric := 0; fund jsonb;
begin
  if not is_founder() then raise exception 'Only Abubakr can see this'; end if;
  for x in select user_id from managers where status in ('active', 'ended') loop perform manager_sync(x.user_id); end loop;
  perform set_config('app.money_synced', 'yes', true);
  for o in select id from orders where status::text = 'completed' and lusaka_date(coalesce(completed_at, created_at)) between p_from and p_to order by coalesce(completed_at, created_at) desc loop
    s := sale_money(o.id)->'sales'->0; sales := sales || jsonb_build_array(s);
  end loop;
  select jsonb_build_object('orders', jsonb_array_length(sales), 'paid', coalesce((select sum((e->>'total')::numeric) from jsonb_array_elements(sales) e), 0))
    || coalesce((select jsonb_object_agg(w, a) from (select case when p ? 'bonus' then 'bonus' else p->>'who' end as w, sum((p->>'amount')::numeric) as a from jsonb_array_elements(sales) e, jsonb_array_elements(e->'parts') p group by 1) z), '{}'::jsonb) into tot;
  kept := coalesce((tot->>'zamarket')::numeric, 0);

  select coalesce(sum(coalesce(dl.marketplace_amount, 0) - coalesce((select sum(ms.amount + coalesce(ms.fund_amount, 0)) from manager_shares ms where ms.deal_id = dl.id and ms.status <> 'cancelled' and ms.via <> 'refund'), 0)), 0) into cars
    from deals dl where dl.status = 'closed' and dl.fee_status = 'received' and lusaka_date(coalesce(dl.closed_at, dl.updated_at)) between p_from and p_to;
  kept := kept + cars;

  -- the manager: data and salary belong to the month they are for
  for m in select * from managers where status in ('active', 'ended') loop
    mon := greatest(date_trunc('month', p_from), date_trunc('month', m.start_date))::date;
    while mon <= least(p_to, today) loop
      part_amt := case when m.allowance_weekly then round(coalesce(m.data_allowance, 0) / 4, 2) else coalesce(m.data_allowance, 0) end;
      select count(*) into n_paid from manager_payments where user_id = m.user_id and allowance_month = mon;
      select count(*) into n_due from jsonb_array_elements(manager_allowance_state(m)->'due') q where (q->>'month')::date = mon;
      if (n_paid + n_due) * part_amt > 0 then
        costs := costs || jsonb_build_array(jsonb_build_object('kind', 'data', 'name', 'Data for ' || split_part(coalesce(m.typed_name, 'the manager'), ' ', 1), 'note', case when m.allowance_weekly then (n_paid + n_due) || ' of 4 weeks' else 'The month' end, 'month', mon, 'amount', (n_paid + n_due) * part_amt, 'paid', n_due = 0));
        spent := spent + (n_paid + n_due) * part_amt;
      end if;
      amt := coalesce(manager_salary_for(m, mon), 0);
      if amt > 0 then
        costs := costs || jsonb_build_array(jsonb_build_object('kind', 'salary', 'name', 'Salary for ' || split_part(coalesce(m.typed_name, 'the manager'), ' ', 1), 'note', case when amt < m.salary then 'For the days worked' else 'The month' end, 'month', mon, 'amount', amt,
          'paid', exists (select 1 from manager_payments where user_id = m.user_id and salary_month = mon), 'due', (mon + interval '1 month' + interval '4 days')::date));
        spent := spent + amt;
      end if;
      mon := (mon + interval '1 month')::date;
    end loop;
  end loop;
  for x in select id, source, spent_on, amount, notes, auto_key from marketing_spend where spent_on between p_from and p_to order by spent_on desc loop
    costs := costs || jsonb_build_array(jsonb_build_object('kind', 'ads', 'id', x.id, 'name', 'Adverts', 'note', coalesce(nullif(x.notes, ''), replace(x.source, '_', ' ')), 'at', x.spent_on, 'amount', x.amount, 'paid', true, 'auto', x.auto_key is not null)); spent := spent + x.amount;
  end loop;
  for x in select id, category, description, spent_on, amount from expenses where spent_on between p_from and p_to order by spent_on desc loop
    costs := costs || jsonb_build_array(jsonb_build_object('kind', 'cost', 'id', x.id, 'name', initcap(x.category), 'note', x.description, 'at', x.spent_on, 'amount', x.amount, 'paid', true)); spent := spent + x.amount;
  end loop;

  fund := delivery_fund_summary(p_from, p_to);
  return jsonb_build_object('from', p_from, 'to', p_to, 'totals', tot, 'cars', cars, 'kept', round(kept, 2), 'costs', costs, 'spent', round(spent, 2), 'result', round(kept - spent, 2), 'sales', sales,
    'fund', jsonb_build_object('balance', fund->'all_time'->'balance', 'assumed', fund->'settings'->'assumed_cost',
      'open_trips', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'number', r.order_number) order by r.order_number desc), '[]'::jsonb) from orders r where r.status::text = 'completed' and not r.collection
        and not exists (select 1 from deliveries d where d.order_id = r.id and d.delivery_cost + d.fuel_cost > 0))));
end $$;
revoke all on function public.money_result(date, date) from public, anon;
grant execute on function public.money_result(date, date) to authenticated;

-- An affiliate can see every rule that pays them, bonuses too.
create or replace function public.affiliate_bonus_rules() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('first_sale', coalesce(setting_num('first_sale_bonus'), 0), 'repeat', coalesce(setting_num('affiliate_repeat_bonus'), 0), 'hours', coalesce(setting_num('commission_grace_hours'), 24))
$$;
revoke all on function public.affiliate_bonus_rules() from public, anon;
grant execute on function public.affiliate_bonus_rules() to authenticated;
notify pgrst, 'reload schema';
