-- ---------------------------------------------------------------- split transactions
update public.businesses set books_closed_through = null;
insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw) values
  ('dddddddd-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-06-10', -100.10, 'split me'),
  ('dddddddd-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', '2026-06-10', -50, 'other split');

create temp table split_cat as select code, id from public.categories where code in ('supplies','meals');
grant select on split_cat to authenticated;
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$
declare supplies uuid := (select id from split_cat where code = 'supplies');
        meals uuid := (select id from split_cat where code = 'meals');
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
      jsonb_build_object('category_id', 'cccccccc-0000-0000-0000-000000000002', 'amount', -50.10),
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
      values ('dddddddd-0000-0000-0000-000000000001', (select id from split_cat where code = 'meals'), -1);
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
