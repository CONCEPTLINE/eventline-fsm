-- 404: Stempel-Nachträge in abgerechneten Monaten (Mischa, 06.12.2026).
--
-- Bisher: Stempel eines abgerechneten Monats (ab dem 5. des Folgemonats)
-- änderte nur ein Lohn-Antrag, den eine zweite Person bestätigt.
-- Neu: Wer den Stempel genehmigen darf, ändert ihn direkt als NACHTRAG. Der
-- Stempel behält sein echtes Datum, die Abrechnung des alten Monats bleibt wie
-- verschickt; LINERA flow sieht die Änderung über /api/flow/stempel
-- (nachtraeglich_geaendert) und zahlt den Unterschied im nächsten offenen
-- Lohnmonat aus. Jede Nachtrag-Änderung steht im Protokoll (lohn_aenderungen,
-- quelle 'nachtrag', mit Begründung).
--
-- Additiv und idempotent. Bestehende Anträge (lohn_aenderungs_antraege) und
-- der Notweg bleiben unverändert.

-- 1. Protokoll kennt die Quelle «nachtrag»
alter table public.lohn_aenderungen drop constraint if exists lohn_aenderungen_quelle_check;
alter table public.lohn_aenderungen add constraint lohn_aenderungen_quelle_check
  check (quelle in ('app', 'antrag', 'notweg', 'sql', 'nachtrag'));

-- 2. Sperre: Nachtrag gilt nur für Stempel
create or replace function public.lohn_sperre_pruefen()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ab date;
begin
  if coalesce(current_setting('lohn.aenderung_antrag', true), '') = 'an'
     or coalesce(current_setting('lohn.notweg', true), '') = 'an'
     or (tg_table_name = 'time_entries' and coalesce(current_setting('lohn.nachtrag', true), '') = 'an') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  v_ab := public.lohn_aenderung_betrifft_ab(
    tg_table_name, tg_op,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end);
  if v_ab is not null and public.lohn_tag_gesperrt(tg_table_name, v_ab) then
    raise exception '%: die Änderung betrifft abgerechnete Monate (ab %) — nur per Antrag mit Begründung, den eine zweite Person bestätigt (Vier Augen)',
      tg_table_name, to_char(v_ab, 'DD.MM.YYYY') using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- 3. Löschen gesperrter Stempel auch als Nachtrag (nie über eine Kaskade)
create or replace function public.lohn_schutz_stempel()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      raise exception 'time_entries: Stempel werden nie über eine Kaskade gelöscht (Lohngrundlage)' using errcode = 'P0001';
    end if;
    if public.is_time_entry_locked(old.clock_in)
       and coalesce(current_setting('lohn.aenderung_antrag', true), '') <> 'an'
       and coalesce(current_setting('lohn.notweg', true), '') <> 'an'
       and coalesce(current_setting('lohn.nachtrag', true), '') <> 'an' then
      raise exception 'time_entries: Stempel in abgerechneten Monaten sind nicht löschbar' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.user_id is not null and new.user_id is null then
    raise exception 'time_entries: Stempel dürfen ihre Person nicht verlieren (Lohngrundlage)' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- 4. Protokoll: Quelle «nachtrag»; Stempel-Protokoll auch bei Nachträgen
create or replace function public.lohn_aenderung_protokollieren()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_alt jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_neu jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_felder text[];
  v_akteur uuid := public.lohn_akteur();
  v_name text;
  v_quelle text;
  v_antrag uuid := nullif(current_setting('lohn.antrag_id', true), '')::uuid;
begin
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(k order by k), '{}') into v_felder
      from jsonb_object_keys(v_neu) k
     where v_neu -> k is distinct from v_alt -> k and k <> 'updated_at';
    if coalesce(array_length(v_felder, 1), 0) = 0 then
      return new;
    end if;
  end if;
  if v_akteur is not null then
    select full_name into v_name from public.profiles where id = v_akteur;
  end if;
  v_quelle := case
    when coalesce(current_setting('lohn.aenderung_antrag', true), '') = 'an' then 'antrag'
    when coalesce(current_setting('lohn.notweg', true), '') = 'an' then 'notweg'
    when coalesce(current_setting('lohn.nachtrag', true), '') = 'an' then 'nachtrag'
    when v_akteur is not null then 'app'
    else 'sql' end;
  insert into public.lohn_aenderungen (tabelle, datensatz_id, profile_id, aktion, felder, alt, neu,
                                       akteur_id, akteur_name, quelle, antrag_id, grund)
  values (
    tg_table_name,
    coalesce((v_neu ->> 'id'), (v_alt ->> 'id'))::uuid,
    nullif(coalesce(v_neu ->> 'profile_id', v_alt ->> 'profile_id', v_neu ->> 'user_id', v_alt ->> 'user_id'), '')::uuid,
    case tg_op when 'INSERT' then 'angelegt' when 'UPDATE' then 'geaendert' else 'geloescht' end,
    coalesce(v_felder, '{}'),
    v_alt, v_neu, v_akteur,
    coalesce(v_name, nullif(current_setting('lohn.akteur_name', true), '')),
    v_quelle, v_antrag,
    nullif(current_setting('lohn.grund', true), ''));
  return coalesce(new, old);
end;
$$;

drop trigger if exists time_entries_lohn_protokoll on public.time_entries;
create trigger time_entries_lohn_protokoll
  after insert or update or delete on public.time_entries
  for each row
  when (coalesce(current_setting('lohn.aenderung_antrag', true), '') = 'an'
        or coalesce(current_setting('lohn.notweg', true), '') = 'an'
        or coalesce(current_setting('lohn.nachtrag', true), '') = 'an')
  execute function public.lohn_aenderung_protokollieren();

-- 5. Nachtrag ausführen (nur service_role; Rechte prüft der Server).
--    Nur Stempel, Begründung Pflicht, Akteur = aktives Konto.
create or replace function public.lohn_nachtrag_ausfuehren(
  p_operationen jsonb,
  p_akteur uuid,
  p_akteur_name text,
  p_grund text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o jsonb;
  v jsonb;
begin
  if p_akteur is null then raise exception 'Nachtrag: wer ändert, fehlt'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_akteur and p.is_active) then
    raise exception 'Nachtrag: nur aktive Konten';
  end if;
  if length(trim(coalesce(p_grund, ''))) < 10 then
    raise exception 'Nachtrag: Begründung fehlt (mindestens 10 Zeichen)';
  end if;
  if jsonb_typeof(p_operationen) is distinct from 'array' then raise exception 'Operationen fehlen'; end if;
  for o in select * from jsonb_array_elements(p_operationen) loop
    if o ->> 'tabelle' is distinct from 'time_entries' then
      raise exception 'Nachtrag: nur Stempel (nicht %)', o ->> 'tabelle';
    end if;
  end loop;

  perform set_config('lohn.nachtrag', 'an', true);
  perform set_config('lohn.akteur_id', p_akteur::text, true);
  perform set_config('lohn.akteur_name', coalesce(p_akteur_name, ''), true);
  perform set_config('lohn.grund', left(trim(p_grund), 500), true);

  v := public.lohn_operationen_anwenden(p_operationen);

  -- Freigabe nur für diese Operationen, nicht für den Rest der Transaktion.
  perform set_config('lohn.nachtrag', '', true);
  perform set_config('lohn.akteur_id', '', true);
  perform set_config('lohn.akteur_name', '', true);
  perform set_config('lohn.grund', '', true);
  return v;
end;
$$;
revoke all on function public.lohn_nachtrag_ausfuehren(jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.lohn_nachtrag_ausfuehren(jsonb, uuid, text, text) to service_role;
