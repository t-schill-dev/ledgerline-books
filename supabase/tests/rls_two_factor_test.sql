-- Two-factor sign-in: recovery codes and the "code required" lock.
-- Users 3 and 4 are used only here. User 3 turns on an authenticator; user 4 never does.
insert into auth.users (id) values
  ('33333333-3333-3333-3333-333333333333'), ('44444444-4444-4444-4444-444444444444');
insert into public.businesses (id, owner_id, legal_name) values
  ('aaaaaaaa-0000-0000-0000-000000000003', '33333333-3333-3333-3333-333333333333', 'User Three LLC'),
  ('aaaaaaaa-0000-0000-0000-000000000004', '44444444-4444-4444-4444-444444444444', 'User Four LLC');
insert into public.accounts (id, business_id, name, type) values
  ('bbbbbbbb-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000003', 'Checking', 'checking');

create temp table codes (n int, code text);
grant all on codes to authenticated;

-- ---- no authenticator yet: everything works with a password-only session
set role authenticated;
set request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
set request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","aal":"aal1"}';
do $$ begin
  assert (select count(*) from public.accounts) = 1, 'no authenticator: data visible at aal1';
  assert public.recovery_codes_left() = 0, 'no codes yet';
end $$;
-- codes can be made, and come back once
do $$
declare c text[];
begin
  c := public.generate_recovery_codes();
  assert array_length(c, 1) = 8, 'eight codes';
  assert (select count(distinct x) from unnest(c) x) = 8, 'codes are different';
  assert c[1] ~ '^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$', 'code format';
  insert into codes select i, c[i] from generate_series(1, 8) i;
  assert public.recovery_codes_left() = 8, 'eight unused';
end $$;
-- the table itself is closed to the app
do $$ begin
  begin perform count(*) from public.recovery_codes; raise exception 'table readable';
  exception when insufficient_privilege then null; end;
  begin insert into public.recovery_codes (user_id, code_hash) values (auth.uid(), 'x'); raise exception 'table writable';
  exception when insufficient_privilege then null; end;
  begin update public.recovery_codes set used_at = null; raise exception 'table updatable';
  exception when insufficient_privilege then null; end;
  begin delete from public.recovery_codes; raise exception 'table deletable';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- hashes only: no plain code is stored anywhere in the table
do $$ begin
  assert (select count(*) from public.recovery_codes where user_id = '33333333-3333-3333-3333-333333333333') = 8, 'eight rows';
  assert (select count(*) from public.recovery_codes r join codes c on r.code_hash = c.code) = 0, 'no plain codes stored';
  assert (select count(*) from public.recovery_codes where code_hash !~ '^[0-9a-f]{64}$') = 0, 'sha-256 hex hashes';
end $$;

-- ---- another user can't see, spend or reset these codes
set role authenticated;
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"sub":"44444444-4444-4444-4444-444444444444","aal":"aal1"}';
do $$
declare stolen text;
begin
  assert public.recovery_codes_left() = 0, 'other user has no codes';
  select code into stolen from codes where n = 1;
  assert public.use_recovery_code(stolen) = false, 'other user cannot spend someone else''s code';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.recovery_codes where user_id = '33333333-3333-3333-3333-333333333333' and used_at is null) = 8, 'codes untouched';
end $$;
-- signed out: the functions refuse
set role anon;
do $$ begin
  begin perform public.use_recovery_code('0000-0000-0000-0000'); raise exception 'anon spent a code';
  exception when insufficient_privilege then null; end;
  begin perform public.generate_recovery_codes(); raise exception 'anon made codes';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- ---- user 3 turns on an authenticator
insert into auth.mfa_factors (id, user_id, status) values
  ('f0f0f0f0-0000-0000-0000-000000000003', '33333333-3333-3333-3333-333333333333', 'verified');
-- user 4 has only a half-finished (unverified) setup, which doesn't count
insert into auth.mfa_factors (user_id, status) values ('44444444-4444-4444-4444-444444444444', 'unverified');

