-- Two users each see only their own business data; closed periods and hard deletes are blocked.
grant execute on all functions in schema public to authenticated;
insert into auth.users (id) values ('11111111-1111-1111-1111-111111111111'), ('22222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'User One LLC'),
  ('aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'User Two LLC');
insert into public.accounts (id, business_id, name, type) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Checking', 'checking'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', 'Checking', 'checking');
insert into public.transactions (business_id, account_id, txn_date, amount, description_raw) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-03-01', -10, 'one'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', '2026-03-01', -20, 'two');

set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  assert (select count(*) from public.businesses) = 1, 'user one should see one business';
  assert (select count(*) from public.transactions) = 1, 'user one should see one transaction';
  assert (select description_raw from public.transactions) = 'one', 'user one sees own transaction';
  assert (select count(*) from public.categories where is_system) = 41, 'system categories visible';
  assert (select count(*) from public.tax_parameters) > 40, 'tax parameters visible';
end $$;
-- inserting into someone else's business must fail
do $$ begin
  begin
    insert into public.transactions (business_id, account_id, txn_date, amount)
      values ('aaaaaaaa-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', '2026-03-02', -5);
    raise exception 'RLS did not block a foreign insert';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- closed period
update public.businesses set books_closed_through = '2026-03-31' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin
  begin
    update public.transactions set memo = 'x' where description_raw = 'one';
    raise exception 'closed period not enforced';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
end $$;
-- hard delete blocked
do $$ begin
  begin
    delete from public.transactions where description_raw = 'two';
    raise exception 'hard delete not blocked';
  exception when raise_exception then
    if sqlerrm not like 'Transactions are kept%' then raise; end if;
  end;
end $$;
do $$ begin
  assert (select count(*) from public.audit_log where table_name = 'transactions') = 2, 'audit rows written';
end $$;
select 'RLS tests passed' as result;

-- backup history: readable when signed in, never writable from the app
insert into public.backups (kind, status, file_name) values ('weekly', 'success', 'db-2026-11-01.dump');
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  assert (select count(*) from public.backups) = 1, 'backup history visible';
  begin
    insert into public.backups (kind, status) values ('manual', 'success');
    raise exception 'app could write a backup row';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- not signed in: no access to any table
set role anon;
do $$ begin
  begin
    perform count(*) from public.transactions;
    raise exception 'anon could read transactions';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
