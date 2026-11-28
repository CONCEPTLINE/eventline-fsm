-- 400: Definer-Funktionen schaerfen + time_off-Antrag nur intern. Idempotent.
revoke execute on function public.cleanup_expired_passkey_challenges() from public, anon, authenticated;
grant  execute on function public.cleanup_expired_passkey_challenges() to service_role;

revoke execute on function public.get_tier_price_at(uuid, date) from public, anon, authenticated;
grant  execute on function public.get_tier_price_at(uuid, date) to service_role;

-- anon braucht diese nie (prüfen intern auf Login/Admin, stecken in keiner Policy)
do $$
declare f text;
begin
  foreach f in array array[
    'public.accept_datenschutz(text)',
    'public.get_all_profiles_admin()',
    'public.get_all_time_entries(uuid, timestamptz, timestamptz)',
    'public.get_job_hours_audit(uuid)',
    'public.apply_ticket(uuid, public.ticket_status, text, text, text)',
    'public.cancel_project(uuid, text)',
    'public.get_my_mein_konto_onboarding()',
    'public.profil_ist_portal(uuid)',
    'public.is_portal_role(text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

alter policy "Eigene Ferien anlegen" on public.time_off with check (
  (select public.is_internal_user())
  and user_id = (select auth.uid()) and status = 'beantragt'
  and approved_by is null and approved_at is null and decision_note is null and ende_offen = false
  and arztzeugnis_pfad is null and arztzeugnis_hochgeladen_at is null and arztzeugnis_dateiname is null
  and arztzeugnis_mime is null and arztzeugnis_groesse is null and arztzeugnis_sha256 is null
  and arztzeugnis_an_flow_at is null);
