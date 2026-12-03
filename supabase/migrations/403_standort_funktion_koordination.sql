-- 403: Ressourcen › Planungsbrett: Funktion «koordination» (Leo, 03.12.2026)
--   Jede Location hat neu dieselben fünf Abschnitte: Büro, Koordination,
--   Teamleiter vor Ort, Personal, Springer. Dafür braucht es den Wert
--   «koordination» (übliche Häuser) neben «teamleiter» (Barakuba, Theater
--   BAU3) und «springer».
--   Setzt die beiden CHECK-Regeln (Migrationen 392, 401, 402) auf alle sechs
--   Werte — diese Migration genügt also allein, auch wenn 401 und 402 noch
--   nicht eingespielt sind. Keine Daten werden geändert.
--   Idempotent, nur additiv.
--   Wie die Abschnitte gespeichert werden: src/lib/ressourcen/funktionen.ts.

alter table public.standort_mitarbeiter
  drop constraint if exists standort_mitarbeiter_funktion_check;
alter table public.standort_mitarbeiter
  add constraint standort_mitarbeiter_funktion_check
  check (funktion in ('geschaeftsleitung', 'koordination', 'betriebsleitung', 'teamleiter', 'personal', 'springer'));

comment on column public.standort_mitarbeiter.funktion is
  'Funktion an der Location (Ressourcen › Planungsbrett): geschaeftsleitung = Büro, koordination = Koordination, betriebsleitung = Teamleiter vor Ort, personal, springer. Ausnahme Barakuba und Theater BAU3: betriebsleitung = Koordination, teamleiter = Teamleiter vor Ort.';

-- Jede CHECK-Regel entfernen, die nur die Spalte funktion betrifft (in 392
-- ohne Namen angelegt), dann mit allen sechs Werten neu setzen.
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
  check (funktion in ('geschaeftsleitung', 'koordination', 'betriebsleitung', 'teamleiter', 'personal', 'springer'));
