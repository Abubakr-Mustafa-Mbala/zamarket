-- ============================================================
-- 42. Coupons can be created again.
-- Saving a new coupon failed with "column reference id is ambiguous": the
-- function had a variable called id, the same name as the coupons column.
-- Only the variable is renamed; everything else is unchanged. An old,
-- unused copy of coupon_check (without the phone) is removed so a code is
-- always checked one way.
-- Safe to re-run.
-- ============================================================

create or replace function public.save_coupon(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v uuid := my_vendor_id();
  c coupons%rowtype;
  cid uuid := nullif(payload->>'id', '')::uuid;
  funder text := coalesce(payload->>'funded_by',
                          case when my_vendor_id() is not null then 'vendor' else 'marketplace' end);
  vend uuid := nullif(payload->>'vendor_id', '')::uuid;
  new_status text;
  acked timestamptz;
begin
  if not (is_staff() or v is not null) then raise exception 'Not allowed'; end if;
  if not is_staff() then
    -- a vendor cannot spend the marketplace's money, nor another vendor's
    funder := 'vendor';
    vend := v;
  end if;
  if funder = 'vendor' and vend is null then raise exception 'Say which seller is funding this discount'; end if;
  if coalesce((payload->>'value')::numeric, 0) <= 0 then raise exception 'The discount must be more than zero'; end if;
  if coalesce(payload->>'kind', 'pct') = 'pct' and (payload->>'value')::numeric > 90 then
    raise exception 'A percentage discount cannot be more than 90%%';
  end if;

  -- A seller funding their own coupon has agreed to it by making it. A coupon
  -- the founder writes against a seller's money has not been agreed yet, so it
  -- waits for that seller to accept before any customer can use it.
  if funder = 'vendor' and v is distinct from vend then
    new_status := 'awaiting_vendor';
    acked := null;
  else
    new_status := coalesce(payload->>'status', 'active');
    acked := case when funder = 'vendor' then now() else null end;
  end if;

  if cid is null then
    insert into coupons (code, description, kind, value, funded_by, vendor_id, product_id,
                         min_order, max_discount, starts_at, expires_at, usage_limit,
                         per_customer_limit, status, created_by, vendor_ack_at)
    values (upper(trim(payload->>'code')), nullif(trim(payload->>'description'), ''),
            coalesce(payload->>'kind', 'pct'), (payload->>'value')::numeric, funder, vend,
            nullif(payload->>'product_id', '')::uuid,
            coalesce((payload->>'min_order')::numeric, 0),
            nullif(payload->>'max_discount', '')::numeric,
            coalesce((payload->>'starts_at')::timestamptz, now()),
            nullif(payload->>'expires_at', '')::timestamptz,
            nullif(payload->>'usage_limit', '')::int,
            coalesce((payload->>'per_customer_limit')::int, 1),
            new_status, auth.uid(), acked)
    returning coupons.id into cid;
  else
    select * into c from coupons where coupons.id = cid;
    if not found then raise exception 'Coupon not found'; end if;
    if not is_staff() and c.vendor_id is distinct from v then raise exception 'Not allowed'; end if;
    update coupons set
      description = nullif(trim(payload->>'description'), ''),
      kind = coalesce(payload->>'kind', coupons.kind),
      value = coalesce((payload->>'value')::numeric, coupons.value),
      min_order = coalesce((payload->>'min_order')::numeric, coupons.min_order),
      max_discount = nullif(payload->>'max_discount', '')::numeric,
      expires_at = nullif(payload->>'expires_at', '')::timestamptz,
      usage_limit = nullif(payload->>'usage_limit', '')::int,
      per_customer_limit = coalesce((payload->>'per_customer_limit')::int, coupons.per_customer_limit),
      -- a coupon still waiting on its funder cannot be switched on from here
      status = case when coupons.status = 'awaiting_vendor' then coupons.status
                    else coalesce(payload->>'status', coupons.status) end
     where coupons.id = cid;
  end if;

  select * into c from coupons where coupons.id = cid;
  perform log_audit('coupon.save', 'coupons', c.id, null, to_jsonb(c));
  return to_jsonb(c);
end $$;

grant execute on function public.save_coupon(jsonb) to authenticated;

drop function if exists public.coupon_check(text, numeric, uuid);
