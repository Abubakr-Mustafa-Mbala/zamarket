create or replace function public.trg_notif_contact()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  return new;
end $$;

update notifications set read_at = now()
 where kind = 'abm_contact_found' and read_at is null;
