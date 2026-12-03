-- 401: Ressourcen › Planungsbrett: Funktion «springer» (Leo, 03.12.2026)
--   Je Location ein vierter Abschnitt «Springer» unter «Personal»: Leute, die
--   dort einspringen können. Gleich bedienbar wie Personal (echte Person,
--   fiktive Person, offene Stelle).
--   Erweitert nur die beiden CHECK-Regeln aus Migration 392 um den Wert
--   «springer». Keine Daten werden geändert. Idempotent, nur additiv.
--   Solange diese Migration fehlt, zeigt das Brett den Abschnitt schon,
--   Speichern meldet aber «Migration 401 noch nicht eingespielt».

alter table public.standort_mitarbeiter
  drop constraint if exists standort_mitarbeiter_funktion_check;
alter table public.standort_mitarbeiter
  add constraint standort_mitarbeiter_funktion_check
  check (funktion in ('geschaeftsleitung', 'betriebsleitung', 'personal', 'springer'));

comment on column public.standort_mitarbeiter.funktion is
  'Funktion an der Location: geschaeftsleitung, betriebsleitung, personal oder springer (Ressourcen › Planungsbrett).';

-- Die Regel an standort_planstellen wurde in 392 ohne Namen angelegt
-- (Postgres nennt sie standort_planstellen_funktion_check). Zur Sicherheit
-- jede CHECK-Regel entfernen, die nur die Spalte funktion betrifft.
do $$
declare r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
    where c.conrelid = 'public.standort_planstellen'::regclass
      and c.contype = 'c'
      and array_length(c.conkey, 1) = 1
      and a.attname = 'funktion'
  loop
    execute format('alter table public.standort_planstellen drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.standort_planstellen
  add constraint standort_planstellen_funktion_check
  check (funktion in ('geschaeftsleitung', 'betriebsleitung', 'personal', 'springer'));
