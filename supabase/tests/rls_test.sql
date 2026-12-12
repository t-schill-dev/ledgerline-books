-- Two users each see only their own business data; closed periods and hard deletes are blocked.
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
  assert (select count(*) from public.categories where is_system and is_default) = 41, 'recommended categories visible';
  assert (select count(*) from public.categories where is_system and not is_default) = 30, 'catalogue visible';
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

-- category choices: each business sets its own, only for system categories
insert into public.categories (id, business_id, name, kind) values
  ('cccccccc-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', 'Two custom', 'expense');
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  insert into public.category_preferences (business_id, category_id, enabled, name)
    select 'aaaaaaaa-0000-0000-0000-000000000001', id, true, 'Ads online' from public.categories where code = 'online_ads';
  assert (select count(*) from public.category_preferences) = 1, 'own preference saved';
  insert into public.categories (business_id, parent_id, name, kind, schedule_c_line)
    select 'aaaaaaaa-0000-0000-0000-000000000001', id, 'Drone parts', 'expense', '22' from public.categories where code = 'supplies';
  assert (select count(*) from public.categories where name = 'Drone parts') = 1, 'custom category added';
  update public.categories set name = 'Hacked' where code = 'supplies';
  assert (select name from public.categories where code = 'supplies') = 'Supplies', 'system category unchanged';
  begin
    insert into public.category_preferences (business_id, category_id, enabled)
      select 'aaaaaaaa-0000-0000-0000-000000000002', id, false from public.categories where code = 'meals';
    raise exception 'preference saved for another business';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.category_preferences (business_id, category_id, enabled)
      select 'aaaaaaaa-0000-0000-0000-000000000001', id, false from public.categories where name = 'Drone parts';
    raise exception 'preference saved for a custom category';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.categories (business_id, name, kind, deductible_pct)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'Too much', 'expense', 150);
    raise exception 'deductible share over 100 accepted';
  exception when check_violation then null;
  end;
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.category_preferences) = 0, 'other business preferences hidden';
  assert (select count(*) from public.categories where name = 'Drone parts') = 0, 'other business custom category hidden';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.audit_log where table_name = 'category_preferences') = 1, 'preference audited';
end $$;
select 'Category tests passed' as result;

-- client error log: own business only, owner reads, no edits
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
insert into public.client_errors (business_id, source, message, fingerprint)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'window_error', 'x is not a function', 'f1');
do $$ begin
  assert (select count(*) from public.client_errors) = 1, 'owner reads own errors';
  assert (select user_id from public.client_errors) = '11111111-1111-1111-1111-111111111111', 'user id defaults to the caller';
  begin
    insert into public.client_errors (business_id, source, message, fingerprint)
      values ('aaaaaaaa-0000-0000-0000-000000000002', 'angular', 'other business', 'f2');
    raise exception 'error logged for another business';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.client_errors (business_id, user_id, source, message, fingerprint)
      values ('aaaaaaaa-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'angular', 'as someone else', 'f3');
    raise exception 'error logged as another user';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.client_errors (business_id, source, message, fingerprint)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'angular', repeat('x', 501), 'f4');
    raise exception 'oversized message accepted';
  exception when check_violation then null;
  end;
  begin
    update public.client_errors set message = 'edited';
    raise exception 'app edited an error row';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.client_errors;
    raise exception 'app deleted an error row';
  exception when insufficient_privilege then null;
  end;
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.client_errors) = 0, 'other business cannot read errors';
end $$;
reset role;
set role anon;
do $$ begin
  begin
    perform count(*) from public.client_errors;
    raise exception 'anon can read errors';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'Client error tests passed' as result;
