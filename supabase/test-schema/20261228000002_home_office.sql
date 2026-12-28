-- Generated from supabase/migrations/20261228000002_home_office.sql for schema "test". Do not edit.
-- Home office (business use of home), worked out by the share of the home used for business.
--
-- home_office_plans: one row per business and tax year. It holds the office and home size, the
-- method, and twelve months of expected (estimated) rent, utilities, and internet + renters
-- insurance. The "actual" amounts come from transactions tagged below, so nothing is typed twice.
--
-- transactions.home_expense_kind: marks a bill as a home expense ('rent', 'utilities' or 'other').
-- A tagged bill is counted by the home office worksheet instead of its own category, so it is never
-- deducted twice. It keeps its category, receipt files and date.
create table test.home_office_plans (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references test.businesses(id) on delete cascade,
  year integer not null check (year between 2000 and 2100),
  method text not null default 'actual' check (method in ('actual', 'simplified')),
  office_sqft numeric(8,2) not null default 0 check (office_sqft >= 0),
  home_sqft numeric(8,2) not null default 0 check (home_sqft >= 0),
  -- Twelve objects: { in_business, est_rent, est_utilities, est_other }.
  months jsonb not null default '[]'::jsonb check (jsonb_typeof(months) = 'array' and jsonb_array_length(months) <= 12),
  created_at timestamptz not null default now(),
  unique (business_id, year)
);

alter table test.home_office_plans enable row level security;
create policy home_office_plans_own on test.home_office_plans for all
  using (business_id in (select test.my_business_ids()))
  with check (business_id in (select test.my_business_ids()));
grant select, insert, update, delete on test.home_office_plans to authenticated;
revoke all on test.home_office_plans from anon;

create trigger home_office_plans_audit after insert or update or delete on test.home_office_plans
  for each row execute function test.audit_row();

-- Same two-step sign-in rule as the other tables (skipped where the function does not exist).
do $$
begin
  if to_regprocedure('test.mfa_satisfied()') is not null then
    create policy mfa_required on test.home_office_plans as restrictive for all to authenticated
      using ((select test.mfa_satisfied())) with check ((select test.mfa_satisfied()));
  end if;
end $$;

alter table test.transactions
  add column home_expense_kind text check (home_expense_kind in ('rent', 'utilities', 'other'));
