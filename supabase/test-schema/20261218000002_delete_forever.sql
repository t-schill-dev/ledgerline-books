-- Generated from supabase/migrations/20261218000002_delete_forever.sql for schema "test". Do not edit.
-- Delete forever: lets the owner erase a transaction they already deleted (for example sample data).
-- Direct deletes by signed-in users and the API stay blocked. Only this function can erase a row,
-- and only when it was deleted first, is not reconciled, and its month is not closed.

create or replace function test.block_hard_delete() returns trigger
language plpgsql as $$
begin
  -- Only delete_transaction_forever() sets this, for the one row it is erasing.
  if coalesce(current_setting('app.delete_forever_id', true), '') = old.id::text then
    return old;
  end if;
  raise exception 'Transactions are kept for 7 years. Set deleted_at instead of deleting.';
end $$;

create or replace function test.delete_transaction_forever(p_id uuid)
returns void
language plpgsql security definer set search_path = test as $$
declare
  t test.transactions;
begin
  select * into t from test.transactions where id = p_id;
  if not found then raise exception 'Transaction not found'; end if;
  if not exists (select 1 from test.businesses where id = t.business_id and owner_id = auth.uid()) then
    raise exception 'Only the owner can delete forever';
  end if;
  if t.deleted_at is null then raise exception 'Delete the transaction first, then delete it forever'; end if;
  if t.status = 'reconciled' then raise exception 'Reconciled. Undo the reconciliation first'; end if;
  -- The closed-month trigger still applies to this delete.
  perform set_config('app.delete_forever_id', p_id::text, true);
  delete from test.transactions where id = p_id;
  perform set_config('app.delete_forever_id', '', true);
end $$;

revoke all on function test.delete_transaction_forever(uuid) from public, anon;
grant execute on function test.delete_transaction_forever(uuid) to authenticated;
