-- Bank feed (Teller): tokens are unreadable and unwritable from the app; one connection per enrollment.
-- Uses business aaaaaaaa-...0001 and its account from rls_test.sql; this file uses its own connection id.
reset role;
delete from public.transactions where external_id = 'txn_a';
insert into public.bank_connections (id, business_id, provider, provider_enrollment_id, institution_name) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'teller', 'enr_one', 'Test Bank');
insert into public.bank_connection_secrets (connection_id, token_enc) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'v1.aaaa.bbbb');
-- the secrets table carries the same restrictive two-step rule as the other tables
do $$ begin
  assert exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'bank_connection_secrets'
                  and policyname = 'mfa_required' and permissive = 'RESTRICTIVE'), 'secrets table has mfa_required';
end $$;
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
set request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal1"}';
do $$ begin
  assert (select count(*) from public.bank_connections) = 1, 'owner sees own connection';
  begin
    perform count(*) from public.bank_connection_secrets;
    raise exception 'app could read bank tokens';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.bank_connection_secrets (connection_id, token_enc)
      values ('eeeeeeee-0000-0000-0000-000000000001', 'x');
    raise exception 'app could write bank tokens';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set role anon;
do $$ begin
  begin
    perform count(*) from public.bank_connection_secrets;
    raise exception 'anon could read bank tokens';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$ begin
  begin
    insert into public.bank_connections (business_id, provider, provider_enrollment_id)
      values ('aaaaaaaa-0000-0000-0000-000000000002', 'teller', 'enr_one');
    raise exception 'duplicate enrollment accepted';
  exception when unique_violation then null;
  end;
  -- bank feed rows are deduplicated by account and external id
  insert into public.transactions (business_id, account_id, txn_date, amount, source, external_id)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-12-01', -5, 'bank_feed', 'txn_a');
  begin
    insert into public.transactions (business_id, account_id, txn_date, amount, source, external_id)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-12-01', -5, 'bank_feed', 'txn_a');
    raise exception 'duplicate bank transaction accepted';
  exception when unique_violation then null;
  end;
end $$;
select 'Bank feed tests passed' as result;
