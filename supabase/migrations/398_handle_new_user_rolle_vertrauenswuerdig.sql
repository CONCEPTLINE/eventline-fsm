-- 398: Neue Konten bekommen die Rolle nur noch aus app_metadata (setzt allein
-- der Server: createAuthUser). user_metadata kann der Nutzer selbst setzen und
-- zaehlt nicht mehr. Ohne gueltige Rolle: techniker (wie bisher der Standard).
-- is_active bleibt beim Tabellen-Standard (wie bisher). Idempotent.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  select r.slug into v_role from public.roles r where r.slug = new.raw_app_meta_data->>'role';
  insert into public.profiles (id, email, full_name, role)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'full_name', new.email),
          coalesce(v_role, 'techniker'))
  on conflict (id) do nothing;
  return new;
end;
$$;
