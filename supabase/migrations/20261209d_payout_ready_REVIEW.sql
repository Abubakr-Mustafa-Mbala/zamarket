-- SQL 72: vendor money is ready to pay as soon as the order is completed.
-- No more "Mark eligible" / "Approve" clicks: the order reaching Completed is
-- the check. Paying stays one deliberate click in Finance.
create or replace function settlements_ready_on_complete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    update settlements set status = 'eligible' where order_id = new.id and status = 'pending';
  end if;
  return new;
end $$;

drop trigger if exists trg_settlements_ready on orders;
create trigger trg_settlements_ready after update of status on orders
for each row execute function settlements_ready_on_complete();

update settlements s set status = 'eligible'
from orders o where o.id = s.order_id and o.status = 'completed' and s.status = 'pending';

select count(*) filter (where status = 'eligible') as ready_to_pay, count(*) filter (where status = 'pending') as waiting_for_completion from settlements;
