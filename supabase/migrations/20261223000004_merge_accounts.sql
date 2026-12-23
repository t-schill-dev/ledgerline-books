-- Merge a hand-made or CSV account into a bank-feed account. The bank feed is the source of truth:
-- when a CSV or manual transaction matches a bank transaction (same amount, date within 3 days),
-- the bank transaction is kept and takes over what the owner already decided about the other
-- one (category, payee, memo, reviewed, recurring); the CSV copy is deleted the soft way
-- (deleted_at). Everything else moves over, so older history that the bank no longer sends stays.
-- The merged account keeps the owner's name and starting balance. Owner only.

create or replace function public.merge_accounts(p_from uuid, p_into uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  f public.accounts;
  t public.accounts;
  closed date;
  r public.transactions;
  b public.transactions;
  used uuid[] := '{}';
  moved integer := 0;
  dropped integer := 0;
begin
  select * into f from public.accounts where id = p_from;
  select * into t from public.accounts where id = p_into;
  if f.id is null or t.id is null then raise exception 'Account not found'; end if;
  if f.id = t.id then raise exception 'Choose two different accounts'; end if;
  if f.business_id <> t.business_id then raise exception 'Both accounts must be in the same business'; end if;
  if not exists (select 1 from public.businesses where id = f.business_id and owner_id = auth.uid()) then
    raise exception 'Only the owner can merge accounts';
  end if;
  if t.bank_connection_id is null then
    raise exception 'Merge into a bank-feed account. The account being merged away must be the CSV or manual one';
  end if;
  if f.bank_connection_id is not null then
    raise exception 'A bank-feed account cannot be merged away';
  end if;
  if exists (select 1 from public.reconciliations where account_id = f.id)
     or exists (select 1 from public.transactions where account_id = f.id and status = 'reconciled') then
    raise exception 'That account has reconciled activity. Undo the reconciliation first';
  end if;
  select books_closed_through into closed from public.businesses where id = f.business_id;
  if closed is not null and exists (
       select 1 from public.transactions where account_id = f.id and txn_date <= closed) then
    raise exception 'Books are closed through %; reopen the period before merging', closed;
  end if;

  -- Match each CSV or manual transaction to the closest unmatched bank transaction.
  for r in
    select * from public.transactions
     where account_id = f.id and deleted_at is null and not is_split
     order by txn_date, created_at
  loop
    select * into b from public.transactions
     where account_id = t.id and source = 'bank_feed' and deleted_at is null
       and amount = r.amount and abs(txn_date - r.txn_date) <= 3
       and not (id = any(used))
     order by abs(txn_date - r.txn_date), txn_date
     limit 1;
    if b.id is not null then
      used := used || b.id;
      update public.transactions set
        category_id = coalesce(b.category_id, r.category_id),
        payee_id = coalesce(b.payee_id, r.payee_id),
        payee_name = coalesce(b.payee_name, r.payee_name),
        type = coalesce(b.type, r.type),
        business_use_pct = case when b.category_id is null then r.business_use_pct else b.business_use_pct end,
        memo = coalesce(b.memo, r.memo),
        is_recurring = b.is_recurring or r.is_recurring,
        review_status = case when b.review_status = 'needs_review' then r.review_status else b.review_status end,
        updated_at = now()
       where id = b.id;
      update public.transactions set deleted_at = now(), updated_at = now() where id = r.id;
      dropped := dropped + 1;
    end if;
    b := null;
  end loop;

  select count(*) into moved from public.transactions where account_id = f.id;
  update public.transactions set account_id = t.id where account_id = f.id;
  update public.import_batches set account_id = t.id where account_id = f.id;
  update public.categorization_rules set account_id = t.id where account_id = f.id;

  update public.accounts set
    name = f.name,
    opening_balance = case when f.opening_balance <> 0 or f.opening_balance_date is not null
                           then f.opening_balance else t.opening_balance end,
    opening_balance_date = case when f.opening_balance <> 0 or f.opening_balance_date is not null
                                then f.opening_balance_date else t.opening_balance_date end
   where id = t.id;
  delete from public.accounts where id = f.id;

  return jsonb_build_object('moved', moved, 'duplicates_removed', dropped);
end $$;

revoke all on function public.merge_accounts(uuid, uuid) from public, anon;
grant execute on function public.merge_accounts(uuid, uuid) to authenticated;
