-- Reset data: owner only, phrase required, refused while books are closed, erases one business only.
-- Named rls_z* so it runs last: it removes data that earlier tests may use.
insert into auth.users (id) values
  ('f1111111-1111-1111-1111-111111111111'), ('f2222222-2222-2222-2222-222222222222'),
  ('f3333333-3333-3333-3333-333333333333');
insert into public.businesses (id, owner_id, legal_name) values
  ('fa000000-0000-0000-0000-000000000001', 'f1111111-1111-1111-1111-111111111111', 'Reset One LLC'),
  ('fa000000-0000-0000-0000-000000000002', 'f2222222-2222-2222-2222-222222222222', 'Reset Two LLC');
insert into public.business_members (business_id, user_id, role)
  values ('fa000000-0000-0000-0000-000000000001', 'f3333333-3333-3333-3333-333333333333', 'assistant')
  on conflict do nothing;
insert into public.accounts (id, business_id, name, type) values
  ('fb000000-0000-0000-0000-000000000001', 'fa000000-0000-0000-0000-000000000001', 'Checking', 'checking'),
  ('fb000000-0000-0000-0000-000000000002', 'fa000000-0000-0000-0000-000000000002', 'Checking', 'checking');
insert into public.payees (business_id, name) values
  ('fa000000-0000-0000-0000-000000000001', 'Payee one'), ('fa000000-0000-0000-0000-000000000002', 'Payee two');
insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw) values
  ('fd000000-0000-0000-0000-000000000001', 'fa000000-0000-0000-0000-000000000001', 'fb000000-0000-0000-0000-000000000001', '2026-03-01', -10, 'reset one'),
  ('fd000000-0000-0000-0000-000000000002', 'fa000000-0000-0000-0000-000000000002', 'fb000000-0000-0000-0000-000000000002', '2026-03-01', -20, 'reset two');

-- an assistant cannot reset
set role authenticated;
set request.jwt.claim.sub = 'f3333333-3333-3333-3333-333333333333';
do $$ begin
  begin
    perform public.reset_business_data('fa000000-0000-0000-0000-000000000001', 'RESET DATA');
    raise exception 'assistant was allowed to reset';
  exception when raise_exception then
    if sqlerrm not like 'Only the owner%' then raise; end if;
  end;
end $$;

-- the owner needs the exact phrase
set request.jwt.claim.sub = 'f1111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.reset_business_data('fa000000-0000-0000-0000-000000000001', 'reset');
    raise exception 'wrong phrase was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Type RESET DATA%' then raise; end if;
  end;
  -- and cannot reset someone else's business
  begin
    perform public.reset_business_data('fa000000-0000-0000-0000-000000000002', 'RESET DATA');
    raise exception 'reset of another business was allowed';
  exception when raise_exception then
    if sqlerrm not like 'Only the owner%' then raise; end if;
  end;
end $$;

-- refused while a month is closed
reset role;
update public.businesses set books_closed_through = '2026-02-28' where id = 'fa000000-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = 'f1111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.reset_business_data('fa000000-0000-0000-0000-000000000001', 'RESET DATA');
    raise exception 'reset ran with closed books';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
end $$;
reset role;
update public.businesses set books_closed_through = null where id = 'fa000000-0000-0000-0000-000000000001';

-- the owner resets: only their business is emptied
set role authenticated;
set request.jwt.claim.sub = 'f1111111-1111-1111-1111-111111111111';
do $$
declare r jsonb;
begin
  r := public.reset_business_data('fa000000-0000-0000-0000-000000000001', 'RESET DATA');
  assert (r->>'transactions')::int = 1 and (r->>'accounts')::int = 1, 'counts returned';
  assert (select count(*) from public.transactions) = 0, 'own transactions erased';
  assert (select count(*) from public.accounts) = 0, 'own accounts erased';
  assert (select count(*) from public.payees) = 0, 'own payees erased';
  assert (select count(*) from public.businesses) = 1, 'business kept';
  assert (select count(*) from public.categories where is_system and is_default) = 41, 'categories kept';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.transactions where business_id = 'fa000000-0000-0000-0000-000000000002') = 1, 'other business untouched';
  assert (select count(*) from public.accounts where business_id = 'fa000000-0000-0000-0000-000000000002') = 1, 'other accounts untouched';
  -- hard deletes outside the reset are still blocked
  begin
    delete from public.transactions where description_raw = 'reset two';
    raise exception 'hard delete not blocked after reset';
  exception when raise_exception then
    if sqlerrm not like 'Transactions are kept%' then raise; end if;
  end;
end $$;
select 'Reset data tests passed' as result;
