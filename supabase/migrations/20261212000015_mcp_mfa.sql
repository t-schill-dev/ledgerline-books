-- Follow-up for mcp_tokens (20261212000010), which is created after the two-step migration
-- (20261212000002) built its list of tables:
-- add the same restrictive mfa_required rule the other tables have, so a password-only session
-- cannot see or revoke claude.ai connections. The connector itself uses the service role, which
-- this rule does not apply to.
-- Guarded and idempotent: safe to run twice.
do $$
begin
  if to_regclass('public.mcp_tokens') is null then return; end if;
  if to_regprocedure('public.mfa_satisfied()') is null then return; end if;
  if not exists (
       select 1 from pg_policies
        where schemaname = 'public' and tablename = 'mcp_tokens' and policyname = 'mfa_required') then
    create policy mfa_required on public.mcp_tokens as restrictive for all to authenticated
      using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()));
  end if;
end $$;
