-- Generated from supabase/migrations/20261223000006_remove_catalogue_category.sql for schema "test". Do not edit.
-- Remove a catalogue or recommended category from one business's list. These rows are shared,
-- so nothing is deleted: the business's preference row is marked removed (and off), after
-- everything of this business that uses the category moves to another category of the same kind.
-- Owner only. A removed category can be restored by clearing the flag.

alter table test.category_preferences add column removed boolean not null default false;

create or replace function test.remove_category(p_business uuid, p_category uuid, p_move_to uuid default null)
returns jsonb
language plpgsql security definer set search_path = test as $$
declare
  c test.categories;
  m test.categories;
  n integer;
begin
  if not exists (select 1 from test.businesses where id = p_business and owner_id = auth.uid()) then
    raise exception 'Only the owner can remove categories';
  end if;
  select * into c from test.categories where id = p_category;
  if c.id is null or c.business_id is not null then
    raise exception 'Only catalogue and recommended categories can be removed this way';
  end if;
  if c.code in ('revenue', 'uncategorized', 'transfer', 'owner_contribution', 'owner_draw', 'estimated_tax') then
    raise exception '% is always on', c.name;
  end if;

  select
    (select count(*) from test.transactions where business_id = p_business
      and (category_id = c.id or suggested_category_id = c.id or ai_category_id = c.id))
    + (select count(*) from test.transaction_splits s join test.transactions t on t.id = s.transaction_id
        where t.business_id = p_business and s.category_id = c.id)
    + (select count(*) from test.categorization_rules where business_id = p_business and set_category_id = c.id)
    + (select count(*) from test.files where business_id = p_business and category_id = c.id)
  into n;

  if n > 0 then
    if p_move_to is null then
      raise exception '% is in use. Choose a category to move its items to', c.name;
    end if;
    select * into m from test.categories where id = p_move_to;
    if m.id is null or m.id = c.id then raise exception 'Choose a different category to move to'; end if;
    if m.business_id is not null and m.business_id <> p_business then
      raise exception 'Choose a category from this business';
    end if;
    if m.kind <> c.kind then raise exception 'Choose a category of the same kind (%)', c.kind; end if;
    if exists (select 1 from test.transactions t join test.businesses b on b.id = t.business_id
                where t.business_id = p_business
                  and (t.category_id = c.id or t.suggested_category_id = c.id or t.ai_category_id = c.id)
                  and b.books_closed_through is not null and t.txn_date <= b.books_closed_through)
       or exists (select 1 from test.transaction_splits s join test.transactions t on t.id = s.transaction_id
                join test.businesses b on b.id = t.business_id
                where t.business_id = p_business and s.category_id = c.id
                  and b.books_closed_through is not null and t.txn_date <= b.books_closed_through) then
      raise exception 'Some of its transactions are in a closed month; reopen the period first';
    end if;

    update test.transactions set category_id = m.id where business_id = p_business and category_id = c.id;
    update test.transactions set suggested_category_id = m.id where business_id = p_business and suggested_category_id = c.id;
    update test.transactions set ai_category_id = m.id where business_id = p_business and ai_category_id = c.id;
    update test.transaction_splits s set category_id = m.id
      from test.transactions t where t.id = s.transaction_id and t.business_id = p_business and s.category_id = c.id;
    update test.categorization_rules set set_category_id = m.id where business_id = p_business and set_category_id = c.id;
    update test.files set category_id = m.id where business_id = p_business and category_id = c.id;
    update test.payees set default_category_id = m.id where business_id = p_business and default_category_id = c.id;
  end if;

  insert into test.category_preferences (business_id, category_id, enabled, removed)
    values (p_business, c.id, false, true)
    on conflict (business_id, category_id) do update set enabled = false, removed = true;
  return jsonb_build_object('moved', n);
end $$;

revoke all on function test.remove_category(uuid, uuid, uuid) from public, anon;
grant execute on function test.remove_category(uuid, uuid, uuid) to authenticated;
