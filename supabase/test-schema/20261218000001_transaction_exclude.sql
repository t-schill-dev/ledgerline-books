-- Generated from supabase/migrations/20261218000001_transaction_exclude.sql for schema "test". Do not edit.
-- Exclude: hide a transaction from lists, totals, tax and reports without deleting it, and bring it
-- back later. Like a delete, it is blocked for reconciled transactions and closed months.
alter table test.transactions add column excluded_at timestamptz;

create or replace function test.guard_reconciled() returns trigger
language plpgsql set search_path = test as $$
begin
  if old.status = 'reconciled' and new.status = 'reconciled' and (
       new.amount is distinct from old.amount or new.txn_date is distinct from old.txn_date
       or new.account_id is distinct from old.account_id
       or (old.deleted_at is null and new.deleted_at is not null)
       or (old.excluded_at is null and new.excluded_at is not null)) then
    raise exception 'This transaction is reconciled. Undo the reconciliation to change its amount, date or account, or to delete or exclude it';
  end if;
  return new;
end $$;

-- Excluded transactions no longer hold up closing a month.
create or replace function test.close_period(p_business uuid, p_through date)
returns test.period_closes
language plpgsql security definer set search_path = test as $$
declare
  b test.businesses;
  expected date;
  waiting integer;
  result test.period_closes;
begin
  select * into b from test.businesses
   where id = p_business and owner_id = auth.uid() for update;
  if not found then raise exception 'Business not found'; end if;

  if p_through is null or p_through <> (date_trunc('month', p_through) + interval '1 month - 1 day')::date then
    raise exception 'Pick the last day of a month';
  end if;
  if p_through > current_date then
    raise exception 'That month has not ended yet';
  end if;
  if b.books_closed_through is not null then
    expected := (date_trunc('month', b.books_closed_through) + interval '2 months - 1 day')::date;
    if p_through <= b.books_closed_through then
      raise exception 'Books are already closed through %', b.books_closed_through;
    end if;
    if p_through <> expected then
      raise exception 'Close the months in order. The next month to close ends %', expected;
    end if;
  end if;

  select count(*) into waiting from test.transactions
   where business_id = p_business and deleted_at is null and excluded_at is null
     and review_status = 'needs_review' and txn_date <= p_through
     and (b.books_closed_through is null or txn_date > b.books_closed_through);
  if waiting > 0 then
    raise exception '% transaction(s) in this period still need review', waiting;
  end if;

  update test.businesses set books_closed_through = p_through where id = p_business;
  insert into test.period_closes (business_id, period_end, closed_by)
    values (p_business, p_through, auth.uid()) returning * into result;
  return result;
end $$;
