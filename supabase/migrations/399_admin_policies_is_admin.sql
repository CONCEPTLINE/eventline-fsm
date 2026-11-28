-- 399: Admin-Policies auf is_admin() (prueft is_active). Idempotent.
do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select tablename, policyname, cmd from pg_policies
    where schemaname = 'public'
      and length(coalesce(qual, with_check)) < 200
      and coalesce(qual, with_check) ~ '^(\(\( SELECT profiles(_1)?\.role\s+FROM profiles( profiles_1)?\s+WHERE \(profiles(_1)?\.id = \( SELECT auth\.uid\(\) AS uid\)\)\) = ''admin''::text\)|\(EXISTS \( SELECT 1\s+FROM profiles\s+WHERE \(\(profiles\.id = \( SELECT auth\.uid\(\) AS uid\)\) AND \(profiles\.role = ''admin''::text\)\)\)\))$'
  loop
    if r.cmd = 'INSERT' then
      execute format('alter policy %I on public.%I with check ((select public.is_admin()))', r.policyname, r.tablename);
    else
      execute format('alter policy %I on public.%I using ((select public.is_admin()))', r.policyname, r.tablename);
    end if;
    n := n + 1;
  end loop;
  raise notice 'Admin-Policies auf is_admin() umgestellt: %', n;   -- erster Lauf: 20
end $$;
