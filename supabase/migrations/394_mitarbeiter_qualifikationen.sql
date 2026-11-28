-- 394: Qualifikationen der Mitarbeitenden (Leo, 28.11.2026, Ressourcen ›
-- Qualifikationen): je Person und Qualifikation eine Stufe.
--   stufe 1 = kann es mit Anleitung, 2 = kann es selbständig.
-- Welche Qualifikationen es gibt, steht im Code
-- (src/lib/ressourcen/qualifikationen.ts) — bewusst ohne Check in der
-- Datenbank, damit die Liste ohne Migration wachsen kann; der Serverweg
-- /api/ressourcen/qualifikation lässt nur bekannte Schlüssel zu.
-- Idempotent, nur additiv.
--
-- Rechte wie standort_mitarbeiter (Migration 384): lesen mit locations:view
-- oder Admin, direkt schreiben nur Admin. Wer locations:edit hat, schreibt
-- über den Serverweg.

create table if not exists public.mitarbeiter_qualifikationen (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  qualifikation text not null check (length(qualifikation) between 1 and 40),
  stufe smallint not null check (stufe in (1, 2)),
  updated_at timestamptz not null default now(),
  geaendert_von uuid null references public.profiles(id) on delete set null,
  primary key (profile_id, qualifikation)
);

alter table public.mitarbeiter_qualifikationen enable row level security;

drop policy if exists mitarbeiter_qualifikationen_select on public.mitarbeiter_qualifikationen;
create policy mitarbeiter_qualifikationen_select on public.mitarbeiter_qualifikationen
  for select to authenticated
  using ((select public.is_internal_user())
         and ((select public.has_permission('locations:view')) or (select public.is_admin())));
drop policy if exists mitarbeiter_qualifikationen_insert on public.mitarbeiter_qualifikationen;
create policy mitarbeiter_qualifikationen_insert on public.mitarbeiter_qualifikationen
  for insert to authenticated
  with check ((select public.is_internal_user()) and (select public.is_admin()));
drop policy if exists mitarbeiter_qualifikationen_update on public.mitarbeiter_qualifikationen;
create policy mitarbeiter_qualifikationen_update on public.mitarbeiter_qualifikationen
  for update to authenticated
  using ((select public.is_internal_user()) and (select public.is_admin()))
  with check ((select public.is_internal_user()) and (select public.is_admin()));
drop policy if exists mitarbeiter_qualifikationen_delete on public.mitarbeiter_qualifikationen;
create policy mitarbeiter_qualifikationen_delete on public.mitarbeiter_qualifikationen
  for delete to authenticated
  using ((select public.is_internal_user()) and (select public.is_admin()));

revoke all on public.mitarbeiter_qualifikationen from anon;
revoke truncate, references, trigger on public.mitarbeiter_qualifikationen from authenticated;
grant select, insert, update, delete on public.mitarbeiter_qualifikationen to authenticated;
