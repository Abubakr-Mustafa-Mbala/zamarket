-- The owner's own test affiliate account: its payments are never offered as proof.
alter table public.resellers add column if not exists is_test boolean not null default false;
update public.resellers set is_test = true where code = 'abubakr';
do $$ declare d text := pg_get_functiondef('public.payment_proofs(uuid)'::regprocedure); n text; begin
  if d like '%is_test%' then return; end if;
  n := replace(d, 'where (p_id is null or s.id = p_id)', 'where (p_id is null or s.id = p_id) and not coalesce(r.is_test, false)');
  if n = d then raise exception 'payment_proofs was not updated'; end if;
  execute n;
end $$;
notify pgrst, 'reload schema';
