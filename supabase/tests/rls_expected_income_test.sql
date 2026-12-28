-- Pending income: per business, positive amounts, status checked, hidden from other businesses.
insert into auth.users (id) values
  ('93111111-1111-1111-1111-111111111111'), ('93222222-2222-2222-2222-222222222222');
insert into public.businesses (id, owner_id, legal_name) values
  ('93a00000-0000-0000-0000-000000000001', '93111111-1111-1111-1111-111111111111', 'Pending One LLC'),
  ('93a00000-0000-0000-0000-000000000002', '93222222-2222-2222-2222-222222222222', 'Pending Two LLC');

set role authenticated;
set request.jwt.claim.sub = '93111111-1111-1111-1111-111111111111';
do $$ begin
  insert into public.expected_income (business_id, payer, description, amount, expected_date)
    values ('93a00000-0000-0000-0000-000000000001', 'Harbor Light', 'Module 2', 7500, '2027-01-15');
  assert (select count(*) from public.expected_income) = 1, 'own entry saved';
  assert (select status from public.expected_income) = 'pending', 'status defaults to pending';
  update public.expected_income set status = 'received';
  assert (select status from public.expected_income) = 'received', 'can be marked received';
  begin
    insert into public.expected_income (business_id, payer, amount) values ('93a00000-0000-0000-0000-000000000001', 'X', 0);
    raise exception 'zero amount allowed';
  exception when check_violation then null; end;
  begin
    insert into public.expected_income (business_id, payer, amount) values ('93a00000-0000-0000-0000-000000000001', 'X', -5);
    raise exception 'negative amount allowed';
  exception when check_violation then null; end;
  begin
    insert into public.expected_income (business_id, payer, amount) values ('93a00000-0000-0000-0000-000000000001', '  ', 5);
    raise exception 'blank payer allowed';
  exception when check_violation then null; end;
  begin
    insert into public.expected_income (business_id, payer, amount, status) values ('93a00000-0000-0000-0000-000000000001', 'X', 5, 'paid');
    raise exception 'unknown status allowed';
  exception when check_violation then null; end;
  begin
    insert into public.expected_income (business_id, payer, amount) values ('93a00000-0000-0000-0000-000000000002', 'Elsewhere', 5);
    raise exception 'entry written into another business';
  exception when insufficient_privilege then null; end;
end $$;

set request.jwt.claim.sub = '93222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.expected_income) = 0, 'other business entries hidden';
end $$;
reset role;
