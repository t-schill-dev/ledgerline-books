-- Generated from supabase/migrations/20261212000010_mcp_tokens.sql for schema "test". Do not edit.
-- claude.ai connector: access tokens. Only a hash is stored. The owner can see and revoke their own
-- connections; nothing else about a token can be changed from the app. The AI worker creates and
-- checks tokens with the service role.

create table test.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references test.businesses(id) on delete cascade,
  user_id uuid not null references test.profiles(id) on delete cascade,
  -- SHA-256 of the token. The token itself is shown to Claude once and never stored.
  token_hash text not null unique,
  -- SHA-256 of the one-time sign-in code used to get this token, so a code works only once.
  code_hash text not null unique,
  scope text not null check (scope in ('read', 'read_write')),
  client_name text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index mcp_tokens_business_idx on test.mcp_tokens (business_id);

alter table test.mcp_tokens enable row level security;
create policy mcp_tokens_read on test.mcp_tokens for select
  using (business_id in (select test.my_business_ids()));
create policy mcp_tokens_revoke on test.mcp_tokens for update
  using (business_id in (select test.my_business_ids()))
  with check (business_id in (select test.my_business_ids()));

revoke all on test.mcp_tokens from public, anon, authenticated;
grant select on test.mcp_tokens to authenticated;
-- Revoking is the only change the app can make.
grant update (revoked_at) on test.mcp_tokens to authenticated;

do $$ begin
  if exists (select from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on test.mcp_tokens to service_role;
  end if;
end $$;
