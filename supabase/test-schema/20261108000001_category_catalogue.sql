-- Generated from supabase/migrations/20261108000001_category_catalogue.sql for schema "test". Do not edit.
-- Category catalogue and per-business category choices.
--
-- System categories are shared rows, so a business can't change them directly.
-- category_preferences holds each business's choices for a system category:
-- whether it is turned on, a display name and a default business-use share.
-- The deductible share and tax line stay as the IRS sets them.
--
-- categories.is_default marks the recommended set that starts turned on.
-- The catalogue rows below start turned off; a business turns on what it needs.

alter table test.categories add column is_default boolean not null default true;

create table test.category_preferences (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references test.businesses(id) on delete cascade,
  category_id uuid not null references test.categories(id) on delete cascade,
  enabled boolean not null,
  name text check (name is null or length(btrim(name)) between 1 and 80),
  default_business_use_pct numeric(5,2) check (default_business_use_pct between 0 and 100),
  created_at timestamptz not null default now(),
  unique (business_id, category_id)
);
create index category_preferences_category_idx on test.category_preferences (category_id);

alter table test.category_preferences enable row level security;
create policy category_preferences_own on test.category_preferences for all
  using (business_id in (select test.my_business_ids()))
  with check (
    business_id in (select test.my_business_ids())
    and category_id in (select id from test.categories where business_id is null)
  );

grant select, insert, update, delete on test.category_preferences to authenticated;
revoke all on test.category_preferences from anon;

create trigger category_preferences_audit after insert or update or delete on test.category_preferences
  for each row execute function test.audit_row();

-- Custom categories keep their tax treatment in range.
alter table test.categories
  add constraint categories_deductible_pct_range check (deductible_pct between 0 and 100),
  add constraint categories_business_use_pct_range check (default_business_use_pct between 0 and 100);

