-- Generated from supabase/migrations/20261228000004_expected_income.sql for schema "test". Do not edit.
-- Pending (expected) income: money a client has agreed to pay but has not paid yet.
-- It is not income until it arrives, so it never changes the books or the tax figures. It only
-- feeds a "what if all of it arrives" view next to the tax estimate. When the money lands, import
-- the deposit as usual and mark the entry received (or remove it).
create table test.expected_income (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references test.businesses(id) on delete cascade,
  payer text not null check (length(btrim(payer)) between 1 and 120),
  description text,
  amount numeric(12,2) not null check (amount > 0),
  expected_date date,
  status text not null default 'pending' check (status in ('pending', 'received')),
  notes text,
  created_at timestamptz not null default now()
);
create index expected_income_business_idx on test.expected_income (business_id);

alter table test.expected_income enable row level security;
create policy expected_income_own on test.expected_income for all
  using (business_id in (select test.my_business_ids()))
  with check (business_id in (select test.my_business_ids()));
grant select, insert, update, delete on test.expected_income to authenticated;
revoke all on test.expected_income from anon;

create trigger expected_income_audit after insert or update or delete on test.expected_income
  for each row execute function test.audit_row();

do $$
begin
  if to_regprocedure('test.mfa_satisfied()') is not null then
    create policy mfa_required on test.expected_income as restrictive for all to authenticated
      using ((select test.mfa_satisfied())) with check ((select test.mfa_satisfied()));
  end if;
end $$;
