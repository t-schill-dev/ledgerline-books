-- claude.ai connector and its transaction guard. Runs after rls_test.sql and rls_bank_feed_test.sql.
reset role;
-- claude.ai connector: tokens are the owner's to see and revoke; the connector role can only suggest
do $$ begin
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
end $$;
grant usage on schema public to service_role;
grant select, insert, update on public.transactions to service_role;
-- the deferred split-total check (uat) reads the lines when a transaction is inserted or its amount changes
grant select on public.transaction_splits to service_role;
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
do $$ begin
  assert exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mcp_tokens'
                  and policyname = 'mfa_required' and permissive = 'RESTRICTIVE'), 'mcp_tokens has mfa_required';
end $$;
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
-- the connector guard works alongside the other transaction triggers
update public.businesses set books_closed_through = null where id = 'aaaaaaaa-0000-0000-0000-000000000001';
set role service_role;
do $$ begin
  -- a bank feed row from the sync is not touched by the connector guard
  insert into public.transactions (id, business_id, account_id, txn_date, amount, source, external_id)
    values ('99999999-0000-0000-0000-000000000010', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001',
            '2026-12-06', -9, 'bank_feed', 'txn_mcp_interplay');
  assert (select status from public.transactions where id = '99999999-0000-0000-0000-000000000010') <> 'pending', 'bank feed row not forced pending';
  -- the connector cannot mark a row as split (split integrity stays satisfied)
  insert into public.transactions (id, business_id, account_id, txn_date, amount, source, is_split)
    values ('99999999-0000-0000-0000-000000000011', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001',
            '2026-12-07', -20, 'mcp', true);
  assert not (select is_split from public.transactions where id = '99999999-0000-0000-0000-000000000011'), 'mcp row not split';
end $$;
reset role;
-- closed period still blocks the connector
update public.businesses set books_closed_through = '2026-12-31' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
set role service_role;
do $$ begin
  begin
    insert into public.transactions (business_id, account_id, txn_date, amount, source)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-12-08', -3, 'mcp');
    raise exception 'connector wrote into a closed period';
  exception when raise_exception then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
end $$;
reset role;
update public.businesses set books_closed_through = null where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select 'Connector tests passed' as result;
