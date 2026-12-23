-- Delete category: owner only, own categories only, in-use ones need a same-kind move target,
-- everything that used it moves, closed months block it.
insert into auth.users (id) values
  ('c1111111-1111-1111-1111-111111111111'), ('c2222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('ca000000-0000-0000-0000-000000000001', 'c1111111-1111-1111-1111-111111111111', 'Delcat One LLC');
insert into public.business_members (business_id, user_id, role)
  values ('ca000000-0000-0000-0000-000000000001', 'c2222222-2222-2222-2222-222222222222', 'assistant')
  on conflict do nothing;
insert into public.accounts (id, business_id, name, type) values
  ('cb000000-0000-0000-0000-000000000001', 'ca000000-0000-0000-0000-000000000001', 'Checking', 'checking');
insert into public.categories (id, business_id, name, kind, is_system) values
  ('cc000000-0000-0000-0000-000000000001', 'ca000000-0000-0000-0000-000000000001', 'Drone parts', 'expense', false),
  ('cc000000-0000-0000-0000-000000000002', 'ca000000-0000-0000-0000-000000000001', 'Gadgets', 'expense', false),
  ('cc000000-0000-0000-0000-000000000003', 'ca000000-0000-0000-0000-000000000001', 'Consulting', 'income', false),
  ('cc000000-0000-0000-0000-000000000004', 'ca000000-0000-0000-0000-000000000001', 'Unused', 'expense', false);
insert into public.transactions (id, business_id, account_id, txn_date, amount, category_id, suggested_category_id) values
  ('cd000000-0000-0000-0000-000000000001', 'ca000000-0000-0000-0000-000000000001', 'cb000000-0000-0000-0000-000000000001', '2026-03-01', -10, 'cc000000-0000-0000-0000-000000000001', null),
  ('cd000000-0000-0000-0000-000000000002', 'ca000000-0000-0000-0000-000000000001', 'cb000000-0000-0000-0000-000000000001', '2026-03-02', -20, null, 'cc000000-0000-0000-0000-000000000001');
insert into public.categorization_rules (id, business_id, match_field, match_value, set_category_id) values
  ('ce000000-0000-0000-0000-000000000001', 'ca000000-0000-0000-0000-000000000001', 'description', 'drone', 'cc000000-0000-0000-0000-000000000001');

-- an assistant cannot delete
set role authenticated;
set request.jwt.claim.sub = 'c2222222-2222-2222-2222-222222222222';
do $$ begin
  begin
    perform public.delete_category('cc000000-0000-0000-0000-000000000004');
    raise exception 'assistant was allowed to delete';
  exception when raise_exception then
    if sqlerrm not like 'Only the owner%' then raise; end if;
  end;
end $$;

set request.jwt.claim.sub = 'c1111111-1111-1111-1111-111111111111';
do $$ begin
  -- a standard category cannot be deleted
  begin
    perform public.delete_category((select id from public.categories where business_id is null limit 1));
    raise exception 'standard category was deleted';
  exception when raise_exception then
    if sqlerrm not like 'Standard categories%' then raise; end if;
  end;
  -- in use: a move target is required
  begin
    perform public.delete_category('cc000000-0000-0000-0000-000000000001');
    raise exception 'in-use category deleted without a target';
  exception when raise_exception then
    if sqlerrm not like '%is in use%' then raise; end if;
  end;
  -- the target must be the same kind
  begin
    perform public.delete_category('cc000000-0000-0000-0000-000000000001', 'cc000000-0000-0000-0000-000000000003');
    raise exception 'moved to a category of another kind';
  exception when raise_exception then
    if sqlerrm not like 'Choose a category of the same kind%' then raise; end if;
  end;
end $$;

-- closed month blocks the move
reset role;
update public.businesses set books_closed_through = '2026-03-31' where id = 'ca000000-0000-0000-0000-000000000001';
set role authenticated;
set request.jwt.claim.sub = 'c1111111-1111-1111-1111-111111111111';
do $$ begin
  begin
    perform public.delete_category('cc000000-0000-0000-0000-000000000001', 'cc000000-0000-0000-0000-000000000002');
    raise exception 'moved transactions in a closed month';
  exception when raise_exception then
    if sqlerrm not like 'Some of its transactions are in a closed month%' then raise; end if;
  end;
end $$;
reset role;
update public.businesses set books_closed_through = null where id = 'ca000000-0000-0000-0000-000000000001';

-- the owner deletes: items move, the category is gone; an unused one deletes without a target
set role authenticated;
set request.jwt.claim.sub = 'c1111111-1111-1111-1111-111111111111';
do $$
declare res jsonb;
begin
  res := public.delete_category('cc000000-0000-0000-0000-000000000001', 'cc000000-0000-0000-0000-000000000002');
  if (res->>'transactions')::int <> 2 or (res->>'rules')::int <> 1 then raise exception 'wrong counts: %', res; end if;
  if exists (select 1 from public.categories where id = 'cc000000-0000-0000-0000-000000000001') then
    raise exception 'category still exists'; end if;
  if (select category_id from public.transactions where id = 'cd000000-0000-0000-0000-000000000001') <> 'cc000000-0000-0000-0000-000000000002'
     or (select suggested_category_id from public.transactions where id = 'cd000000-0000-0000-0000-000000000002') <> 'cc000000-0000-0000-0000-000000000002'
     or (select set_category_id from public.categorization_rules where id = 'ce000000-0000-0000-0000-000000000001') <> 'cc000000-0000-0000-0000-000000000002' then
    raise exception 'items did not move';
  end if;
  perform public.delete_category('cc000000-0000-0000-0000-000000000004');
  if exists (select 1 from public.categories where id = 'cc000000-0000-0000-0000-000000000004') then
    raise exception 'unused category still exists'; end if;
end $$;
select 'Delete category tests passed' as result;
reset role;