-- Catalogue: more specific categories, each under the Schedule C line of its parent.
insert into test.categories (id, parent_id, code, name, kind, schedule_c_line, form_1120s_line, deductible_pct, default_business_use_pct, notes, sort_order, is_system, is_default) values
  ('7220c0f6-6d39-f41b-978c-121bea9276ed', 'b15c0fdc-b8b2-dcef-7ba8-4af4cb50937c', 'product_sales', 'Product sales', 'income', '1', '1a', 100, 100, 'Sales of goods you make or resell', 1, true, false),
  ('1fc3d791-dc87-59fb-f864-3cb88531bece', 'b15c0fdc-b8b2-dcef-7ba8-4af4cb50937c', 'service_revenue', 'Service revenue', 'income', '1', '1a', 100, 100, 'Fees for work and services', 1, true, false),
  ('df3b572b-4535-af9a-b602-1f3517388990', 'b15c0fdc-b8b2-dcef-7ba8-4af4cb50937c', 'affiliate_income', 'Affiliate and referral income', 'income', '1', '1a', 100, 100, 'Often reported on 1099-NEC or 1099-MISC', 1, true, false),
  ('9a4c4f25-15a1-f743-817c-c74226f238d0', 'b3d99df8-eee3-1fa7-7e50-d31f7ed4d9cd', 'materials', 'Materials and parts', 'cogs', '4', '2', 100, 100, 'Raw materials that go into products you sell', 5, true, false),
  ('d769a317-0870-f2ec-5587-082a13708e29', 'b3d99df8-eee3-1fa7-7e50-d31f7ed4d9cd', 'freight_in', 'Freight and packaging', 'cogs', '4', '2', 100, 100, 'Shipping to you and packaging for products sold', 5, true, false),
  ('6df67a1d-1ba0-8a4e-48de-e86859235fa6', 'bcb7ec1e-d96b-2050-bb9e-af9f979ff871', 'online_ads', 'Online ads', 'expense', '8', '16', 100, 100, 'Google, Meta and other ad platforms', 6, true, false),
  ('bc40275b-ae1a-8f31-556c-da0004ca4c78', 'bcb7ec1e-d96b-2050-bb9e-af9f979ff871', 'printing', 'Printing and signage', 'expense', '8', '16', 100, 100, 'Business cards, flyers, banners', 6, true, false),
  ('57f0c421-d729-a070-ed64-d8f4f5f22337', '6f948048-59fc-7c47-b958-2deb6bcac794', 'parking_tolls', 'Parking and tolls', 'expense', '9', '19', 100, 100, 'Deductible with either the mileage or actual-cost method', 7, true, false),
  ('252772be-4c91-e996-bc48-c2df5b32191c', '6f948048-59fc-7c47-b958-2deb6bcac794', 'fuel', 'Fuel', 'expense', '9', '19', 100, 100, 'Only with the actual-cost method, not with standard mileage', 7, true, false),
  ('1cf94bb7-a045-18ec-abdc-95071e0836de', '6f948048-59fc-7c47-b958-2deb6bcac794', 'vehicle_insurance', 'Vehicle insurance and repairs', 'expense', '9', '19', 100, 100, 'Only with the actual-cost method, not with standard mileage', 7, true, false),
  ('0662621b-ba43-27f6-0df5-420f09a01991', 'cd44ff74-71ed-a388-47f7-67e2bd17c967', 'bookkeeping', 'Bookkeeping and tax preparation', 'expense', '17', '19', 100, 100, 'CPA, enrolled agent, bookkeeper, tax software', 15, true, false),
  ('1f21d435-3233-48c9-4449-6719bc33abf8', 'cd44ff74-71ed-a388-47f7-67e2bd17c967', 'attorney', 'Attorney fees', 'expense', '17', '19', 100, 100, 'Business legal work only', 15, true, false),
  ('4e9efda1-52ac-047b-ce5c-5cf2cf23f701', '8ede5130-6514-0944-c801-d499629bd681', 'postage', 'Postage and shipping', 'expense', '18', '19', 100, 100, 'Stamps, couriers, shipping to customers', 16, true, false),
  ('c76aac6e-154a-b4e4-a3a8-74c9c539be44', 'b0760c3b-e688-1cff-2660-c3340b600a3c', 'coworking', 'Coworking membership', 'expense', '20b', '11', 100, 100, null, 19, true, false),
  ('b840153d-372e-2fc0-9cbd-968ae6b484d9', '7cd4707f-e506-2c22-9ed9-01608fc1a1a6', 'small_tools', 'Small tools and equipment', 'expense', '22', '19', 100, 100, 'Items under the $2,500 de minimis amount', 21, true, false),
  ('517285ce-4851-5f72-789c-4acd02e14ceb', '7cd4707f-e506-2c22-9ed9-01608fc1a1a6', 'uniforms', 'Uniforms and protective gear', 'expense', '22', '19', 100, 100, 'Only clothing not suitable for everyday wear', 21, true, false),
  ('e55f4491-b1ca-1395-e33e-9e98c90a3e16', 'a9b6eb9d-b648-6bff-27ae-c80089ffd6ab', 'licenses_permits', 'Licenses and permits', 'expense', '23', '12', 100, 100, 'State and local business licenses, annual LLC fees', 22, true, false),
  ('bae96d6f-e8ca-6871-483f-b62f222fea1f', '8f9f32c2-ea9e-60f0-15d7-a174aed9cc40', 'airfare', 'Airfare', 'expense', '24a', '19', 100, 100, null, 23, true, false),
  ('e6a24fc0-348a-e6a1-d5bd-0bb67cf685ea', '8f9f32c2-ea9e-60f0-15d7-a174aed9cc40', 'lodging', 'Lodging', 'expense', '24a', '19', 100, 100, null, 23, true, false),
  ('7c49dc03-709e-ebe4-23a8-74e0fac6586b', 'f3a47507-d2fe-4095-e582-772b85819811', 'travel_meals', 'Meals while traveling', 'expense', '24b', '19', 50, 100, '50% deductible; overnight business trips', 24, true, false),
  ('3e312d4c-16bd-8954-5464-be7e12f982bd', 'f3a47507-d2fe-4095-e582-772b85819811', 'client_meals', 'Client meals', 'expense', '24b', '19', 50, 100, '50% deductible; record who attended and the business purpose', 24, true, false),
  ('11d06a0c-55e5-8834-a969-840073046cc5', '83f17dec-aa62-63ee-ab96-553f3c895187', 'website_hosting', 'Website and hosting', 'expense', '27a', '19', 100, 100, 'Hosting, domains, site builders', 28, true, false),
  ('d00747ce-abf6-e7ea-6277-280fd14afa7b', '48bbfe62-a547-5dde-c342-19cdaed42f67', 'cell_phone', 'Cell phone', 'expense', '27a', '19', 100, 50, 'Mixed use; set the business share', 30, true, false),
  ('cc97d35d-ee75-e06f-0d3f-db61972745f5', '181587f6-4593-c0f6-531e-b579db3dc491', 'conferences', 'Conferences and workshops', 'expense', '27a', '19', 100, 100, 'Registration fees; travel goes under Travel', 31, true, false),
  ('1ef74031-1fe3-b7c9-ef55-1fc1d4e91672', '181587f6-4593-c0f6-531e-b579db3dc491', 'books_publications', 'Books and publications', 'expense', '27a', '19', 100, 100, 'Trade journals, reference books', 31, true, false),
  ('db44468b-0304-fc8a-c46d-eaef01b67072', null, 'gifts', 'Business gifts', 'expense', '27a', '19', 100, 100, 'Deduction limited to $25 per recipient per year', 32, true, false),
  ('adbaf12a-4d0c-3cfa-e9df-e7f2c2d21ab4', null, 'bad_debts', 'Bad debts', 'expense', '27a', '19', 100, 100, 'Accrual method only: invoices already counted as income', 32, true, false),
  ('524a0bd5-3a99-7f2e-19cd-5c5bb0061699', null, 'health_insurance_owner', 'Owner health insurance', 'non_pl', 'Form 1040 Schedule 1', null, 0, 100, 'Self-employed health insurance deduction, not a Schedule C expense', 38, true, false),
  ('3b2863c2-9bbe-8e1e-fac3-24c9c80ce557', null, 'charity', 'Charitable donations', 'non_pl', 'Schedule A', null, 0, 100, 'Personal itemized deduction for sole proprietors, not a business expense', 38, true, false),
  ('aee34553-b796-c28c-578a-122b1209b417', null, 'sales_tax', 'Sales tax collected', 'non_pl', null, null, 0, 100, 'Sales tax you collect and pay to the state; kept out of income', 39, true, false)
on conflict (id) do nothing;
