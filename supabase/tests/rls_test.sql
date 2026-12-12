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
  ('cccccccc-0000-0000-0000-0000000000f2', 'aaaaaaaa-0000-0000-0000-000000000002', 'Two custom', 'expense');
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

-- ---------------------------------------------------------------- split transactions
update public.businesses set books_closed_through = null;
insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw) values
  ('dddddddd-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-06-10', -100.10, 'split me'),
  ('dddddddd-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', '2026-06-10', -50, 'other split');

set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare supplies uuid := (select id from public.categories where code = 'supplies');
        meals uuid := (select id from public.categories where code = 'meals');
begin
  -- lines that add up to the cent: accepted
  set constraints all deferred;
  perform public.set_splits('dddddddd-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('category_id', supplies, 'amount', -60.05, 'business_use_pct', 100),
    jsonb_build_object('category_id', meals, 'amount', -40.05, 'business_use_pct', 50, 'memo', 'lunch')));
  set constraints all immediate;
  assert (select is_split from public.transactions where description_raw = 'split me'), 'marked as split';
  assert (select count(*) from public.transaction_splits) = 2, 'two lines saved';
  assert (select review_status from public.transactions where description_raw = 'split me') = 'reviewed', 'split counts as reviewed';

  -- off by a cent: rejected
  begin
    set constraints all deferred;
    perform public.set_splits('dddddddd-0000-0000-0000-000000000001', jsonb_build_array(
      jsonb_build_object('category_id', supplies, 'amount', -60.05),
      jsonb_build_object('category_id', meals, 'amount', -40.04)));
    set constraints all immediate;
    raise exception 'lines that do not add up were accepted';
  exception when raise_exception then
    if sqlerrm not like 'Split lines add up to%' then raise; end if;
  end;
  -- a single line is not a split
  begin
    set constraints all deferred;
    perform public.set_splits('dddddddd-0000-0000-0000-000000000001', jsonb_build_array(
      jsonb_build_object('category_id', supplies, 'amount', -100.10)));
    raise exception 'one line accepted';
  exception when raise_exception then
    if sqlerrm not like 'A split transaction needs at least two lines%' then raise; end if;
  end;
  -- wrong direction, zero line, foreign category
  begin
    set constraints all deferred;
    perform public.set_splits('dddddddd-0000-0000-0000-000000000001', jsonb_build_array(
      jsonb_build_object('category_id', supplies, 'amount', -200.10),
      jsonb_build_object('category_id', meals, 'amount', 100)));
    raise exception 'line in the wrong direction accepted';
  exception when raise_exception then
    if sqlerrm not like 'Each split line needs%' then raise; end if;
  end;
  begin
    set constraints all deferred;
    perform public.set_splits('dddddddd-0000-0000-0000-000000000001', jsonb_build_array(
      jsonb_build_object('category_id', 'cccccccc-0000-0000-0000-0000000000f2', 'amount', -50.10),
      jsonb_build_object('category_id', meals, 'amount', -50)));
    raise exception 'another business category accepted';
  exception when raise_exception then
    if sqlerrm not like 'That category belongs to another business' then raise; end if;
  end;
  begin
    update public.transaction_splits set business_use_pct = 150;
    raise exception 'business use over 100 accepted';
  exception when check_violation then null;
  end;
  -- the saved split survived all of that
  assert (select sum(amount) from public.transaction_splits) = -100.10, 'split unchanged after rejected edits';
  -- another user's transaction
  begin
    set constraints all deferred;
    perform public.set_splits('dddddddd-0000-0000-0000-000000000002', jsonb_build_array(
      jsonb_build_object('category_id', supplies, 'amount', -25),
      jsonb_build_object('category_id', meals, 'amount', -25)));
    raise exception 'split another business transaction';
  exception when raise_exception then
    if sqlerrm not like 'Transaction not found' then raise; end if;
  end;
end $$;
-- the total is also checked when lines are written directly (checked at commit)
do $$ begin
  begin
    set constraints all immediate;
    update public.transaction_splits set amount = amount - 0.01
      where id = (select id from public.transaction_splits limit 1);
    raise exception 'direct edit that breaks the total accepted';
  exception when raise_exception then
    if sqlerrm not like 'Split lines add up to%' then raise; end if;
  end;
  begin
    set constraints all immediate;
    update public.transactions set amount = -100.11 where description_raw = 'split me';
    raise exception 'amount change that breaks the total accepted';
  exception when raise_exception then
    if sqlerrm not like 'Split lines add up to%' then raise; end if;
  end;
  begin
    set constraints all immediate;
    update public.transactions set is_split = false where description_raw = 'split me';
    raise exception 'unmarking a split with lines accepted';
  exception when raise_exception then
    if sqlerrm not like 'This transaction has split lines%' then raise; end if;
  end;
end $$;
-- marking as split without lines fails at commit
do $$ begin
  begin
    set constraints all deferred;
    update public.transactions set is_split = true where description_raw = 'one';
    set constraints all immediate;
    raise exception 'split without lines accepted';
  exception when raise_exception then
    if sqlerrm not like 'A split transaction needs at least two lines%' then raise; end if;
  end;
end $$;
-- other users do not see the lines
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.transaction_splits) = 0, 'other business splits hidden';
  begin
    insert into public.transaction_splits (transaction_id, category_id, amount)
      values ('dddddddd-0000-0000-0000-000000000001', (select id from public.categories where code = 'meals'), -1);
    raise exception 'wrote a line on another business transaction';
  exception when insufficient_privilege or raise_exception then null;
  end;
end $$;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
-- closed month: lines are locked with the transaction
reset role;
update public.businesses set books_closed_through = '2026-06-30' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    set constraints all deferred;
    perform public.set_splits('dddddddd-0000-0000-0000-000000000001', '[]'::jsonb);
    raise exception 'closed month split removed';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
end $$;
reset role;
update public.businesses set books_closed_through = null where id = 'aaaaaaaa-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  set constraints all deferred;
  perform public.set_splits('dddddddd-0000-0000-0000-000000000001', '[]'::jsonb);
  assert not (select is_split from public.transactions where description_raw = 'split me'), 'split removed';
  assert (select count(*) from public.transaction_splits) = 0, 'lines removed';
end $$;
reset role;
select 'Split tests passed' as result;
