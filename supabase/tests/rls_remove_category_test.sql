-- Remove catalogue/recommended category: owner only, required ones refused, items move
-- (this business only), shared row stays, preference marked removed.
insert into auth.users (id) values
  ('d1111111-1111-1111-1111-111111111111'), ('d2222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('da000000-0000-0000-0000-000000000001', 'd1111111-1111-1111-1111-111111111111', 'Rmcat One LLC');
insert into public.business_members (business_id, user_id, role)
  values ('da000000-0000-0000-0000-000000000001', 'd2222222-2222-2222-2222-222222222222', 'assistant')
  on conflict do nothing;
insert into public.accounts (id, business_id, name, type) values
  ('db000000-0000-0000-0000-000000000001', 'da000000-0000-0000-0000-000000000001', 'Checking', 'checking');
insert into public.categories (id, business_id, name, kind, is_system) values
  ('dc000000-0000-0000-0000-000000000001', 'da000000-0000-0000-0000-000000000001', 'Target', 'expense', false);
create temp table pick as
  select id, kind from public.categories where business_id is null and kind = 'expense'
    and code not in ('revenue','uncategorized','transfer','owner_contribution','owner_draw','estimated_tax') limit 1;
grant select on pick to authenticated;
insert into public.transactions (id, business_id, account_id, txn_date, amount, category_id) values
  ('dd000000-0000-0000-0000-000000000001', 'da000000-0000-0000-0000-000000000001', 'db000000-0000-0000-0000-000000000001', '2026-03-01', -10, (select id from pick));

set role authenticated;
set request.jwt.claim.sub = 'd2222222-2222-2222-2222-222222222222';
do $$ begin
  begin
    perform public.remove_category('da000000-0000-0000-0000-000000000001', (select id from pick), 'dc000000-0000-0000-0000-000000000001');
    raise exception 'assistant was allowed to remove';
  exception when raise_exception then
    if sqlerrm not like 'Only the owner%' then raise; end if;
  end;
end $$;

set request.jwt.claim.sub = 'd1111111-1111-1111-1111-111111111111';
do $$ declare res jsonb; begin
  begin
    perform public.remove_category('da000000-0000-0000-0000-000000000001', (select id from public.categories where code = 'uncategorized'));
    raise exception 'required category removed';
  exception when raise_exception then
    if sqlerrm not like '%is always on' then raise; end if;
  end;
  begin
    perform public.remove_category('da000000-0000-0000-0000-000000000001', (select id from pick));
    raise exception 'removed in-use category without a target';
  exception when raise_exception then
    if sqlerrm not like '%is in use%' then raise; end if;
  end;
  res := public.remove_category('da000000-0000-0000-0000-000000000001', (select id from pick), 'dc000000-0000-0000-0000-000000000001');
  if (res->>'moved')::int <> 1 then raise exception 'wrong count %', res; end if;
  if (select category_id from public.transactions where id = 'dd000000-0000-0000-0000-000000000001') <> 'dc000000-0000-0000-0000-000000000001' then
    raise exception 'transaction did not move'; end if;
  if not exists (select 1 from public.categories where id = (select id from pick)) then raise exception 'shared row deleted'; end if;
  if not exists (select 1 from public.category_preferences where business_id = 'da000000-0000-0000-0000-000000000001'
        and category_id = (select id from pick) and removed and not enabled) then raise exception 'not marked removed'; end if;
end $$;
select 'Remove category tests passed' as result;
reset role;
