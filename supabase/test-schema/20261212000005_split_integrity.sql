-- Generated from supabase/migrations/20261212000005_split_integrity.sql for schema "test". Do not edit.
-- Split transactions: the lines must add up to the transaction, to the cent.
-- A transaction marked is_split has at least two lines whose amounts sum to its amount;
-- one that is not marked has no lines. The check runs when the change is committed
-- (deferred), so a whole split can be written in one go with set_splits().

alter table test.transaction_splits
  add constraint transaction_splits_use_pct_range check (business_use_pct between 0 and 100) not valid;

-- Per-line rules: same direction as the parent, a category the business may use,
-- and no changes to the lines of a transaction in a closed month.
-- Security definer so it can see whether a category belongs to another business.
create or replace function test.guard_split_row() returns trigger
language plpgsql security definer set search_path = test as $$
declare
  t test.transactions;
  tid uuid := coalesce(new.transaction_id, old.transaction_id);
  closed date;
  cat_business uuid;
begin
  select * into t from test.transactions where id = tid;
  if not found then
    if tg_op = 'DELETE' then return old; end if;
    raise exception 'Transaction not found';
  end if;

  select books_closed_through into closed from test.businesses where id = t.business_id;
  if closed is not null and t.txn_date <= closed then
    raise exception 'Books are closed through %; reopen the period to change this transaction', closed;
  end if;

  if tg_op = 'DELETE' then return old; end if;

  if new.amount = 0 or sign(new.amount) <> sign(t.amount) then
    raise exception 'Each split line needs an amount in the same direction as the transaction';
  end if;
  select business_id into cat_business from test.categories where id = new.category_id;
  if cat_business is not null and cat_business <> t.business_id then
    raise exception 'That category belongs to another business';
  end if;
  return new;
end $$;

create trigger transaction_splits_guard before insert or update or delete on test.transaction_splits
  for each row execute function test.guard_split_row();

-- Totals check, run at commit for every transaction touched.
create or replace function test.check_split_total() returns trigger
language plpgsql set search_path = test as $$
declare
  ids uuid[];
  tid uuid;
  t record;
  n integer;
  total numeric;
begin
  if tg_table_name = 'transactions' then
    ids := array[new.id];
  elsif tg_op = 'INSERT' then
    ids := array[new.transaction_id];
  elsif tg_op = 'DELETE' then
    ids := array[old.transaction_id];
  else
    ids := array[new.transaction_id, old.transaction_id];
  end if;

  foreach tid in array ids loop
    select is_split, amount into t from test.transactions where id = tid;
    if not found then continue; end if;
    select count(*), coalesce(sum(amount), 0) into n, total
      from test.transaction_splits where transaction_id = tid;
    if t.is_split then
      if n < 2 then
        raise exception 'A split transaction needs at least two lines';
      end if;
      if total <> t.amount then
        raise exception 'Split lines add up to % but the transaction is %', total, t.amount;
      end if;
    elsif n > 0 then
      raise exception 'This transaction has split lines but is not marked as split';
    end if;
  end loop;
  return null;
end $$;

create constraint trigger transaction_splits_total
  after insert or update or delete on test.transaction_splits
  deferrable initially deferred for each row execute function test.check_split_total();

create constraint trigger transactions_split_total
  after insert or update of amount, is_split on test.transactions
  deferrable initially deferred for each row execute function test.check_split_total();

-- Replaces all split lines of one transaction in a single step. An empty list removes the split.
-- Runs as the signed-in user, so row-level security and the closed-month lock still apply.
-- p_lines: [{"category_id": "...", "amount": -12.50, "business_use_pct": 100, "memo": "..."}]
create or replace function test.set_splits(p_txn uuid, p_lines jsonb) returns void
language plpgsql set search_path = test as $$
declare
  n integer := coalesce(jsonb_array_length(p_lines), 0);
begin
  if not exists (select 1 from test.transactions where id = p_txn) then
    raise exception 'Transaction not found';
  end if;
  delete from test.transaction_splits where transaction_id = p_txn;
  if n = 0 then
    update test.transactions set is_split = false where id = p_txn and is_split;
    return;
  end if;
  if n < 2 then
    raise exception 'A split transaction needs at least two lines';
  end if;
  insert into test.transaction_splits (transaction_id, category_id, amount, business_use_pct, memo)
    select p_txn, (l->>'category_id')::uuid, (l->>'amount')::numeric,
           coalesce((l->>'business_use_pct')::numeric, 100), nullif(btrim(l->>'memo'), '')
      from jsonb_array_elements(p_lines) as l;
  update test.transactions set is_split = true, review_status = 'reviewed' where id = p_txn;
end $$;

revoke execute on function test.set_splits(uuid, jsonb) from public, anon;
grant execute on function test.set_splits(uuid, jsonb) to authenticated;
revoke execute on function test.guard_split_row() from public, anon, authenticated;
revoke execute on function test.check_split_total() from public, anon, authenticated;
