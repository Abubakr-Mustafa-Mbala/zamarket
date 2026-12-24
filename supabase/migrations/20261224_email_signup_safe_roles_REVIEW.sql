create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  founder_exists boolean;
  allowed jsonb;
  mail text := lower(coalesce(new.email, ''));
  invite staff_invites%rowtype;
  new_role user_role := 'customer';
  proven boolean := coalesce(new.raw_app_meta_data->>'provider', 'email') <> 'email';
begin
  select exists(select 1 from profiles where role = 'founder') into founder_exists;
  select value into allowed from settings where key = 'founder_emails';
  select * into invite from staff_invites where lower(email) = mail and used_at is null;

  if not proven then
    new_role := 'customer';
  elsif allowed ? mail then
    new_role := 'founder';
  elsif not founder_exists and coalesce(jsonb_array_length(allowed), 0) = 0 then
    new_role := 'founder';
    update settings set value = jsonb_build_array(mail) where key = 'founder_emails';
  elsif invite.email is not null then
    new_role := invite.role;
    update staff_invites set used_at = now() where email = invite.email;
  end if;

  insert into profiles (id, email, full_name, phone, role)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''), coalesce(new.raw_user_meta_data->>'phone', ''), new_role);
  if new_role <> 'customer' then
    perform log_audit('team.joined', 'profiles', new.id, null, jsonb_build_object('email', mail, 'role', new_role));
  end if;
  return new;
end $function$;
