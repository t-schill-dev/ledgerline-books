-- Fixed assets: per business, checked values, purchase link cleared when the asset is deleted.
insert into auth.users (id) values
  ('91111111-1111-1111-1111-111111111111'), ('92222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('9a000000-0000-0000-0000-000000000001', '91111111-1111-1111-1111-111111111111', 'Asset One LLC'),
  ('9a000000-0000-0000-0000-000000000002', '92222222-2222-2222-2222-222222222222', 'Asset Two LLC');
insert into public.accounts (id, business_id, name, type) values
  ('9b000000-0000-0000-0000-000000000001', '9a000000-0000-0000-0000-000000000001', 'Checking', 'checking');

set role authenticated;
set request.jwt.claim.sub = '91111111-1111-1111-1111-111111111111';
do $$ begin
  insert into public.fixed_assets (id, business_id, name, date_acquired, cost, placed_in_service, fmv_at_service)
    values ('9c000000-0000-0000-0000-000000000001', '9a000000-0000-0000-0000-000000000001', 'MacBook', '2024-11-06', 1726.92, '2026-07-01', 999);
  assert (select count(*) from public.fixed_assets) = 1, 'own asset saved';
  assert (select method from public.fixed_assets) = 'macrs5', 'method defaults to 5-year';
  assert (select business_use_pct from public.fixed_assets) = 100, 'business use defaults to 100';

  begin
    insert into public.fixed_assets (business_id, name, date_acquired, cost, placed_in_service)
      values ('9a000000-0000-0000-0000-000000000001', 'Bad', '2026-01-01', -5, '2026-01-01');
    raise exception 'negative cost allowed';
  exception when check_violation then null; end;
  begin
    insert into public.fixed_assets (business_id, name, date_acquired, cost, placed_in_service, business_use_pct)
      values ('9a000000-0000-0000-0000-000000000001', 'Bad', '2026-01-01', 5, '2026-01-01', 150);
    raise exception 'business use over 100 allowed';
  exception when check_violation then null; end;
  begin
    insert into public.fixed_assets (business_id, name, date_acquired, cost, placed_in_service, method)
      values ('9a000000-0000-0000-0000-000000000001', 'Bad', '2026-01-01', 5, '2026-01-01', 'guess');
    raise exception 'unknown method allowed';
  exception when check_violation then null; end;
  begin
    insert into public.fixed_assets (business_id, name, date_acquired, cost, placed_in_service)
      values ('9a000000-0000-0000-0000-000000000001', 'Early', '2026-06-01', 5, '2026-01-01');
    raise exception 'in service before it was bought, with no value, allowed';
  exception when check_violation then null; end;
  begin
    insert into public.fixed_assets (business_id, name, date_acquired, cost, placed_in_service)
      values ('9a000000-0000-0000-0000-000000000002', 'Elsewhere', '2026-01-01', 5, '2026-01-01');
    raise exception 'asset written into another business';
  exception when insufficient_privilege then null; end;

  -- A purchase linked to the asset; deleting the asset frees the purchase.
  insert into public.transactions (id, business_id, account_id, txn_date, amount, fixed_asset_id)
    values ('9d000000-0000-0000-0000-000000000001', '9a000000-0000-0000-0000-000000000001', '9b000000-0000-0000-0000-000000000001', '2026-07-01', -1726.92, '9c000000-0000-0000-0000-000000000001');
  delete from public.fixed_assets where id = '9c000000-0000-0000-0000-000000000001';
  assert (select count(*) from public.fixed_assets) = 0, 'asset deleted';
  assert (select fixed_asset_id from public.transactions where id = '9d000000-0000-0000-0000-000000000001') is null, 'purchase freed';
end $$;

set request.jwt.claim.sub = '92222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.fixed_assets) = 0, 'other business assets hidden';
end $$;
reset role;
