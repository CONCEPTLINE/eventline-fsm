-- 407: Lohnabrechnungen aus Trust flow ab Lohnmonat November 2026 auch in der Tabelle zulassen (Mischa 09.12.2026).
--
-- 388 hat die Untergrenze in lohn_bexio_fassung_speichern auf «ab November 2026» gesetzt, die Prüfregel der Tabelle
-- (lohn_bexio_fassungen_art_periode aus 377: «ab Dezember 2026») aber nicht nachgeführt. Folge am 09.12.: alle fünf
-- November-Lohnabrechnungen aus Trust flow scheiterten mit HTTP 500 («violates check constraint … art_periode»).
-- Hier: dieselbe Regel, Lohnabrechnung ab November 2026; Lohnausweis unverändert. Idempotent.
-- Rückweg: supabase/lokal/lohn-abbau/407_rueckweg.sql

begin;

alter table public.lohn_bexio_fassungen drop constraint if exists lohn_bexio_fassungen_art_periode;
alter table public.lohn_bexio_fassungen add constraint lohn_bexio_fassungen_art_periode check (
  (doc_type = 'lohnabrechnung' and monat is not null and (jahr > 2026 or (jahr = 2026 and monat >= 11)))
  or (doc_type = 'lohnausweis' and monat is null and jahr >= 2026)
);

commit;
