-- Rückweg 407: Prüfregel wieder «Lohnabrechnung ab Dezember 2026» (Fassung aus 377).
begin;
alter table public.lohn_bexio_fassungen drop constraint if exists lohn_bexio_fassungen_art_periode;
alter table public.lohn_bexio_fassungen add constraint lohn_bexio_fassungen_art_periode check (
  (doc_type = 'lohnabrechnung' and monat is not null and (jahr > 2026 or (jahr = 2026 and monat = 12)))
  or (doc_type = 'lohnausweis' and monat is null and jahr >= 2026)
);
commit;
