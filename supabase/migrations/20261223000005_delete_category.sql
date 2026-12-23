-- Delete one of the business's own categories, moving everything that uses it to another
-- category of the same kind first (transactions, splits, rules, receipts, default payee
-- category). Standard categories are shared and cannot be deleted; they are turned off instead.
-- Owner only. Moving a transaction in a closed month is refused by the existing closed-month rule.

create or replace function public.delete_category(p_category uuid, p_move_to uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c public.categories;
  m public.categories;
  n_txn integer := 0;
  n_split integer := 0;
  n_rule integer := 0;
  n_file integer := 0;
begin
  select * into c from public.categories where id = p_category;
  if c.id is null then raise exception 'Category not found'; end if;
  if c.business_id is null or c.is_system then
    raise exception 'Standard categories can only be turned off';
  end if;
  if not exists (select 1 from public.businesses where id = c.business_id and owner_id = auth.uid()) then
    raise exception 'Only the owner can delete categories';
  end if;

  select
    (select count(*) from public.transactions
      where category_id = c.id or suggested_category_id = c.id or ai_category_id = c.id),
    (select count(*) from public.transaction_splits where category_id = c.id),
    (select count(*) from public.categorization_rules where set_category_id = c.id),
    (select count(*) from public.files where category_id = c.id)
  into n_txn, n_split, n_rule, n_file;

  if n_txn + n_split + n_rule + n_file > 0 then
    if p_move_to is null then
      raise exception '% is in use. Choose a category to move its items to', c.name;
    end if;
    select * into m from public.categories where id = p_move_to;
    if m.id is null or m.id = c.id then raise exception 'Choose a different category to move to'; end if;
    if m.business_id is not null and m.business_id <> c.business_id then
      raise exception 'Choose a category from this business';
    end if;
    if m.kind <> c.kind then
      raise exception 'Choose a category of the same kind (%)', c.kind;
    end if;
    if exists (select 1 from public.transactions t join public.businesses b on b.id = t.business_id
                where (t.category_id = c.id or t.suggested_category_id = c.id or t.ai_category_id = c.id)
                  and b.books_closed_through is not null and t.txn_date <= b.books_closed_through) then
      raise exception 'Some of its transactions are in a closed month; reopen the period first';
    end if;

    update public.transactions set category_id = m.id where business_id = c.business_id and category_id = c.id;
    update public.transactions set suggested_category_id = m.id where business_id = c.business_id and suggested_category_id = c.id;
    update public.transactions set ai_category_id = m.id where business_id = c.business_id and ai_category_id = c.id;
    update public.transaction_splits set category_id = m.id where category_id = c.id;
    update public.categorization_rules set set_category_id = m.id where set_category_id = c.id;
    update public.files set category_id = m.id where category_id = c.id;
    update public.payees set default_category_id = m.id where default_category_id = c.id;
  end if;

  delete from public.categories where id = c.id;
  return jsonb_build_object('transactions', n_txn, 'splits', n_split, 'rules', n_rule, 'files', n_file);
end $$;

revoke all on function public.delete_category(uuid, uuid) from public, anon;
grant execute on function public.delete_category(uuid, uuid) to authenticated;
