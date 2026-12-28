-- One answer to "who gets what from this sale", for the founder only. Every
-- kwacha the customer paid lands on exactly one line, so the lines always add
-- up to what was paid. Before a sale is completed the lines are what is expected.
create or replace function public.sale_money(p_order uuid default null, p_limit int default 5) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o record; g record; res jsonb := '[]'::jsonb; parts jsonb; left_over numeric; goods numeric; done boolean;
  comm numeric; fund numeric; margin numeric; own numeric; unclaimed numeric; amt numeric; bonus_sum numeric; grace int := coalesce(setting_num('commission_grace_hours'), 24)::int;
begin
  if not is_founder() then raise exception 'Only Abubakr can see this'; end if;
  for g in select user_id from managers where status in ('active', 'ended') loop perform manager_sync(g.user_id); end loop;
  for o in
    select x.*, c.full_name as customer, r.full_name as aff_name, r.code as aff_code from orders x
      left join customers c on c.id = x.customer_id left join resellers r on r.id = x.reseller_id
     where case when p_order is null then x.status::text not in ('cancelled', 'refunded', 'returned', 'fraud_review') else x.id = p_order end
     order by x.created_at desc limit least(greatest(coalesce(p_limit, 5), 1), 50)
  loop
    parts := '[]'::jsonb; done := o.status::text in ('delivered', 'completed');
    if o.status::text in ('cancelled', 'refunded', 'returned', 'fraud_review') then
      res := res || jsonb_build_array(jsonb_build_object('id', o.id, 'number', o.order_number, 'at', o.created_at, 'customer', o.customer, 'status', o.status, 'closed', true, 'parts', parts));
      continue;
    end if;
    left_over := coalesce(o.total, 0);
    goods := coalesce(o.subtotal, 0) - coalesce(o.discount, 0);

    -- the sellers: what was settled, or what was agreed
    for g in
      select v.id, v.business_name as name, coalesce(nullif(v.payout_info, ''), v.phone) as phone, (select jsonb_agg(z.id) from settlements z where z.order_id = o.id and z.vendor_id = v.id and z.status::text in ('pending', 'eligible', 'approved')) as ids,
             coalesce(st.net, x.take) as amount, case when st.n > 0 then case when st.open_n = 0 then 'paid' else 'ready' end else 'waiting' end as state, st.paid_at
        from (select vendor_id, sum(case when coalesce(vendor_take, 0) > 0 then vendor_take * quantity else line_total * (1 - coalesce(setting_num('marketplace_fee_pct'), 10) / 100) end) as take from order_items where order_id = o.id and vendor_id is not null group by 1) x
        join vendors v on v.id = x.vendor_id
        left join lateral (select sum(net_payable) net, count(*) n, count(*) filter (where status::text <> 'paid') open_n, max(paid_at) paid_at from settlements where order_id = o.id and vendor_id = x.vendor_id and status::text <> 'cancelled') st on true
    loop
      parts := parts || jsonb_build_array(jsonb_build_object('who', 'seller', 'name', g.name, 'phone', g.phone, 'amount', round(g.amount, 2), 'state', g.state, 'at', g.paid_at, 'pay', 'settlement', 'ids', g.ids));
      left_over := left_over - round(g.amount, 2);
    end loop;
    -- our own goods: what they cost us
    select coalesce(sum(i.unit_cost_snapshot * i.quantity), 0) into amt from order_items i where i.order_id = o.id and i.vendor_id is null;
    if amt > 0 then parts := parts || jsonb_build_array(jsonb_build_object('who', 'cost', 'name', 'What our own goods cost', 'amount', round(amt, 2), 'state', 'kept')); left_over := left_over - round(amt, 2); end if;

    -- the affiliate: the commission, then any bonus on its own line
    comm := 0;
    if exists (select 1 from commissions where order_id = o.id) then
      for g in select c.id, r.phone, r.full_name as name, c.amount, c.status::text as st, c.eligible_at, c.paid_at from commissions c left join resellers r on r.id = c.reseller_id where c.order_id = o.id and c.status::text not in ('rejected', 'reversed') loop
        comm := comm + g.amount;
        parts := parts || jsonb_build_array(jsonb_build_object('who', 'affiliate', 'name', coalesce(g.name, 'Affiliate'), 'amount', g.amount, 'state', case when g.st = 'paid' then 'paid' when o.status::text = 'completed' and coalesce(g.eligible_at, now()) <= now() then 'ready' else 'waiting' end, 'at', case when g.st = 'paid' then g.paid_at else g.eligible_at end, 'phone', g.phone, 'pay', 'commission', 'ids', jsonb_build_array(g.id)));
      end loop;
    elsif o.reseller_id is not null and not ('self_purchase' = any(coalesce(o.risk_flags, '{}'))) and not done then
      select coalesce(sum(commission_at_sale), 0) into comm from order_items where order_id = o.id;
      if comm > 0 then parts := parts || jsonb_build_array(jsonb_build_object('who', 'affiliate', 'name', coalesce(o.aff_name, 'Affiliate'), 'amount', round(comm, 2), 'state', 'waiting')); end if;
    end if;
    left_over := left_over - round(comm, 2);
    bonus_sum := 0;
    for g in select b.id, coalesce(r.phone, v.phone) as phone, coalesce(r.full_name, v.business_name, 'Bonus') as name, b.payee_type, b.amount, b.status::text as st, b.paid_at, b.kind from bonus_credits b left join resellers r on r.id = b.reseller_id left join vendors v on v.id = b.vendor_id where b.order_id = o.id and b.status::text <> 'void' loop
      bonus_sum := bonus_sum + g.amount;
      parts := parts || jsonb_build_array(jsonb_build_object('who', case when g.payee_type = 'vendor' then 'seller' else 'affiliate' end, 'bonus', g.kind, 'name', g.name, 'amount', g.amount, 'state', case when g.st = 'paid' then 'paid' else 'ready' end, 'at', g.paid_at, 'phone', g.phone, 'pay', case when g.payee_type = 'vendor' then 'settlement' else 'commission' end, 'bonus_ids', jsonb_build_array(g.id)));
    end loop;
    left_over := left_over - bonus_sum;

    -- the delivery fund, with any delivery fee the customer paid, and the
    -- affiliate room nobody claimed
    select coalesce(sum(coalesce(delivery_fund, 0)), 0),
           coalesce(sum(coalesce(line_total, unit_price * quantity) - coalesce(delivery_fund, 0)), 0),
           coalesce(sum(case when vendor_take is null then (coalesce(line_total, unit_price * quantity) - coalesce(delivery_fund, 0)) * (coalesce(setting_num('marketplace_fee_pct'), 10) + coalesce(setting_num('commission_allowance_pct'), 5)) / 100 else coalesce(line_total, unit_price * quantity) - coalesce(delivery_fund, 0) - vendor_take * coalesce(quantity, 1) end), 0)
      into fund, own, margin from order_items where order_id = o.id;
    unclaimed := 0;
    if comm = 0 and setting_text('delivery_fund_takes_unclaimed') = 'true' and not exists (select 1 from commissions c where c.order_id = o.id and c.status::text not in ('rejected', 'reversed')) then
      select coalesce(sum(round((case when sold_as = 'wakala' then coalesce(wakala_fee, 0) else unit_price * quantity end) * coalesce((vendor_terms(vendor_id)->>'allowance_pct')::numeric, 0) / 100, 2)), 0) into unclaimed from order_items where order_id = o.id and vendor_id is not null and coalesce(vendor_take, 0) > 0;
    end if;
    fund := fund + unclaimed + coalesce(o.delivery_fee, 0);

    -- the marketing manager
    if exists (select 1 from manager_shares where order_id = o.id and status <> 'cancelled' and via <> 'refund') then
      for g in select coalesce(m.typed_name, p.full_name, 'Manager') as name, s.amount, s.status, s.fund_amount, s.paid_at, coalesce(s.ready_at, o.completed_at + make_interval(hours => grace)) as ready_at from manager_shares s left join managers m on m.user_id = s.user_id left join profiles p on p.id = s.user_id where s.order_id = o.id and s.status <> 'cancelled' and s.via <> 'refund' loop
        parts := parts || jsonb_build_array(jsonb_build_object('who', 'manager', 'name', g.name, 'amount', g.amount, 'state', case g.status when 'paid' then 'paid' when 'waiting' then 'waiting' else 'ready' end, 'at', case when g.status = 'paid' then g.paid_at else g.ready_at end));
        left_over := left_over - g.amount; fund := fund + coalesce(g.fund_amount, 0);
      end loop;
    elsif not done then
      for g in select m, coalesce(m.typed_name, p.full_name, 'Manager') as name from managers m left join profiles p on p.id = m.user_id
                where m.status = 'active' and o.created_at >= m.start_date::timestamp at time zone 'Africa/Lusaka' and o.created_by is distinct from m.user_id
                  and not exists (select 1 from resellers r where r.id = o.reseller_id and r.user_id = m.user_id)
                  and not exists (select 1 from order_items i join vendors v on v.id = i.vendor_id where i.order_id = o.id and v.user_id = m.user_id) loop
        amt := case when comm > 0 then round(greatest(margin - comm, 0) * manager_pct(g.m, 'affiliate_share_pct') / 100, 2) else round(own * manager_pct(g.m, 'direct_goods_pct') / 100, 2) end;
        if amt > 0 then
          parts := parts || jsonb_build_array(jsonb_build_object('who', 'manager', 'name', g.name, 'amount', amt, 'state', 'waiting'));
          left_over := left_over - amt; if comm = 0 then fund := fund - amt; end if;
        end if;
      end loop;
    end if;

    if fund <> 0 then parts := parts || jsonb_build_array(jsonb_build_object('who', 'fund', 'name', 'Delivery fund', 'amount', round(fund, 2), 'state', 'kept')); left_over := left_over - round(fund, 2); end if;
    parts := parts || jsonb_build_array(jsonb_build_object('who', 'zamarket', 'name', 'ZaMarket keeps', 'amount', round(left_over, 2), 'state', 'kept'));
    res := res || jsonb_build_array(jsonb_build_object('id', o.id, 'number', o.order_number, 'at', o.created_at, 'customer', o.customer, 'status', o.status, 'paid', o.payment_status::text = 'paid', 'expected', o.status::text <> 'completed', 'total', o.total,
      'items', (select string_agg(i.quantity || ' x ' || p.name, ', ') from order_items i join products p on p.id = i.product_id where i.order_id = o.id), 'parts', parts));
  end loop;
  return jsonb_build_object('sales', res, 'owed', jsonb_build_object(
    'sellers', (select coalesce(sum(net_payable), 0) from settlements where status::text in ('pending', 'eligible', 'approved')) + (select coalesce(sum(amount), 0) from bonus_credits where payee_type = 'vendor' and status::text = 'eligible'),
    'affiliates', (select coalesce(sum(c.amount), 0) from commissions c left join orders x on x.id = c.order_id where c.status::text in ('pending', 'verified', 'approved') and (x.id is null or x.status::text = 'completed') and coalesce(c.eligible_at, now()) <= now()) + (select coalesce(sum(amount), 0) from bonus_credits where payee_type = 'reseller' and status::text = 'eligible'),
    'affiliates_later', (select coalesce(sum(c.amount), 0) from commissions c left join orders x on x.id = c.order_id where c.status::text in ('pending', 'verified', 'approved') and not ((x.id is null or x.status::text = 'completed') and coalesce(c.eligible_at, now()) <= now())),
    'manager', (select coalesce(sum(amount), 0) from manager_shares where status::text not in ('waiting', 'paid', 'cancelled')),
    'manager_later', (select coalesce(sum(amount), 0) from manager_shares where status::text = 'waiting')));
end $$;
revoke all on function public.sale_money(uuid, int) from public, anon;
grant execute on function public.sale_money(uuid, int) to authenticated;

-- The manager's share of a sale brought by an affiliate counted the seller's
-- money for one item only, so two of the same item gave far too large a share.
do $$ declare d text := pg_get_functiondef('public.manager_sync(uuid)'::regprocedure); begin
  execute replace(d, 'coalesce(i.delivery_fund, 0) - i.vendor_take end', 'coalesce(i.delivery_fund, 0) - i.vendor_take * coalesce(i.quantity, 1) end');
end $$;
notify pgrst, 'reload schema';
