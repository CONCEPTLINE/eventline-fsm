-- 397: Standorte, Raeume, Tarife, Vermietungsanfragen nur fuer interne Konten lesbar (Portale lesen ueber Server-Routen). Idempotent.

do $$
declare r record;
begin
  for r in
    select tablename, policyname from pg_policies
    where schemaname = 'public' and cmd = 'SELECT' and qual = 'true'
      and tablename in ('locations', 'rooms', 'location_rate_tiers', 'location_rate_tier_prices', 'rental_requests')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

drop policy if exists locations_select_intern on public.locations;
create policy locations_select_intern on public.locations
  for select to authenticated using ((select public.is_internal_user()));

drop policy if exists rooms_select_intern on public.rooms;
create policy rooms_select_intern on public.rooms
  for select to authenticated using ((select public.is_internal_user()));

drop policy if exists location_rate_tiers_select_intern on public.location_rate_tiers;
create policy location_rate_tiers_select_intern on public.location_rate_tiers
  for select to authenticated using ((select public.is_internal_user()));

drop policy if exists location_rate_tier_prices_select_intern on public.location_rate_tier_prices;
create policy location_rate_tier_prices_select_intern on public.location_rate_tier_prices
  for select to authenticated using ((select public.is_internal_user()));

drop policy if exists rental_requests_select_intern on public.rental_requests;
create policy rental_requests_select_intern on public.rental_requests
  for select to authenticated using ((select public.is_internal_user()));

