-- Generated from supabase/migrations/20261212000013_ai_settings_mfa.sql for schema "test". Do not edit.
-- Follow-up for ai_settings (20261212000008), which is applied after the two-step
-- migration (20261212000002) and the roles migration (20261212000003):
-- 1. Add the same restrictive mfa_required rule the other tables have, so a password-only
--    session cannot read or change the Claude switch and cap.
-- 2. Only the owner may change the switch and monthly cap. Assistants can still read them
--    (the worker reads the cap with the caller's token) because reach comes from my_business_ids().
-- Guarded and idempotent: safe to run twice.
do $$
begin
  if to_regclass('test.ai_settings') is null then return; end if;

  drop policy if exists ai_settings_own on test.ai_settings;
  drop policy if exists ai_settings_read on test.ai_settings;
  drop policy if exists ai_settings_owner_write on test.ai_settings;
  create policy ai_settings_read on test.ai_settings for select
    using (business_id in (select test.my_business_ids()));
  create policy ai_settings_owner_write on test.ai_settings for all
    using (test.i_own_business(business_id))
    with check (test.i_own_business(business_id));

  if to_regprocedure('test.mfa_satisfied()') is not null and not exists (
       select 1 from pg_policies where schemaname = 'test' and tablename = 'ai_settings' and policyname = 'mfa_required') then
    create policy mfa_required on test.ai_settings as restrictive for all to authenticated
      using ((select test.mfa_satisfied())) with check ((select test.mfa_satisfied()));
  end if;
end $$;
