-- Generated from supabase/migrations/20261212000012_roles_followup.sql for schema "test". Do not edit.
-- Follow-up after the roles, two-step, error and reconciliation migrations are all applied.
-- The two-step migration (20261212000002) lists the tables that exist when it runs.
-- client_errors (20261212000001) is not on that list and reconciliations (20261212000006)
-- is created after it, so a password-only session could still read them. Add the same
-- restrictive rule. Assistant access is unaffected: their reach still comes from
-- my_business_ids() in those tables' own policies.
do $$
declare t text;
begin
  if to_regprocedure('test.mfa_satisfied()') is null then return; end if;
  foreach t in array array['client_errors','reconciliations'] loop
    if to_regclass('test.' || t) is not null and not exists (
         select 1 from pg_policies where schemaname = 'test' and tablename = t and policyname = 'mfa_required') then
      execute format('create policy mfa_required on test.%I as restrictive for all to authenticated using ((select test.mfa_satisfied())) with check ((select test.mfa_satisfied()))', t);
    end if;
  end loop;
end $$;
