-- 406: ERP-Profil-IDs gibt es genau einmal und für immer (Mischa 08.12.2026)
--      + Trust flow: aud «erp-profile» für POST /api/flow/profile.
--
-- 1. profil_ids_vergeben: jede je vergebene Profil-ID. Eine gelöschte ID bleibt mit
--    geloescht_at stehen und kann nie wieder angelegt werden; die ID eines Profils ist
--    unveränderlich. Personen mit Lohn, Stempeln oder Abwesenheiten sind ohnehin nicht
--    löschbar (profiles_lohn_schutz, Migration 360) — sie werden nur deaktiviert.
-- 2. Wie 381, zusätzlich aud 'erp-profile' (Gruppe «abruf», liest nur).
-- Nur additiv, idempotent.

-- ===========================================================================
-- 1. Profil-IDs einmalig
-- ===========================================================================
create table if not exists public.profil_ids_vergeben (
  id uuid primary key,
  vergeben_at timestamptz not null default now(),
  geloescht_at timestamptz null
);
comment on table public.profil_ids_vergeben is
  'Jede je vergebene ERP-Profil-ID (Migration 406). Gelöschte bleiben mit geloescht_at stehen und werden nie neu vergeben.';
alter table public.profil_ids_vergeben enable row level security;
revoke all on public.profil_ids_vergeben from public, anon, authenticated;
grant select, insert, update on public.profil_ids_vergeben to service_role;

-- Bestand: alle heutigen Profile ...
insert into public.profil_ids_vergeben (id, vergeben_at)
select p.id, coalesce(p.created_at, now()) from public.profiles p
on conflict (id) do nothing;
-- ... und Profile, die schon gelöscht sind, aber im Lohn-Protokoll stehen.
insert into public.profil_ids_vergeben (id, vergeben_at, geloescht_at)
select distinct a.profile_id, now(), now() from public.lohn_aenderungen a
 where a.profile_id is not null and not exists (select 1 from public.profiles p where p.id = a.profile_id)
on conflict (id) do nothing;

create or replace function public.profil_id_einmalig()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.profil_ids_vergeben where id = new.id and geloescht_at is not null) then
      raise exception 'profiles: Diese ID war schon vergeben und wird nie neu benutzt' using errcode = 'P0001';
    end if;
    insert into public.profil_ids_vergeben (id) values (new.id) on conflict (id) do nothing;
    return new;
  elsif tg_op = 'UPDATE' then
    if new.id is distinct from old.id then
      raise exception 'profiles: Die ID eines Profils ist unveränderlich' using errcode = 'P0001';
    end if;
    return new;
  end if;
  -- DELETE (nach dem Löschen): ID bleibt vergeben.
  update public.profil_ids_vergeben set geloescht_at = now() where id = old.id;
  return old;
end;
$$;
revoke all on function public.profil_id_einmalig() from public, anon, authenticated;

drop trigger if exists profiles_id_einmalig_ins on public.profiles;
create trigger profiles_id_einmalig_ins before insert on public.profiles
  for each row execute function public.profil_id_einmalig();
drop trigger if exists profiles_id_einmalig_upd on public.profiles;
create trigger profiles_id_einmalig_upd before update of id on public.profiles
  for each row execute function public.profil_id_einmalig();
drop trigger if exists profiles_id_einmalig_del on public.profiles;
create trigger profiles_id_einmalig_del after delete on public.profiles
  for each row execute function public.profil_id_einmalig();

-- ===========================================================================
-- 2. Trust flow: aud «erp-profile»
-- ===========================================================================
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'flow_abrufe_aud_check' and conrelid = 'public.flow_abrufe'::regclass
                    and pg_get_constraintdef(oid) like '%erp-profile%') then
    alter table public.flow_abrufe drop constraint if exists flow_abrufe_aud_check;
    alter table public.flow_abrufe add constraint flow_abrufe_aud_check
      check (aud in ('erp-stempel', 'erp-personen', 'erp-vergleich', 'erp-lohnabrechnung-ablage', 'flow-stammdaten', 'erp-saetze',
                     'erp-abwesenheiten', 'erp-arztzeugnis', 'erp-antworten', 'erp-profile'));
  end if;
