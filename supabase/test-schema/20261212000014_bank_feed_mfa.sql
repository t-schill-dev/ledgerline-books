-- Generated from supabase/migrations/20261212000014_bank_feed_mfa.sql for schema "test". Do not edit.
-- Follow-up for bank_connection_secrets (20261212000009), which is created after the two-step
-- migration (20261212000002) built its list of tables:
-- add the same restrictive mfa_required rule the other tables have. App roles already have no
-- grant on this table (only the worker's service role reads it), so this is defense in depth.
-- Guarded and idempotent: safe to run twice.
do $$
begin
  if to_regclass('test.bank_connection_secrets') is null then return; end if;
  if to_regprocedure('test.mfa_satisfied()') is null then return; end if;
  if not exists (
       select 1 from pg_policies
        where schemaname = 'test' and tablename = 'bank_connection_secrets' and policyname = 'mfa_required') then
    create policy mfa_required on test.bank_connection_secrets as restrictive for all to authenticated
      using ((select test.mfa_satisfied())) with check ((select test.mfa_satisfied()));
  end if;
end $$;
