-- Delete forever: lets the owner erase a transaction they already deleted (for example sample data).
-- Direct deletes by signed-in users and the API stay blocked. Only this function can erase a row,
-- and only when it was deleted first, is not reconciled, and its month is not closed.

create or replace function public.block_hard_delete() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon', 'service_role') then
    raise exception 'Transactions are kept for 7 years. Set deleted_at instead of deleting.';
  end if;
  return old;
end $$;

create or replace function public.delete_transaction_forever(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  t public.transactions;
begin
  select * into t from public.transactions where id = p_id;
  if not found then raise exception 'Transaction not found'; end if;
  if not exists (select 1 from public.businesses where id = t.business_id and owner_id = auth.uid()) then
    raise exception 'Only the owner can delete forever';
  end if;
  if t.deleted_at is null then raise exception 'Delete the transaction first, then delete it forever'; end if;
  if t.status = 'reconciled' then raise exception 'Reconciled. Undo the reconciliation first'; end if;
  -- The closed-month trigger still applies to this delete.
  delete from public.transactions where id = p_id;
end $$;

revoke all on function public.delete_transaction_forever(uuid) from public, anon;
grant execute on function public.delete_transaction_forever(uuid) to authenticated;
