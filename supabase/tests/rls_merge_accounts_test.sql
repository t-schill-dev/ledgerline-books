-- Merge accounts: owner only, into a bank-feed account only, bank feed wins on matches,
-- other history moves over, refused for reconciled or closed activity.
insert into auth.users (id) values
  ('b1111111-1111-1111-1111-111111111111'), ('b2222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('ba000000-0000-0000-0000-000000000001', 'b1111111-1111-1111-1111-111111111111', 'Merge One LLC');
insert into public.business_members (business_id, user_id, role)
  values ('ba000000-0000-0000-0000-000000000001', 'b2222222-2222-2222-2222-222222222222', 'assistant')
  on conflict do nothing;
insert into public.bank_connections (id, business_id, provider, provider_enrollment_id, institution_name, status)
  values ('bc000000-0000-0000-0000-000000000001', 'ba000000-0000-0000-0000-000000000001', 'plaid', 'item-merge-1', 'Test Bank', 'active');
insert into public.accounts (id, business_id, name, type, source, opening_balance, opening_balance_date) values
  ('bb000000-0000-0000-0000-000000000001', 'ba000000-0000-0000-0000-000000000001', 'Operations', 'checking', 'upload', 1500, '2026-01-01');
insert into public.accounts (id, business_id, name, type, source, bank_connection_id, provider_account_id) values
  ('bb000000-0000-0000-0000-000000000002', 'ba000000-0000-0000-0000-000000000001', 'Plaid Checking ••0000', 'checking', 'plaid',
   'bc000000-0000-0000-0000-000000000001', 'plaid-acct-1');
select id into temp cat from public.categories where business_id is null limit 1;
insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw, source, review_status, category_id, memo) values
  -- csv rows: one matches a bank row, one is older history, one has no match
  ('bd000000-0000-0000-0000-000000000001', 'ba000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000001', '2026-03-10', -50, 'csv coffee', 'upload', 'reviewed', (select id from cat), 'my note'),
  ('bd000000-0000-0000-0000-000000000002', 'ba000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000001', '2025-11-02', -75, 'csv old', 'upload', 'needs_review', null, null),
  ('bd000000-0000-0000-0000-000000000003', 'ba000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000001', '2026-03-12', -9, 'csv lonely', 'upload', 'needs_review', null, null),
  -- bank rows
  ('bd000000-0000-0000-0000-000000000011', 'ba000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000002', '2026-03-11', -50, 'BANK COFFEE', 'bank_feed', 'needs_review', null, null),
  ('bd000000-0000-0000-0000-000000000012', 'ba000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000002', '2026-03-15', -20, 'BANK OTHER', 'bank_feed', 'needs_review', null, null);

-- an assistant cannot merge
set role authenticated;
set request.jwt.claim.sub = 'b2222222-2222-2222-2222-222222222222';
do $$ begin
  begin
    perform public.merge_accounts('bb000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000002');
    raise exception 'assistant was allowed to merge';
  exception when raise_exception then
    if sqlerrm not like 'Only the owner%' then raise; end if;
  end;
end $$;

-- the owner cannot merge a bank-feed account away, or merge into a non-feed account
set request.jwt.claim.sub = 'b1111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.merge_accounts('bb000000-0000-0000-0000-000000000002', 'bb000000-0000-0000-0000-000000000001');
    raise exception 'merge into a non-feed account was allowed';
  exception when raise_exception then
    if sqlerrm not like 'Merge into a bank-feed account%' then raise; end if;
  end;
end $$;

-- refused while a month the account has activity in is closed
reset role;
update public.businesses set books_closed_through = '2025-12-31' where id = 'ba000000-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = 'b1111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.merge_accounts('bb000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000002');
    raise exception 'merge ran with closed books';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
end $$;
reset role;
update public.businesses set books_closed_through = null where id = 'ba000000-0000-0000-0000-000000000001';

-- the owner merges
set role authenticated;
set request.jwt.claim.sub = 'b1111111-1111-1111-1111-111111111111';
do $$
declare res jsonb; n integer; b public.transactions; a public.accounts;
begin
  res := public.merge_accounts('bb000000-0000-0000-0000-000000000001', 'bb000000-0000-0000-0000-000000000002');
  if (res->>'duplicates_removed')::int <> 1 then raise exception 'expected one duplicate removed, got %', res; end if;
  -- the old account is gone, the bank account keeps its link and takes name and starting balance
  if exists (select 1 from public.accounts where id = 'bb000000-0000-0000-0000-000000000001') then
    raise exception 'merged account still exists'; end if;
  select * into a from public.accounts where id = 'bb000000-0000-0000-0000-000000000002';
  if a.name <> 'Operations' or a.opening_balance <> 1500 or a.bank_connection_id is null then
    raise exception 'merged account is wrong: %', to_jsonb(a); end if;
  -- the bank row won and took over what the owner had decided
  select * into b from public.transactions where id = 'bd000000-0000-0000-0000-000000000011';
  if b.category_id is null or b.memo <> 'my note' or b.review_status <> 'reviewed' then
    raise exception 'bank row did not take over the decisions: %', to_jsonb(b); end if;
  -- the csv copy is soft-deleted, the rest moved over
  if (select deleted_at from public.transactions where id = 'bd000000-0000-0000-0000-000000000001') is null then
    raise exception 'csv duplicate was not removed'; end if;
  select count(*) into n from public.transactions
   where account_id = 'bb000000-0000-0000-0000-000000000002' and deleted_at is null;
  if n <> 4 then raise exception 'expected 4 live transactions, got %', n; end if;
end $$;
select 'Merge accounts tests passed' as result;
reset role;
