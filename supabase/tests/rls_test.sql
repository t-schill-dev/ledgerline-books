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

-- Tax figures: corrected 2026 values are present and signed-in users cannot change them.
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  assert (select value from public.tax_parameters where tax_year = 2026 and code = 'BRACKET_24_TOP' and filing_status = 'hoh') = 201750, 'head of household 24% bracket top';
  assert (select value from public.tax_parameters where tax_year = 2026 and code = 'BRACKET_35_TOP' and filing_status = 'mfs') = 384350, 'separate filers have their own 35% bracket top';
  assert (select value from public.tax_parameters where tax_year = 2026 and code = 'SAFE_HARBOR_PRIOR_PCT_HIGH') = 1.1, 'safe harbor 110% rule';
  assert (select value from public.tax_parameters where tax_year = 2026 and code = 'SAFE_HARBOR_MIN_OWED') = 1000, 'safe harbor under $1,000 rule';
  assert (select count(*) from public.tax_parameters where tax_year = 2026 and (code like 'BRACKET%' or code like 'SAFE_HARBOR%' or code in ('SS_WAGE_BASE','STD_DEDUCTION','QBI_THRESHOLD','MILEAGE_RATE','FORM_1099_NEC_THRESHOLD') or code like 'EST_TAX_DUE%') and (source_url is null or source_url not like 'https://%')) = 0, 'estimate figures have a source link';
  begin
    update public.tax_parameters set value = 1 where code = 'SS_WAGE_BASE';
    raise exception 'tax figure changed by a signed-in user';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'Tax parameter tests passed' as result;

-- ---------------------------------------------------------------- closing the books
update public.businesses set books_closed_through = null where id = 'aaaaaaaa-0000-0000-0000-000000000001';
delete from public.period_closes;
-- the Mar 1 transaction is still waiting for review
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2026-03-15');
    raise exception 'mid-month close accepted';
  exception when raise_exception then
    if sqlerrm not like 'Pick the last day%' then raise; end if;
  end;
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2999-01-31');
    raise exception 'future close accepted';
  exception when raise_exception then
    if sqlerrm not like 'That month has not ended%' then raise; end if;
  end;
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2026-03-31');
    raise exception 'close with unreviewed transactions accepted';
  exception when raise_exception then
    if sqlerrm not like '% still need review' then raise; end if;
  end;
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000002', '2026-03-31');
    raise exception 'closed another owner business';
  exception when raise_exception then
    if sqlerrm not like 'Business not found%' then raise; end if;
  end;
end $$;
reset role;
update public.transactions set review_status = 'reviewed' where business_id = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into public.transactions (business_id, account_id, txn_date, amount, description_raw, review_status) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-04-05', -7, 'april', 'reviewed');

set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2026-03-31');
  assert (select books_closed_through from public.businesses) = '2026-03-31', 'march closed';
  assert (select count(*) from public.period_closes) = 1, 'close recorded';
  assert (select closed_by from public.period_closes) = '11111111-1111-1111-1111-111111111111', 'closer recorded';
  begin
    update public.transactions set memo = 'x' where description_raw = 'one';
    raise exception 'closed month still editable';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
  update public.transactions set memo = 'ok' where description_raw = 'april';
  -- months close in order
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2026-05-31');
    raise exception 'skipped a month';
  exception when raise_exception then
    if sqlerrm not like 'Close the months in order%' then raise; end if;
  end;
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2026-03-31');
    raise exception 'closed the same month twice';
  exception when raise_exception then
    if sqlerrm not like 'Books are already closed%' then raise; end if;
  end;
  perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2026-04-30');
  assert (select books_closed_through from public.businesses) = '2026-04-30', 'april closed';
  -- no way around the functions
  begin
    update public.businesses set books_closed_through = null;
    raise exception 'closed date edited directly';
  exception when raise_exception then
    if sqlerrm not like 'Use close_period%' then raise; end if;
  end;
  begin
    insert into public.period_closes (business_id, period_end) values ('aaaaaaaa-0000-0000-0000-000000000001', '2026-01-31');
    raise exception 'close record written directly';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.period_closes set reopen_reason = 'tampered';
    raise exception 'close record edited directly';
  exception when insufficient_privilege then null;
  end;
  -- reopening needs a reason and goes latest first
  begin
    perform public.reopen_period('aaaaaaaa-0000-0000-0000-000000000001', '  ');
    raise exception 'reopened without a reason';
  exception when raise_exception then
    if sqlerrm not like 'Say why%' then raise; end if;
  end;
  perform public.reopen_period('aaaaaaaa-0000-0000-0000-000000000001', 'Missed a receipt');
  assert (select books_closed_through from public.businesses) = '2026-03-31', 'back to march';
  assert (select count(*) from public.period_closes where reopened_at is not null and reopen_reason = 'Missed a receipt' and period_end = '2026-04-30') = 1, 'reopen recorded';
  update public.transactions set memo = 'april fix' where description_raw = 'april';
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.period_closes) = 0, 'other business closes hidden';
  begin
    perform public.reopen_period('aaaaaaaa-0000-0000-0000-000000000001', 'not mine');
    raise exception 'reopened another owner business';
  exception when raise_exception then
    if sqlerrm not like 'Business not found%' then raise; end if;
  end;
end $$;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  perform public.reopen_period('aaaaaaaa-0000-0000-0000-000000000001', 'Starting over');
  assert (select books_closed_through from public.businesses) is null, 'nothing closed';
  begin
    perform public.reopen_period('aaaaaaaa-0000-0000-0000-000000000001', 'Again');
    raise exception 'reopened with nothing closed';
  exception when raise_exception then
    if sqlerrm not like 'There is no closed month%' then raise; end if;
  end;
end $$;
reset role;
-- not signed in: the functions are not available
set role anon;
do $$ begin
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000001', '2026-03-31');
    raise exception 'anon could close the books';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'Closed period tests passed' as result;
