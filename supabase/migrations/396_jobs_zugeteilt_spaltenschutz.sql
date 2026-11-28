-- 396: Zugeteilte (ohne auftraege:edit) aendern an jobs nur notizen_intern; nur interne Konten. Sicherheitspruefung 28.11.2026. Idempotent.

-- Zugeteilt: nur aktive interne Konten (bisher ohne is_internal_user)
drop policy if exists jobs_update_assigned on public.jobs;
create policy jobs_update_assigned on public.jobs
  for update to authenticated
  using      ((select public.is_internal_user()) and id = any ((select public.my_assigned_job_ids())::uuid[]))
  with check ((select public.is_internal_user()) and id = any ((select public.my_assigned_job_ids())::uuid[]));

-- Spaltenschutz: wer weder auftraege:edit noch Leitung hat (= nur über «zugeteilt» darf),
-- ändert nur notizen_intern. Server (Service-Role, auth.uid() null) bleibt frei.
create or replace function public.jobs_zugeteilt_spaltenschutz()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  frei constant text[] := array[
    'notizen_intern', 'updated_at',
    'accepted_by_name', 'cancelled_by_name', 'created_by_name', 'invoice_skipped_by_name',
    'invoiced_by_name', 'project_lead_id_name', 'rejected_by_name', 'submitted_by_name'];
begin
  if auth.uid() is null then
    return new;
  end if;
  if public.has_permission('auftraege:edit') or public.is_admin_or_lead() then
    return new;
  end if;
  if (to_jsonb(new) - frei) is distinct from (to_jsonb(old) - frei) then
    raise exception 'Ohne Recht auftraege:edit sind nur die internen Notizen aenderbar'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- «zz_» = läuft als letzter BEFORE-Trigger (nach jobs_updated_at)
drop trigger if exists zz_jobs_zugeteilt_spaltenschutz on public.jobs;
create trigger zz_jobs_zugeteilt_spaltenschutz
  before update on public.jobs
  for each row execute function public.jobs_zugeteilt_spaltenschutz();

