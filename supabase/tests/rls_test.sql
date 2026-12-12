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

-- ---------------------------------------------------------------- reconciliation
update public.businesses set books_closed_through = null;
update public.accounts set opening_balance = 1000 where id = 'bbbbbbbb-0000-0000-0000-000000000001';
insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw, status) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-08-02', -100.10, 'rec a', 'posted'),
  ('eeeeeeee-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-08-15', 250.00, 'rec b', 'posted'),
  ('eeeeeeee-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-09-03', -20, 'rec c', 'posted'),
  ('eeeeeeee-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', '2026-08-02', -5, 'rec other', 'posted');

set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare a uuid := 'bbbbbbbb-0000-0000-0000-000000000001';
        t1 uuid := 'eeeeeeee-0000-0000-0000-000000000001';
        t2 uuid := 'eeeeeeee-0000-0000-0000-000000000002';
        t3 uuid := 'eeeeeeee-0000-0000-0000-000000000003';
        rid uuid;
begin
  -- 1000 - 100.10 + 250 = 1149.90; off by a cent is refused
  begin
    perform public.reconcile_account(a, '2026-08-31', 1149.91, array[t1, t2]);
    raise exception 'difference accepted';
  exception when raise_exception then
    if sqlerrm not like 'The difference is%' then raise; end if;
  end;
  begin
    perform public.reconcile_account(a, '2026-08-31', 1129.90, array[t1, t2, t3]);
    raise exception 'transaction after the statement date accepted';
  exception when raise_exception then
    if sqlerrm not like 'Some ticked transactions%' then raise; end if;
  end;
  begin
    perform public.reconcile_account(a, '2026-08-31', 1149.90, array['eeeeeeee-0000-0000-0000-000000000004'::uuid, t1, t2]);
    raise exception 'another business transaction accepted';
  exception when raise_exception then
    if sqlerrm not like 'Some ticked transactions%' then raise; end if;
  end;
  begin
    perform public.reconcile_account(a, '2999-01-31', 1149.90, array[t1, t2]);
    raise exception 'future statement accepted';
  exception when raise_exception then
    if sqlerrm not like 'The statement date is in the future' then raise; end if;
  end;
  assert (select count(*) from public.transactions where status = 'reconciled') = 0, 'nothing reconciled by refused attempts';

  rid := (public.reconcile_account(a, '2026-08-31', 1149.90, array[t1, t2])).id;
  assert (select count(*) from public.transactions where reconciliation_id = rid and status = 'reconciled') = 2, 'two cleared';
  assert (select last_reconciled_date from public.accounts where id = a) = '2026-08-31', 'account date set';
  assert (select cleared_count from public.reconciliations where id = rid) = 2, 'count stored';

  -- reconciled transactions keep amount, date and cannot be deleted; a category or memo can change
  update public.transactions set memo = 'still editable' where id = t1;
  begin
    update public.transactions set amount = -100.11 where id = t1;
    raise exception 'reconciled amount changed';
  exception when raise_exception then
    if sqlerrm not like 'This transaction is reconciled%' then raise; end if;
  end;
  begin
    update public.transactions set deleted_at = now() where id = t2;
    raise exception 'reconciled transaction deleted';
  exception when raise_exception then
    if sqlerrm not like 'This transaction is reconciled%' then raise; end if;
  end;

  -- the next statement builds on the first one, and cannot go backwards
  begin
    perform public.reconcile_account(a, '2026-08-31', 1129.90, array[t3]);
    raise exception 'same statement date accepted';
  exception when raise_exception then
    if sqlerrm not like 'This account is already reconciled through%' then raise; end if;
  end;
  perform public.reconcile_account(a, '2026-09-30', 1129.90, array[t3]);
  -- only the latest can be undone
  begin
    perform public.undo_reconciliation(rid);
    raise exception 'older reconciliation undone';
  exception when raise_exception then
    if sqlerrm not like 'Only the latest%' then raise; end if;
  end;
  perform public.undo_reconciliation((select id from public.reconciliations where statement_date = '2026-09-30'));
  assert (select status from public.transactions where id = t3) = 'posted', 'undone transaction posted again';
  assert (select last_reconciled_date from public.accounts where id = a) = '2026-08-31', 'account date steps back';
  assert (select count(*) from public.reconciliations where undone_at is not null) = 1, 'undo recorded';
  begin
    perform public.undo_reconciliation((select id from public.reconciliations where statement_date = '2026-09-30'));
    raise exception 'undone twice';
  exception when raise_exception then
    if sqlerrm not like 'This reconciliation was already undone' then raise; end if;
  end;
  perform public.undo_reconciliation(rid);
  assert (select last_reconciled_date from public.accounts where id = a) is null, 'account date cleared';
  update public.transactions set amount = -100.11 where id = t1;
  update public.transactions set amount = -100.10 where id = t1;
  -- records cannot be written directly
  begin
    insert into public.reconciliations (business_id, account_id, statement_date, statement_ending_balance, cleared_count)
      values ('aaaaaaaa-0000-0000-0000-000000000001', a, '2026-01-31', 0, 0);
    raise exception 'wrote a reconciliation directly';
  exception when insufficient_privilege then null;
  end;
end $$;
-- other users see nothing and cannot reconcile someone else's account
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.reconciliations) = 0, 'other business reconciliations hidden';
  begin
    perform public.reconcile_account('bbbbbbbb-0000-0000-0000-000000000001', '2026-08-31', 1149.90,
      array['eeeeeeee-0000-0000-0000-000000000001'::uuid, 'eeeeeeee-0000-0000-0000-000000000002'::uuid]);
    raise exception 'reconciled another business account';
  exception when raise_exception then
    if sqlerrm not like 'Account not found' then raise; end if;
  end;
end $$;
reset role;
-- a closed month blocks reconciling and undoing its transactions (existing lock)
update public.businesses set books_closed_through = '2026-08-31' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.reconcile_account('bbbbbbbb-0000-0000-0000-000000000001', '2026-08-31', 1149.90,
      array['eeeeeeee-0000-0000-0000-000000000001'::uuid, 'eeeeeeee-0000-0000-0000-000000000002'::uuid]);
    raise exception 'reconciled a closed month';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
end $$;
reset role;
update public.businesses set books_closed_through = null where id = 'aaaaaaaa-0000-0000-0000-000000000001';
set role anon;
do $$ begin
  begin
    perform public.reconcile_account('bbbbbbbb-0000-0000-0000-000000000001', '2026-08-31', 0, '{}');
    raise exception 'anon could reconcile';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'Reconciliation tests passed' as result;
