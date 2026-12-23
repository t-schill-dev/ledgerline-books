-- Generated from supabase/migrations/20261212000004_close_period_functions.sql for schema "test". Do not edit.
-- Closing and reopening the books.
-- close_period / reopen_period are the only way to change businesses.books_closed_through.
-- They enforce the order (one month at a time, latest first) and write the audit trail to
-- period_closes. The block_closed_period trigger on transactions does the locking.

-- Signed-in users can no longer edit the audit trail or the lock date directly.
revoke insert, update, delete on test.period_closes from authenticated;

create or replace function test.guard_books_closed_through() returns trigger
language plpgsql set search_path = test as $$
begin
  if new.books_closed_through is distinct from old.books_closed_through
     and current_user in ('authenticated', 'anon') then
    raise exception 'Use close_period or reopen_period to change the closed date';
  end if;
  return new;
end $$;

create trigger businesses_guard_closed_through before update on test.businesses
  for each row execute function test.guard_books_closed_through();

-- Close one month. p_through must be the last day of a month that has ended.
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
   where business_id = p_business and deleted_at is null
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

-- Reopen the latest closed month. A reason is required and is kept on the close record.
create or replace function test.reopen_period(p_business uuid, p_reason text)
returns test.period_closes
language plpgsql security definer set search_path = test as $$
declare
  b test.businesses;
  latest test.period_closes;
  previous date;
begin
  select * into b from test.businesses
   where id = p_business and owner_id = auth.uid() for update;
  if not found then raise exception 'Business not found'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Say why you are reopening the books';
  end if;

  select * into latest from test.period_closes
   where business_id = p_business and reopened_at is null
   order by period_end desc, closed_at desc limit 1;
  if not found then
    if b.books_closed_through is null then raise exception 'There is no closed month to reopen'; end if;
    -- Closed by hand before this function existed: keep a record, then reopen it below.
    insert into test.period_closes (business_id, period_end, closed_by)
      values (p_business, b.books_closed_through, auth.uid()) returning * into latest;
  end if;

  update test.period_closes
     set reopened_at = now(), reopen_reason = btrim(p_reason)
   where id = latest.id returning * into latest;

  select max(period_end) into previous from test.period_closes
   where business_id = p_business and reopened_at is null;
  update test.businesses set books_closed_through = previous where id = p_business;
  return latest;
end $$;

revoke execute on function test.close_period(uuid, date) from public, anon;
revoke execute on function test.reopen_period(uuid, text) from public, anon;
grant execute on function test.close_period(uuid, date) to authenticated;
grant execute on function test.reopen_period(uuid, text) to authenticated;
-- Trigger function, never called directly.
revoke execute on function test.guard_books_closed_through() from public, anon, authenticated;
