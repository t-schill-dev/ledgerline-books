-- Generated from supabase/migrations/20261228000003_fixed_assets.sql for schema "test". Do not edit.
-- Fixed assets and depreciation.
--
-- fixed_assets: equipment the business owns and depreciates over several years (a computer, a
-- camera). The yearly amount is worked out in the app from these fields:
--   cost            what it cost
--   fmv_at_service  value on the day it was placed in business use, only for an item bought
--                   personally earlier; the depreciable amount is the lower of cost and this value
--   business_use_pct  share used for the business
--   method          'macrs5' (5-year property, half-year convention) or 'section179' (all in the
--                   year it was placed in service)
-- transactions.fixed_asset_id links the purchase, so it is not also deducted as a normal expense.
create table test.fixed_assets (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references test.businesses(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  date_acquired date not null,
  cost numeric(12,2) not null check (cost >= 0),
  placed_in_service date not null,
  fmv_at_service numeric(12,2) check (fmv_at_service is null or fmv_at_service >= 0),
  business_use_pct numeric(5,2) not null default 100 check (business_use_pct between 0 and 100),
  method text not null default 'macrs5' check (method in ('macrs5', 'section179')),
  notes text,
  created_at timestamptz not null default now(),
  check (placed_in_service >= date_acquired or fmv_at_service is not null)
);
create index fixed_assets_business_idx on test.fixed_assets (business_id);

alter table test.fixed_assets enable row level security;
create policy fixed_assets_own on test.fixed_assets for all
  using (business_id in (select test.my_business_ids()))
  with check (business_id in (select test.my_business_ids()));
grant select, insert, update, delete on test.fixed_assets to authenticated;
revoke all on test.fixed_assets from anon;

create trigger fixed_assets_audit after insert or update or delete on test.fixed_assets
  for each row execute function test.audit_row();

do $$
begin
  if to_regprocedure('test.mfa_satisfied()') is not null then
    create policy mfa_required on test.fixed_assets as restrictive for all to authenticated
      using ((select test.mfa_satisfied())) with check ((select test.mfa_satisfied()));
  end if;
end $$;

alter table test.transactions
  add column fixed_asset_id uuid references test.fixed_assets (id) on delete set null;
create index transactions_fixed_asset_idx on test.transactions (fixed_asset_id)
  where fixed_asset_id is not null;
