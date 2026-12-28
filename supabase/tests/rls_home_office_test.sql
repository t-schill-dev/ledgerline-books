-- Home office: plans are per business and year, hidden from other businesses, one row per year,
-- sizes and months are checked; transactions can carry a home-expense tag and a tax-payment kind.
insert into auth.users (id) values
  ('e1111111-1111-1111-1111-111111111111'), ('e2222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('ea000000-0000-0000-0000-000000000001', 'e1111111-1111-1111-1111-111111111111', 'Home One LLC'),
  ('ea000000-0000-0000-0000-000000000002', 'e2222222-2222-2222-2222-222222222222', 'Home Two LLC');
insert into public.accounts (id, business_id, name, type) values
  ('eb000000-0000-0000-0000-000000000001', 'ea000000-0000-0000-0000-000000000001', 'Checking', 'checking');

set role authenticated;
set request.jwt.claim.sub = 'e1111111-1111-1111-1111-111111111111';
do $$ begin
  insert into public.home_office_plans (business_id, year, office_sqft, home_sqft, months)
    values ('ea000000-0000-0000-0000-000000000001', 2026, 110, 1400, '[{"in_business":true,"est_rent":100}]');
  assert (select count(*) from public.home_office_plans) = 1, 'own plan saved';
  assert (select method from public.home_office_plans) = 'actual', 'method defaults to actual';

  begin
    insert into public.home_office_plans (business_id, year) values ('ea000000-0000-0000-0000-000000000001', 2026);
    raise exception 'duplicate year allowed';
  exception when unique_violation then null; end;
  begin
    insert into public.home_office_plans (business_id, year, office_sqft) values ('ea000000-0000-0000-0000-000000000001', 2027, -1);
    raise exception 'negative size allowed';
  exception when check_violation then null; end;
  begin
    insert into public.home_office_plans (business_id, year, method) values ('ea000000-0000-0000-0000-000000000001', 2027, 'guess');
    raise exception 'unknown method allowed';
  exception when check_violation then null; end;
  begin
    insert into public.home_office_plans (business_id, year, months) values ('ea000000-0000-0000-0000-000000000001', 2027, '{"a":1}');
    raise exception 'non-array months allowed';
  exception when check_violation then null; end;
  begin
    insert into public.home_office_plans (business_id, year) values ('ea000000-0000-0000-0000-000000000002', 2026);
    raise exception 'plan written into another business';
  exception when insufficient_privilege then null; end;

  -- Tags on transactions.
  insert into public.transactions (id, business_id, account_id, txn_date, amount, home_expense_kind)
    values ('ec000000-0000-0000-0000-000000000001', 'ea000000-0000-0000-0000-000000000001', 'eb000000-0000-0000-0000-000000000001', '2026-02-01', -80, 'utilities');
  insert into public.transactions (id, business_id, account_id, txn_date, amount)
    values ('ec000000-0000-0000-0000-000000000002', 'ea000000-0000-0000-0000-000000000001', 'eb000000-0000-0000-0000-000000000001', '2026-04-15', -500);
  assert (select tax_payment_kind from public.transactions where id = 'ec000000-0000-0000-0000-000000000002') = 'federal', 'payments default to federal';
  update public.transactions set tax_payment_kind = 'state' where id = 'ec000000-0000-0000-0000-000000000002';
  assert (select home_expense_kind from public.transactions where id = 'ec000000-0000-0000-0000-000000000002') is null, 'untagged by default';
  begin
    update public.transactions set home_expense_kind = 'pool' where id = 'ec000000-0000-0000-0000-000000000001';
    raise exception 'unknown home kind allowed';
  exception when check_violation then null; end;
  begin
    update public.transactions set tax_payment_kind = 'city' where id = 'ec000000-0000-0000-0000-000000000002';
    raise exception 'unknown tax payment kind allowed';
  exception when check_violation then null; end;
end $$;

set request.jwt.claim.sub = 'e2222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.home_office_plans) = 0, 'other business plans hidden';
end $$;
reset role;
