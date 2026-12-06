-- 405: Ressourcen › Kooperationen (Leo 06.12.2026).
-- Je Haus, mit dem KULTURLINE/EVENTLINE zusammenarbeiten will, ein Eintrag mit
-- Modell, Stand, Empfehlung und den abgelegten Dokumenten (Konzept,
-- Bedarfsanalyse, Audit). Eigene Tabellen, damit die Ressourcenplanung
-- (locations) nicht mit Kandidaten gefüllt wird. Nur additiv, idempotent.
-- Dateien liegen im Bucket «documents» unter kooperationen/<id>/…

create table if not exists public.kooperationen (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  ort text null,
  modell text not null default 'standard' check (modell in ('standard', 'kulturfenster')),
  stand text not null default 'sinnvoll' check (stand in ('laufend', 'sinnvoll', 'zurueckstellen', 'nicht_anschreiben')),
  empfehlung text null,
  notiz text null,
  location_id uuid null references public.locations(id) on delete set null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.kooperation_dokumente (
  id uuid primary key default gen_random_uuid(),
  kooperation_id uuid not null references public.kooperationen(id) on delete cascade,
  kategorie text not null check (kategorie in ('konzept', 'bedarfsanalyse', 'audit', 'vertrag', 'sonstiges')),
  name text not null,
  storage_path text not null,
  mime_type text null,
  file_size bigint null,
  created_at timestamptz not null default now(),
  uploaded_by uuid null references public.profiles(id) on delete set null
);
create index if not exists kooperation_dokumente_koop_idx on public.kooperation_dokumente (kooperation_id);

alter table public.kooperationen enable row level security;
alter table public.kooperation_dokumente enable row level security;

drop policy if exists kooperationen_select on public.kooperationen;
create policy kooperationen_select on public.kooperationen
  for select to authenticated
  using ((select public.is_internal_user())
         and ((select public.has_permission('locations:view')) or (select public.is_admin())));
drop policy if exists kooperationen_insert on public.kooperationen;
create policy kooperationen_insert on public.kooperationen
  for insert to authenticated
  with check ((select public.is_internal_user()) and (select public.is_admin()));
drop policy if exists kooperationen_update on public.kooperationen;
create policy kooperationen_update on public.kooperationen
  for update to authenticated
  using ((select public.is_internal_user()) and (select public.is_admin()))
  with check ((select public.is_internal_user()) and (select public.is_admin()));
drop policy if exists kooperationen_delete on public.kooperationen;
create policy kooperationen_delete on public.kooperationen
  for delete to authenticated
  using ((select public.is_internal_user()) and (select public.is_admin()));

drop policy if exists kooperation_dokumente_select on public.kooperation_dokumente;
create policy kooperation_dokumente_select on public.kooperation_dokumente
  for select to authenticated
  using ((select public.is_internal_user())
         and ((select public.has_permission('locations:view')) or (select public.is_admin())));
drop policy if exists kooperation_dokumente_insert on public.kooperation_dokumente;
create policy kooperation_dokumente_insert on public.kooperation_dokumente
  for insert to authenticated
  with check ((select public.is_internal_user()) and (select public.is_admin()));
drop policy if exists kooperation_dokumente_update on public.kooperation_dokumente;
create policy kooperation_dokumente_update on public.kooperation_dokumente
  for update to authenticated
  using ((select public.is_internal_user()) and (select public.is_admin()))
  with check ((select public.is_internal_user()) and (select public.is_admin()));
drop policy if exists kooperation_dokumente_delete on public.kooperation_dokumente;
create policy kooperation_dokumente_delete on public.kooperation_dokumente
  for delete to authenticated
  using ((select public.is_internal_user()) and (select public.is_admin()));

revoke all on public.kooperationen from anon;
revoke all on public.kooperation_dokumente from anon;
revoke truncate, references, trigger on public.kooperationen from authenticated;
revoke truncate, references, trigger on public.kooperation_dokumente from authenticated;
grant select, insert, update, delete on public.kooperationen to authenticated;
grant select, insert, update, delete on public.kooperation_dokumente to authenticated;
