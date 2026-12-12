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

-- Claude settings: off by default, per business, capped, never visible across businesses
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  insert into public.ai_settings (business_id) values ('aaaaaaaa-0000-0000-0000-000000000001');
  assert (select ai_enabled from public.ai_settings) = false, 'AI is off by default';
  assert (select monthly_cap_cents from public.ai_settings) = 500, 'default cap is $5';
  update public.ai_settings set ai_enabled = true, monthly_cap_cents = 1000;
  assert (select ai_enabled from public.ai_settings), 'owner can turn AI on';
  begin
    insert into public.ai_settings (business_id) values ('aaaaaaaa-0000-0000-0000-000000000002');
    raise exception 'settings written for another business';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.ai_settings set monthly_cap_cents = -1;
    raise exception 'negative cap accepted';
  exception when check_violation then null;
  end;
  begin
    update public.ai_settings set monthly_cap_cents = 100001;
    raise exception 'huge cap accepted';
  exception when check_violation then null;
  end;
end $$;
set request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
do $$ begin
  assert (select count(*) from public.ai_settings) = 0, 'other business settings hidden';
  update public.ai_settings set ai_enabled = false;
end $$;
reset role;
do $$ begin
  assert (select ai_enabled from public.ai_settings) = true, 'other owner could not change settings';
end $$;
set role anon;
do $$ begin
  begin
    perform count(*) from public.ai_settings;
    raise exception 'anon could read ai_settings';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'AI settings tests passed' as result;

-- Bank feed: tokens are unreadable and unwritable from the app; one connection per enrollment
insert into public.bank_connections (id, business_id, provider, provider_enrollment_id, institution_name) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'teller', 'enr_one', 'Test Bank');
insert into public.bank_connection_secrets (connection_id, token_enc) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'v1.aaaa.bbbb');
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  assert (select count(*) from public.bank_connections) = 1, 'owner sees own connection';
  begin
    perform count(*) from public.bank_connection_secrets;
    raise exception 'app could read bank tokens';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.bank_connection_secrets (connection_id, token_enc)
      values ('eeeeeeee-0000-0000-0000-000000000001', 'x');
    raise exception 'app could write bank tokens';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set role anon;
do $$ begin
  begin
    perform count(*) from public.bank_connection_secrets;
    raise exception 'anon could read bank tokens';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$ begin
  begin
    insert into public.bank_connections (business_id, provider, provider_enrollment_id)
      values ('aaaaaaaa-0000-0000-0000-000000000002', 'teller', 'enr_one');
    raise exception 'duplicate enrollment accepted';
  exception when unique_violation then null;
  end;
  -- bank feed rows are deduplicated by account and external id
  insert into public.transactions (business_id, account_id, txn_date, amount, source, external_id)
    values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-12-01', -5, 'bank_feed', 'txn_a');
  begin
    insert into public.transactions (business_id, account_id, txn_date, amount, source, external_id)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-12-01', -5, 'bank_feed', 'txn_a');
    raise exception 'duplicate bank transaction accepted';
  exception when unique_violation then null;
  end;
end $$;
select 'Bank feed tests passed' as result;

-- claude.ai connector: tokens are the owner's to see and revoke; the connector role can only suggest
do $$ begin
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
end $$;
grant usage on schema public to service_role;
grant select, insert, update on public.transactions to service_role;
grant select, insert, update on public.mcp_tokens to service_role;
grant select on public.businesses, public.accounts, public.categories to service_role;
insert into public.profiles (id) values ('11111111-1111-1111-1111-111111111111'), ('22222222-2222-2222-2222-222222222222') on conflict do nothing;
insert into public.mcp_tokens (id, business_id, user_id, token_hash, code_hash, scope, expires_at) values
  ('ffffffff-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'h1', 'c1', 'read_write', now() + interval '1 day'),
  ('ffffffff-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'h2', 'c2', 'read', now() + interval '1 day');
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  assert (select count(*) from public.mcp_tokens) = 1, 'owner sees only own connections';
  update public.mcp_tokens set revoked_at = now();
  assert (select revoked_at is not null from public.mcp_tokens), 'owner can revoke';
  begin
    update public.mcp_tokens set scope = 'read';
    raise exception 'owner could change a token scope';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.mcp_tokens (business_id, user_id, token_hash, code_hash, scope, expires_at)
      values ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'h9', 'c9', 'read', now());
    raise exception 'app created a token';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set role anon;
do $$ begin
  begin
    perform count(*) from public.mcp_tokens;
    raise exception 'anon could read tokens';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- a transaction added through the connector is always pending and waiting, whatever the caller asks
set role service_role;
do $$ begin
  insert into public.transactions (id, business_id, account_id, txn_date, amount, source, status, review_status, category_id)
    values ('99999999-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001',
            '2026-12-05', -42.5, 'mcp', 'posted', 'reviewed', (select id from public.categories where code = 'supplies'));
  assert (select status from public.transactions where id = '99999999-0000-0000-0000-000000000001') = 'pending', 'mcp row forced pending';
  assert (select review_status from public.transactions where id = '99999999-0000-0000-0000-000000000001') = 'needs_review', 'mcp row forced to review';
  assert (select category_id from public.transactions where id = '99999999-0000-0000-0000-000000000001') is null, 'mcp row has no category';
  -- suggestions are allowed
  update public.transactions set ai_reason = 'Looks like supplies', ai_confidence = 0.8
    where id = '99999999-0000-0000-0000-000000000001';
  -- anything else is not
  begin
    update public.transactions set amount = -1 where id = '99999999-0000-0000-0000-000000000001';
    raise exception 'connector changed an amount';
  exception when raise_exception then
    if sqlerrm not like 'The connector can only add suggestions%' then raise; end if;
  end;
  begin
    update public.transactions set review_status = 'reviewed', category_id = (select id from public.categories where code = 'supplies')
      where id = '99999999-0000-0000-0000-000000000001';
    raise exception 'connector approved its own transaction';
  exception when raise_exception then
    if sqlerrm not like 'The connector can only add suggestions%' then raise; end if;
  end;
  begin
    update public.transactions set deleted_at = now() where id = '99999999-0000-0000-0000-000000000001';
    raise exception 'connector deleted a transaction';
  exception when raise_exception then
    if sqlerrm not like 'The connector can only add suggestions%' then raise; end if;
  end;
end $$;
reset role;
-- a reviewed transaction cannot even get a suggestion from the connector
update public.transactions set review_status = 'reviewed' where id = '99999999-0000-0000-0000-000000000001';
set role service_role;
do $$ begin
  begin
    update public.transactions set ai_reason = 'x' where id = '99999999-0000-0000-0000-000000000001';
    raise exception 'connector touched a reviewed transaction';
  exception when raise_exception then
    if sqlerrm not like 'The connector cannot change%' then raise; end if;
  end;
end $$;
reset role;
-- the owner approves it in the app
set role authenticated;
set request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';
do $$ begin
  update public.transactions set status = 'posted', review_status = 'reviewed'
    where id = '99999999-0000-0000-0000-000000000001';
  assert (select status from public.transactions where id = '99999999-0000-0000-0000-000000000001') = 'posted', 'owner can approve';
end $$;
reset role;
select 'Connector tests passed' as result;