-- password-only session: sees and changes nothing
set role authenticated;
set request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
set request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","aal":"aal1"}';
do $$ begin
  assert (select count(*) from public.businesses) = 0, 'aal1 with authenticator: businesses hidden';
  assert (select count(*) from public.accounts) = 0, 'aal1 with authenticator: accounts hidden';
  assert (select count(*) from public.profiles) = 0, 'aal1 with authenticator: profile hidden';
  assert (select count(*) from public.categories) = 0, 'aal1 with authenticator: categories hidden';
  begin
    insert into public.accounts (business_id, name, type)
      values ('aaaaaaaa-0000-0000-0000-000000000003', 'Sneaky', 'checking');
    raise exception 'aal1 session wrote data';
  exception when insufficient_privilege then null; end;
  update public.accounts set name = 'Hacked';
  assert public.recovery_codes_left() = 0, 'aal1 cannot count codes';
  begin perform public.generate_recovery_codes(); raise exception 'aal1 made new codes';
  exception when raise_exception then
    if sqlerrm not like 'Enter your authenticator code%' then raise; end if; end;
  begin perform public.clear_recovery_codes(); raise exception 'aal1 cleared codes';
  exception when raise_exception then
    if sqlerrm not like 'Enter your authenticator code%' then raise; end if; end;
end $$;
-- the same session after the code check
set request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","aal":"aal2"}';
do $$ begin
  assert (select count(*) from public.businesses) = 1, 'aal2: business visible';
  assert (select count(*) from public.accounts) = 1, 'aal2: accounts visible';
  assert (select name from public.accounts) = 'Checking', 'aal2 view unchanged by the aal1 attempt';
  assert public.recovery_codes_left() = 8, 'aal2 sees eight codes';
end $$;
reset role;
-- user 4 (unverified factor only) is not locked out
set role authenticated;
set request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
set request.jwt.claims = '{"sub":"44444444-4444-4444-4444-444444444444","aal":"aal1"}';
do $$ begin
  assert (select count(*) from public.businesses) = 1, 'unverified factor does not lock the login';
end $$;
reset role;

-- ---- a lost authenticator: a recovery code turns it off
set role authenticated;
set request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
set request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","aal":"aal1"}';
do $$
declare c text;
begin
  assert public.use_recovery_code('0000-0000-0000-0000') = false, 'wrong code refused';
  assert public.use_recovery_code('') = false, 'empty code refused';
  select code into c from codes where n = 3;
  -- case and dashes don't matter
  assert public.use_recovery_code(upper(replace(c, '-', ' '))) = true, 'right code accepted';
  assert public.use_recovery_code(c) = false, 'a code works only once';
end $$;
-- back in with password only; the data is reachable again and the other codes are gone
do $$ begin
  assert (select count(*) from public.accounts) = 1, 'after recovery: data visible at aal1';
  assert public.recovery_codes_left() = 0, 'after recovery: other codes deleted';
end $$;
reset role;
do $$ begin
  assert (select count(*) from auth.mfa_factors where user_id = '33333333-3333-3333-3333-333333333333') = 0, 'authenticator removed';
  assert (select count(*) from auth.mfa_factors where user_id = '44444444-4444-4444-4444-444444444444') = 1, 'other user''s factor untouched';
  assert (select count(*) from public.recovery_codes where user_id = '33333333-3333-3333-3333-333333333333' and used_at is not null) = 1, 'spent code kept as a record';
  -- the unused codes can no longer be spent
  assert (select count(*) from public.recovery_codes where user_id = '33333333-3333-3333-3333-333333333333' and used_at is null) = 0, 'unused codes deleted';
end $$;

-- ---- files bucket follows the same rule
insert into auth.mfa_factors (user_id, status) values ('33333333-3333-3333-3333-333333333333', 'verified');
grant select on storage.objects to authenticated;
insert into storage.objects (bucket_id, name) values ('files', 'aaaaaaaa-0000-0000-0000-000000000003/receipt.pdf');
set role authenticated;
set request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
set request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","aal":"aal1"}';
do $$ begin
  assert (select count(*) from storage.objects where bucket_id = 'files') = 0, 'aal1: files hidden';
end $$;
set request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","aal":"aal2"}';
do $$ begin
  assert (select count(*) from storage.objects where bucket_id = 'files') = 1, 'aal2: files visible';
end $$;
reset role;
reset request.jwt.claims;
select 'Two-factor tests passed' as result;