end $$;
comment on table public.flow_abrufe is
  'Signierte Aufrufe aus Trust flow (/api/flow/*): Protokoll, Einmal-Schutz (jti) und Höchstzahl je Minute. Migration 369; A6 Stammdaten 370, entfernt 371 (Zeilen bleiben); Sätze 377; Abwesenheiten/Arztzeugnis 380; Antworten 381; Profile 406.';

-- Wie 381, einzige Änderung: aud 'erp-profile' erlaubt (Gruppe «abruf»: liest nur, Höchstzahl 10/min).
create or replace function public.flow_abruf_beginnen(
  p_jti uuid,
  p_aud text,
  p_sub uuid,
  p_jahr integer,
  p_monat integer,
  p_angefragt integer,
  p_iat timestamptz,
  p_exp timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gruppe text;
  v_limit integer;
  v_n integer;
  v_aeltester timestamptz;
  v_id uuid;
begin
  if p_aud not in ('erp-stempel', 'erp-vergleich', 'erp-lohnabrechnung-ablage', 'erp-saetze', 'erp-abwesenheiten', 'erp-arztzeugnis',
                   'erp-antworten', 'erp-profile') then
    raise exception 'flow_abruf_beginnen: aud ungültig';
  end if;
  if p_jti is null or p_sub is null then
    raise exception 'flow_abruf_beginnen: jti/sub fehlt';
  end if;
  v_gruppe := case when p_aud in ('erp-lohnabrechnung-ablage', 'erp-saetze') then 'ablage' else 'abruf' end;
  v_limit := case when v_gruppe = 'ablage' then 30 else 10 end;

  -- Gleichzeitige Aufrufe derselben Gruppe nacheinander (Zählen + Eintragen atomar).
  perform pg_advisory_xact_lock(hashtextextended('flow_abruf|' || v_gruppe, 0));

  if exists (select 1 from public.flow_abrufe where jti = p_jti and status not in ('wiederholt', 'zu_viele')) then
    insert into public.flow_abrufe (jti, aud, gruppe, sub, jahr, monat, angefragt, status, grund, ausweis_iat, ausweis_exp, abgeschlossen_at)
    values (p_jti, p_aud, v_gruppe, p_sub, p_jahr, p_monat, p_angefragt, 'wiederholt', 'Ausweis schon verwendet (jti)', p_iat, p_exp, now());
    return jsonb_build_object('status', 'wiederholt');
  end if;

  select count(*), min(empfangen_at) into v_n, v_aeltester
    from public.flow_abrufe
   where gruppe = v_gruppe and status not in ('wiederholt', 'zu_viele')
     and empfangen_at > now() - interval '60 seconds';
  if v_n >= v_limit then
    insert into public.flow_abrufe (jti, aud, gruppe, sub, jahr, monat, angefragt, status, grund, ausweis_iat, ausweis_exp, abgeschlossen_at)
    values (p_jti, p_aud, v_gruppe, p_sub, p_jahr, p_monat, p_angefragt, 'zu_viele',
            'Höchstzahl ' || v_limit || ' je Minute erreicht', p_iat, p_exp, now());
    return jsonb_build_object('status', 'zu_viele', 'limit', v_limit,
      'retry_after', greatest(1, ceil(extract(epoch from (v_aeltester + interval '60 seconds' - now()))))::integer);
  end if;

  begin
    insert into public.flow_abrufe (jti, aud, gruppe, sub, jahr, monat, angefragt, status, ausweis_iat, ausweis_exp)
    values (p_jti, p_aud, v_gruppe, p_sub, p_jahr, p_monat, p_angefragt, 'angenommen', p_iat, p_exp)
    returning id into v_id;
  exception when unique_violation then
    -- Gleichzeitig derselbe jti über eine andere Gruppe (andere Sperre): einmal reicht.
    return jsonb_build_object('status', 'wiederholt');
  end;
  return jsonb_build_object('status', 'ok', 'id', v_id);
end;
$$;
revoke all on function public.flow_abruf_beginnen(uuid, text, uuid, integer, integer, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.flow_abruf_beginnen(uuid, text, uuid, integer, integer, integer, timestamptz, timestamptz) to service_role;
