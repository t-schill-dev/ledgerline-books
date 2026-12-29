-- Delete account: owner only, keep or delete the transactions, refused for reconciled or closed activity.
insert into auth.users (id) values
  ('c9111111-1111-1111-1111-111111111111'), ('c9222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('c9a00000-0000-0000-0000-000000000001', 'c9111111-1111-1111-1111-111111111111', 'Delete One LLC');
insert into public.business_members (business_id, user_id, role)
  values ('c9a00000-0000-0000-0000-000000000001', 'c9222222-2222-2222-2222-222222222222', 'assistant')
  on conflict do nothing;
insert into public.accounts (id, business_id, name, type, source, opening_balance) values
  ('c9b00000-0000-0000-0000-000000000001', 'c9a00000-0000-0000-0000-000000000001', 'Old card', 'credit_card', 'manual', 0),
  ('c9b00000-0000-0000-0000-000000000002', 'c9a00000-0000-0000-0000-000000000001', 'Other card', 'credit_card', 'manual', 0),
  ('c9b00000-0000-0000-0000-000000000003', 'c9a00000-0000-0000-0000-000000000001', 'Empty', 'checking', 'manual', 0);
insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw, source, review_status) values
  ('c9c00000-0000-0000-0000-000000000001', 'c9a00000-0000-0000-0000-000000000001', 'c9b00000-0000-0000-0000-000000000001', '2026-03-10', -50, 'a', 'upload', 'needs_review'),
  ('c9c00000-0000-0000-0000-000000000002', 'c9a00000-0000-0000-0000-000000000001', 'c9b00000-0000-0000-0000-000000000001', '2026-03-11', -20, 'b', 'upload', 'needs_review'),
  ('c9c00000-0000-0000-0000-000000000003', 'c9a00000-0000-0000-0000-000000000001', 'c9b00000-0000-0000-0000-000000000002', '2026-03-12', -9, 'c', 'upload', 'needs_review');

-- an assistant cannot delete an account
set role authenticated;
set request.jwt.claim.sub = 'c9222222-2222-2222-2222-222222222222';
do $$ begin
  begin
    perform public.delete_account('c9b00000-0000-0000-0000-000000000003', 'keep');
    raise exception 'assistant was allowed to delete an account';
  exception when raise_exception then
    if sqlerrm not like 'Only the owner%' then raise; end if;
  end;
end $$;

-- the owner must choose keep or delete
set request.jwt.claim.sub = 'c9111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.delete_account('c9b00000-0000-0000-0000-000000000003', 'maybe');
    raise exception 'a bad choice was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Choose to keep%' then raise; end if;
  end;
end $$;

-- an empty account just goes
select public.delete_account('c9b00000-0000-0000-0000-000000000003', 'delete');
do $$ begin
  if exists (select 1 from public.accounts where id = 'c9b00000-0000-0000-0000-000000000003') then
    raise exception 'empty account was not deleted';
  end if;
end $$;

-- keep: the transactions move to the catch-all account
select public.delete_account('c9b00000-0000-0000-0000-000000000001', 'keep');
do $$ declare b uuid; begin
  if exists (select 1 from public.accounts where id = 'c9b00000-0000-0000-0000-000000000001') then
    raise exception 'account still there after keep';
  end if;
  select id into b from public.accounts
   where business_id = 'c9a00000-0000-0000-0000-000000000001' and name = 'No account (to sort)';
  if b is null then raise exception 'catch-all account was not made'; end if;
  if (select count(*) from public.transactions where account_id = b) <> 2 then
    raise exception 'transactions did not move to the catch-all account';
  end if;
end $$;

-- delete: the catch-all account and its transactions are erased
do $$ declare b uuid; begin
  select id into b from public.accounts
   where business_id = 'c9a00000-0000-0000-0000-000000000001' and name = 'No account (to sort)';
  perform public.delete_account(b, 'delete');
  if exists (select 1 from public.transactions where id in ('c9c00000-0000-0000-0000-000000000001','c9c00000-0000-0000-0000-000000000002')) then
    raise exception 'transactions were not erased';
  end if;
end $$;

-- the other account is untouched
do $$ begin
  if (select count(*) from public.transactions where account_id = 'c9b00000-0000-0000-0000-000000000002') <> 1 then
    raise exception 'another account lost a transaction';
  end if;
end $$;

-- refused while a month the account has activity in is closed
reset role;
update public.businesses set books_closed_through = '2026-12-31' where id = 'c9a00000-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = 'c9111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.delete_account('c9b00000-0000-0000-0000-000000000002', 'delete');
    raise exception 'deleted with closed books';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
end $$;

-- refused when a transaction is reconciled
reset role;
update public.businesses set books_closed_through = null where id = 'c9a00000-0000-0000-0000-000000000001';
update public.transactions set status = 'reconciled' where id = 'c9c00000-0000-0000-0000-000000000003';
set role authenticated;
set request.jwt.claim.sub = 'c9111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.delete_account('c9b00000-0000-0000-0000-000000000002', 'keep');
    raise exception 'deleted with reconciled rows';
  exception when raise_exception then
    if sqlerrm not like 'This account has reconciled%' then raise; end if;
  end;
end $$;
reset role;
select 'Delete account tests passed' as result;
