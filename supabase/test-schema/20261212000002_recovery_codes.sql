-- Generated from supabase/migrations/20261212000002_recovery_codes.sql for schema "test". Do not edit.
-- Two-factor sign-in: recovery codes, and the database side of "a code is required".
--
-- The authenticator app itself is Supabase Auth MFA (nothing to create here). This file adds:
--   1. recovery_codes: 8 single-use codes per login, stored only as salted hashes.
--   2. generate_recovery_codes(), recovery_codes_left(), clear_recovery_codes(),
--      use_recovery_code(): the only way the app touches that table.
--   3. mfa_satisfied() and a restrictive policy on every data table, so a session that
--      signed in with a password only (aal1) reads and writes nothing once an
--      authenticator is set up. The app's route guard is a convenience; this is the lock.
--
-- How a recovery code gets a user back in: Supabase Auth cannot start a code-verified
-- session without the authenticator, so use_recovery_code() turns the authenticator OFF
-- for that login (deletes its verified factors) and throws away the remaining codes.
-- The user is then signed in with password only and is asked to set up 2FA again.

create table test.recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index recovery_codes_user_idx on test.recovery_codes (user_id);

-- Hashes are never readable or writable through the API: no policy, no grant.
alter table test.recovery_codes enable row level security;
revoke all on test.recovery_codes from anon, authenticated;

-- ---------------------------------------------------------------- helpers

-- True when this request may touch data: the login has no verified authenticator, or the
-- session has passed the authenticator check (aal2).
create or replace function test.mfa_satisfied() returns boolean
language sql stable security definer set search_path = test as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
         where f.user_id = auth.uid() and f.status = 'verified'
      )
$$;
revoke execute on function test.mfa_satisfied() from public, anon;
grant execute on function test.mfa_satisfied() to authenticated;

create or replace function test.recovery_code_hash(uid uuid, code text) returns text
language sql immutable set search_path = test as $$
  select encode(sha256(convert_to(uid::text || ':' || lower(regexp_replace(code, '[^0-9a-fA-F]', '', 'g')), 'UTF8')), 'hex')
$$;
revoke execute on function test.recovery_code_hash(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- the four functions

-- Makes 8 new codes (replacing any old ones) and returns them once. Only the hashes are
-- kept. With an authenticator set up, this needs a session that passed the code check.
create or replace function test.generate_recovery_codes() returns text[]
language plpgsql security definer set search_path = test as $$
declare
  uid uuid := auth.uid();
  codes text[] := '{}';
  raw text;
  code text;
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if not test.mfa_satisfied() then raise exception 'Enter your authenticator code first'; end if;
  delete from test.recovery_codes where user_id = uid;
  for i in 1..8 loop
    -- 16 hex characters (64 random bits) from the first 8 characters of two random UUIDs;
    -- those characters carry no fixed version or variant digits.
    raw := substr(gen_random_uuid()::text, 1, 8) || substr(gen_random_uuid()::text, 1, 8);
    code := substr(raw, 1, 4) || '-' || substr(raw, 5, 4) || '-' || substr(raw, 9, 4) || '-' || substr(raw, 13, 4);
    codes := codes || code;
    insert into test.recovery_codes (user_id, code_hash)
    values (uid, test.recovery_code_hash(uid, code));
  end loop;
  return codes;
end $$;

-- How many unused codes the signed-in user has.
create or replace function test.recovery_codes_left() returns integer
language sql stable security definer set search_path = test as $$
  select count(*)::integer from test.recovery_codes
   where user_id = auth.uid() and used_at is null and test.mfa_satisfied()
$$;

-- Removes the signed-in user's codes (used when the authenticator is turned off on purpose).
create or replace function test.clear_recovery_codes() returns void
language plpgsql security definer set search_path = test as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not test.mfa_satisfied() then raise exception 'Enter your authenticator code first'; end if;
  delete from test.recovery_codes where user_id = auth.uid();
end $$;

-- Spends one recovery code. A right code turns the authenticator off for this login and
-- deletes the other codes; a wrong or used code changes nothing. Works from a session that
-- has only passed the password check, because that is exactly who needs it.
create or replace function test.use_recovery_code(code text) returns boolean
language plpgsql security definer set search_path = test as $$
declare
  uid uuid := auth.uid();
  hit uuid;
begin
  if uid is null then raise exception 'Sign in first'; end if;
  update test.recovery_codes
     set used_at = now()
   where id = (
     select id from test.recovery_codes
      where user_id = uid and used_at is null
        and code_hash = test.recovery_code_hash(uid, code)
      limit 1
      for update)
  returning id into hit;
  if hit is null then return false; end if;
  delete from test.recovery_codes where user_id = uid and used_at is null;
  delete from auth.mfa_factors where user_id = uid;
  return true;
end $$;

revoke execute on function
  test.generate_recovery_codes(), test.recovery_codes_left(),
  test.clear_recovery_codes(), test.use_recovery_code(text)
from public, anon;
grant execute on function
  test.generate_recovery_codes(), test.recovery_codes_left(),
  test.clear_recovery_codes(), test.use_recovery_code(text)
to authenticated;

-- ---------------------------------------------------------------- the lock

-- A restrictive policy is ANDed with every other policy, so the existing owner rules stay
-- as they are and a password-only session simply matches nothing.
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','businesses','bank_connections','accounts','files','payees','import_batches',
    'categorization_rules','transactions','mileage_logs','tax_estimates','estimated_payments',
    'period_closes','ai_interactions','categories','transaction_splits','transaction_files',
    'category_preferences','audit_log','business_members','business_invites']
  loop
    if to_regclass('test.' || t) is not null then
      execute format('create policy mfa_required on test.%I as restrictive for all to authenticated using ((select test.mfa_satisfied())) with check ((select test.mfa_satisfied()))', t);
    end if;
  end loop;
end $$;

-- Receipts and statements: the same rule for the private "files" bucket.
create policy files_bucket_mfa_test on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'files' or (select test.mfa_satisfied()))
  with check (bucket_id <> 'files' or (select test.mfa_satisfied()));
