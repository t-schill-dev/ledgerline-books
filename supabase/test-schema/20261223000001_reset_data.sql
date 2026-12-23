-- Generated from supabase/migrations/20261223000001_reset_data.sql for schema "test". Do not edit.
-- Reset data: erases the business's money data and accounts so the owner can start fresh.
-- Kept: the business, its owner and team, sign-in and two-step settings, categories, category
-- preferences, backups and the audit log. Erased: transactions and splits, imports, files (rows),
-- reconciliations, closes, tax estimates, estimated payments, mileage, bank connections,
-- accounts, payees, rules and Claude history.
--
-- Safeguards, all enforced here and not only in the app:
--   * owner only, and a password-only session is refused once two-step sign-in is on
--   * the caller must pass the exact phrase RESET DATA
--   * refused while any month is closed (reopen the months first)
--   * everything is erased in one step: all or nothing

-- Transactions normally cannot be hard-deleted. Allow it only inside reset_business_data,
-- for the one business it is resetting.
create or replace function test.block_hard_delete() returns trigger
language plpgsql set search_path = test as $$
begin
  -- Only delete_transaction_forever() sets this, for the one row it is erasing.
  if coalesce(current_setting('app.delete_forever_id', true), '') = old.id::text then
    return old;
  end if;
  -- Only reset_business_data() sets this, for the one business it is resetting.
  if coalesce(current_setting('app.reset_business_id', true), '') = old.business_id::text then
    return old;
  end if;
  raise exception 'Transactions are kept for 7 years. Set deleted_at instead of deleting.';
end $$;

create or replace function test.reset_business_data(p_business uuid, p_confirm text)
returns jsonb
language plpgsql security definer set search_path = test as $$
declare
  closed date;
  n_txn bigint;
  n_acc bigint;
begin
  if auth.uid() is null or not test.i_own_business(p_business) then
    raise exception 'Only the owner can reset data';
  end if;
  if not test.mfa_satisfied() then
    raise exception 'Confirm your sign-in with the authenticator app first';
  end if;
  if p_confirm is distinct from 'RESET DATA' then
    raise exception 'Type RESET DATA to confirm';
  end if;

  select books_closed_through into closed from test.businesses where id = p_business;
  if closed is not null then
    raise exception 'Books are closed through %. Reopen the closed months before resetting', closed;
  end if;

  select count(*) into n_txn from test.transactions where business_id = p_business;
  select count(*) into n_acc from test.accounts where business_id = p_business;

  perform set_config('app.reset_business_id', p_business::text, true);

  -- Children first. Splits and file links also cascade from transactions.
  delete from test.transaction_splits
   where transaction_id in (select id from test.transactions where business_id = p_business);
  delete from test.transaction_files
   where transaction_id in (select id from test.transactions where business_id = p_business);
  delete from test.transactions where business_id = p_business;
  delete from test.reconciliations
   where account_id in (select id from test.accounts where business_id = p_business);
  delete from test.import_batches where business_id = p_business;
  delete from test.mileage_logs where business_id = p_business;
  delete from test.tax_estimates where business_id = p_business;
  delete from test.estimated_payments where business_id = p_business;
  delete from test.period_closes where business_id = p_business;
  delete from test.ai_interactions where business_id = p_business;
  delete from test.categorization_rules where business_id = p_business;
  delete from test.files where business_id = p_business;
  delete from test.payees where business_id = p_business;
  delete from test.bank_connections where business_id = p_business; -- secrets cascade
  delete from test.accounts where business_id = p_business;

  perform set_config('app.reset_business_id', '', true);

  return jsonb_build_object('transactions', n_txn, 'accounts', n_acc);
end $$;

revoke all on function test.reset_business_data(uuid, text) from public, anon;
grant execute on function test.reset_business_data(uuid, text) to authenticated;
