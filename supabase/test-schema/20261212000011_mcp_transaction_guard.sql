-- Generated from supabase/migrations/20261212000011_mcp_transaction_guard.sql for schema "test". Do not edit.
-- Transactions that arrive through the claude.ai connector always wait for the owner, and the
-- connector's service role can never change a transaction beyond adding a suggestion.
-- This holds even if the worker has a bug: it is enforced here, in the database.

create or replace function test.guard_mcp_transactions() returns trigger
language plpgsql set search_path = test as $$
begin
  if tg_op = 'INSERT' and new.source = 'mcp' then
    new.status := 'pending';
    new.review_status := 'needs_review';
    new.category_id := null;
    new.is_split := false;
  elsif tg_op = 'UPDATE' and current_user = 'service_role' then
    if (to_jsonb(new) - 'ai_category_id' - 'ai_confidence' - 'ai_reason' - 'updated_at')
       is distinct from
       (to_jsonb(old) - 'ai_category_id' - 'ai_confidence' - 'ai_reason' - 'updated_at') then
      raise exception 'The connector can only add suggestions to transactions';
    end if;
    if old.review_status <> 'needs_review' then
      raise exception 'The connector cannot change a transaction that is already reviewed';
    end if;
  end if;
  return new;
end $$;

create trigger transactions_guard_mcp before insert or update on test.transactions
  for each row execute function test.guard_mcp_transactions();
revoke execute on function test.guard_mcp_transactions() from public, anon, authenticated;
