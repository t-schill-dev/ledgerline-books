-- Reconciliation: match an account against a bank statement.
-- A reconciliation record stores the statement date and ending balance; the transactions it
-- cleared get status 'reconciled' and point back to it. Only the latest one can be undone.

create table public.reconciliations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  statement_date date not null,
  statement_ending_balance numeric(14,2) not null,
  cleared_count integer not null check (cleared_count >= 0),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  undone_at timestamptz
);
create index reconciliations_account_idx on public.reconciliations (account_id, statement_date desc);

alter table public.reconciliations enable row level security;
create policy reconciliations_own on public.reconciliations for select
  using (business_id in (select public.my_business_ids()));
-- Written only by reconcile_account / undo_reconciliation.
revoke all on public.reconciliations from anon;
grant select on public.reconciliations to authenticated;

alter table public.transactions
  add column reconciliation_id uuid references public.reconciliations(id) on delete set null;

-- A reconciled transaction keeps its amount, date and account until the reconciliation is undone.
create or replace function public.guard_reconciled() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.status = 'reconciled' and new.status = 'reconciled' and (
       new.amount is distinct from old.amount or new.txn_date is distinct from old.txn_date
       or new.account_id is distinct from old.account_id
       or (old.deleted_at is null and new.deleted_at is not null)) then
    raise exception 'This transaction is reconciled. Undo the reconciliation to change its amount, date or account, or to delete it';
  end if;
  return new;
end $$;

create trigger transactions_guard_reconciled before update on public.transactions
  for each row execute function public.guard_reconciled();

-- Both functions run as the owner of the table (the app cannot write it directly) and check
-- that the account belongs to the signed-in user.

-- Marks the ticked transactions as reconciled. The statement balance must equal the account's
-- opening balance plus everything already reconciled plus the ticked transactions, to the cent.
create or replace function public.reconcile_account(
  p_account uuid, p_statement_date date, p_ending_balance numeric, p_txn_ids uuid[])
returns public.reconciliations
language plpgsql security definer set search_path = public as $$
declare
  a public.accounts;
  last_date date;
  found_count integer;
  ticked numeric;
  already numeric;
  diff numeric;
  result public.reconciliations;
begin
  select * into a from public.accounts
   where id = p_account and business_id in (select public.my_business_ids()) for update;
  if not found then raise exception 'Account not found'; end if;
  if p_statement_date is null or p_ending_balance is null then
    raise exception 'Enter the statement date and ending balance';
  end if;
  if p_statement_date > current_date then raise exception 'The statement date is in the future'; end if;

  select max(statement_date) into last_date from public.reconciliations
   where account_id = p_account and undone_at is null;
  if last_date is not null and p_statement_date <= last_date then
    raise exception 'This account is already reconciled through %', last_date;
  end if;

  select count(*), coalesce(sum(amount), 0) into found_count, ticked
    from public.transactions
   where account_id = p_account and id = any(coalesce(p_txn_ids, '{}'))
     and deleted_at is null and status <> 'reconciled' and txn_date <= p_statement_date;
  if found_count <> coalesce(array_length(p_txn_ids, 1), 0) then
    raise exception 'Some ticked transactions are not available to reconcile';
  end if;

  select coalesce(sum(amount), 0) into already from public.transactions
   where account_id = p_account and deleted_at is null and status = 'reconciled';

  diff := p_ending_balance - (a.opening_balance + already + ticked);
  if diff <> 0 then
    raise exception 'The difference is % and must be 0.00 to mark this reconciled', diff;
  end if;

  insert into public.reconciliations
    (business_id, account_id, statement_date, statement_ending_balance, cleared_count, created_by)
    values (a.business_id, p_account, p_statement_date, p_ending_balance, found_count, auth.uid())
    returning * into result;
  update public.transactions set status = 'reconciled', reconciliation_id = result.id
   where id = any(coalesce(p_txn_ids, '{}'));
  update public.accounts set last_reconciled_date = p_statement_date where id = p_account;
  return result;
end $$;

-- Undoes the latest reconciliation of an account.
create or replace function public.undo_reconciliation(p_reconciliation uuid)
returns public.reconciliations
language plpgsql security definer set search_path = public as $$
declare
  r public.reconciliations;
  newer integer;
  previous date;
begin
  select * into r from public.reconciliations
   where id = p_reconciliation and business_id in (select public.my_business_ids()) for update;
  if not found then raise exception 'Reconciliation not found'; end if;
  if r.undone_at is not null then raise exception 'This reconciliation was already undone'; end if;
  select count(*) into newer from public.reconciliations
   where account_id = r.account_id and undone_at is null
     and (statement_date > r.statement_date
          or (statement_date = r.statement_date and created_at > r.created_at));
  if newer > 0 then raise exception 'Only the latest reconciliation can be undone'; end if;

  update public.transactions set status = 'posted', reconciliation_id = null
   where reconciliation_id = r.id;
  update public.reconciliations set undone_at = now() where id = r.id returning * into r;
  select max(statement_date) into previous from public.reconciliations
   where account_id = r.account_id and undone_at is null;
  update public.accounts set last_reconciled_date = previous where id = r.account_id;
  return r;
end $$;

revoke execute on function public.reconcile_account(uuid, date, numeric, uuid[]) from public, anon;
revoke execute on function public.undo_reconciliation(uuid) from public, anon;
grant execute on function public.reconcile_account(uuid, date, numeric, uuid[]) to authenticated;
grant execute on function public.undo_reconciliation(uuid) to authenticated;
revoke execute on function public.guard_reconciled() from public, anon, authenticated;
