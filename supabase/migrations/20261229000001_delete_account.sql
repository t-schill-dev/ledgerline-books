-- Delete account: owner only. The owner chooses what happens to the account's transactions:
--   'keep'   moves them to the catch-all account "No account (to sort)" (made if missing), so
--            nothing is lost and they can be sorted later;
--   'delete' erases them for good with their split lines and file links.
-- Either way the account, its rules and its reconciliations are removed. Refused when any of the
-- account's transactions are reconciled or sit in a closed month, so a finished period never changes.
-- A bank-feed account can be deleted; its bank connection stays (disconnect it separately).

create or replace function public.delete_account(p_account uuid, p_transactions text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.accounts;
  closed date;
  bucket uuid;
  n integer;
begin
  if p_transactions not in ('keep', 'delete') then
    raise exception 'Choose to keep or delete the transactions';
  end if;
  select * into a from public.accounts where id = p_account;
  if a.id is null then raise exception 'Account not found'; end if;
  if auth.uid() is null or not public.i_own_business(a.business_id) then
    raise exception 'Only the owner can delete an account';
  end if;
  if not public.mfa_satisfied() then
    raise exception 'Confirm your sign-in with the authenticator app first';
  end if;
  if a.name = 'No account (to sort)' and p_transactions = 'keep' then
    raise exception 'This is the catch-all account. Delete its transactions or move them first';
  end if;
  if exists (select 1 from public.reconciliations where account_id = a.id)
     or exists (select 1 from public.transactions where account_id = a.id and status = 'reconciled') then
    raise exception 'This account has reconciled activity. Undo the reconciliation first';
  end if;
  select books_closed_through into closed from public.businesses where id = a.business_id;
  if closed is not null and exists (
       select 1 from public.transactions where account_id = a.id and txn_date <= closed) then
    raise exception 'Books are closed through %; reopen the period before deleting this account', closed;
  end if;

  select count(*) into n from public.transactions where account_id = a.id;

  if p_transactions = 'keep' then
    select id into bucket from public.accounts
     where business_id = a.business_id and name = 'No account (to sort)' and id <> a.id
     limit 1;
    if bucket is null then
      insert into public.accounts (business_id, name, type, source, opening_balance, is_active)
      values (a.business_id, 'No account (to sort)', 'checking', 'manual', 0, true)
      returning id into bucket;
    end if;
    update public.transactions set account_id = bucket, updated_at = now() where account_id = a.id;
    update public.import_batches set account_id = bucket where account_id = a.id;
  else
    perform set_config('app.reset_business_id', a.business_id::text, true);
    delete from public.transaction_splits
     where transaction_id in (select id from public.transactions where account_id = a.id);
    delete from public.transaction_files
     where transaction_id in (select id from public.transactions where account_id = a.id);
    delete from public.transactions where account_id = a.id;
    perform set_config('app.reset_business_id', '', true);
  end if;

  delete from public.accounts where id = a.id; -- rules, reconciliations and import batches cascade

  return jsonb_build_object('transactions', n, 'mode', p_transactions);
end $$;

revoke all on function public.delete_account(uuid, text) from public, anon;
grant execute on function public.delete_account(uuid, text) to authenticated;
