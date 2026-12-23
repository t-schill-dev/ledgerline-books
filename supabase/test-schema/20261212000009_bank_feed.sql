-- Generated from supabase/migrations/20261212000009_bank_feed.sql for schema "test". Do not edit.
-- Bank feed (Teller). Access tokens are stored encrypted by the AI worker, in a table the
-- browser cannot read: row-level security is on and no policy or grant exists for the app roles.
-- Only the worker, using the service role, reads and writes it.

create table test.bank_connection_secrets (
  connection_id uuid primary key references test.bank_connections(id) on delete cascade,
  -- AES-256-GCM ciphertext, "v1.<iv>.<ciphertext>". The key lives in Cloudflare, never here.
  token_enc text not null,
  updated_at timestamptz not null default now()
);
alter table test.bank_connection_secrets enable row level security;
revoke all on test.bank_connection_secrets from public, anon, authenticated;

do $$ begin
  if exists (select from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on test.bank_connection_secrets to service_role;
  end if;
end $$;

-- One connection per bank enrollment, so a webhook finds exactly one.
create unique index bank_connections_enrollment_uq
  on test.bank_connections (provider, provider_enrollment_id)
  where provider_enrollment_id is not null;
