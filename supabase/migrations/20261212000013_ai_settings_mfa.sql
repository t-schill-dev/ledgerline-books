-- Follow-up for ai_settings (20261212000008), which is applied after the two-step
-- migration (20261212000002) and the roles migration (20261212000003):
-- 1. Add the same restrictive mfa_required rule the other tables have, so a password-only
--    session cannot read or change the Claude switch and cap.
-- 2. Only the owner may change the switch and monthly cap. Assistants can still read them
--    (the worker reads the cap with the caller's token) because reach comes from my_business_ids().
-- Guarded and idempotent: safe to run twice.
do $$
begin
  if to_regclass('public.ai_settings') is null then return; end if;

  drop policy if exists ai_settings_own on public.ai_settings;
  drop policy if exists ai_settings_read on public.ai_settings;
  drop policy if exists ai_settings_owner_write on public.ai_settings;
  create policy ai_settings_read on public.ai_settings for select
    using (business_id in (select public.my_business_ids()));
  create policy ai_settings_owner_write on public.ai_settings for all
    using (public.i_own_business(business_id))
    with check (public.i_own_business(business_id));

  if to_regprocedure('public.mfa_satisfied()') is not null and not exists (
       select 1 from pg_policies where schemaname = 'public' and tablename = 'ai_settings' and policyname = 'mfa_required') then
    create policy mfa_required on public.ai_settings as restrictive for all to authenticated
      using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()));
  end if;
end $$;
