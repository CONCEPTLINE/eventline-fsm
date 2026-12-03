-- 402: Ressourcen › Planungsbrett: Funktion «teamleiter» (Leo, 03.12.2026)
--   Theater BAU3 bekommt neben «Koordination» (gespeichert als
--   betriebsleitung) einen eigenen Abschnitt «Teamleiter vor Ort»; dafür
--   braucht es einen fünften Wert «teamleiter».
--   Erweitert die beiden CHECK-Regeln (Migrationen 392/401) auf alle fünf
--   Werte inkl. «springer» — diese Migration genügt also auch allein, falls
--   401 noch nicht eingespielt ist. Keine Daten werden geändert.
--   Idempotent, nur additiv.
--   Anzeige im Brett (nur Bezeichnungen, keine Datenänderung):
--   geschaeftsleitung = «Büro», betriebsleitung = «Teamleiter vor Ort»
--   bzw. «Koordination» bei Barakuba und Theater BAU3.

alter table public.standort_mitarbeiter
  drop constraint if exists standort_mitarbeiter_funktion_check;
alter table public.standort_mitarbeiter
  add constraint standort_mitarbeiter_funktion_check
  check (funktion in ('geschaeftsleitung', 'betriebsleitung', 'teamleiter', 'personal', 'springer'));

comment on column public.standort_mitarbeiter.funktion is
  'Funktion an der Location: geschaeftsleitung (Anzeige Büro), betriebsleitung (Teamleiter vor Ort bzw. Koordination), teamleiter (Teamleiter vor Ort in Koordinations-Häusern), personal oder springer (Ressourcen › Planungsbrett).';

-- Jede CHECK-Regel entfernen, die nur die Spalte funktion betrifft (in 392
-- ohne Namen angelegt), dann mit allen fünf Werten neu setzen.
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
  check (funktion in ('geschaeftsleitung', 'betriebsleitung', 'teamleiter', 'personal', 'springer'));
