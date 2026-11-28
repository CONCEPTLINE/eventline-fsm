-- 395: get_stempel_reminder_candidates nur für den Server (Service-Rolle).
-- Migration 071 hat nur PUBLIC entzogen; Supabase gibt anon/authenticated
-- aber eigene Rechte. Dadurch konnte jeder ohne Login offene Stempel mit
-- Personen-ID und Auftragstitel abfragen (Bestandsaufnahme 28.11.2026).
-- Einziger Aufrufer: /api/cron/stempel-reminder mit createAdminClient().
-- Idempotent.
revoke execute on function public.get_stempel_reminder_candidates(timestamptz) from public, anon, authenticated;
grant execute on function public.get_stempel_reminder_candidates(timestamptz) to service_role;
