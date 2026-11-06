-- Ledgerline Books: core schema (20 tables).
-- Amounts are numeric(14,2): positive = money in, negative = money out.
-- Every business table carries business_id and is protected by row-level security.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- business and accounts

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  filing_status text not null default 'single' check (filing_status in ('single','mfj','mfs','hoh')),
  state char(2),
  state_tax_rate numeric(5,4) not null default 0,
  prior_year_tax numeric(14,2),
  prior_year_agi numeric(14,2),
  other_income_estimate numeric(14,2) not null default 0,
  created_at timestamptz not null default now()
);

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  legal_name text not null,
  entity_type text not null default 'smllc' check (entity_type in ('sole_prop','smllc','multi_llc','s_corp','c_corp')),
  tax_form text not null default 'schedule_c' check (tax_form in ('schedule_c','1065','1120s','1120')),
  ein_secret_id uuid,
  accounting_method text not null default 'cash' check (accounting_method in ('cash','accrual')),
  fiscal_year_start_month smallint not null default 1 check (fiscal_year_start_month between 1 and 12),
  naics_code text,
  is_sstb boolean not null default false,
  books_closed_through date,
  setup_completed_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.bank_connections (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  provider text not null check (provider in ('teller','plaid','simplefin')),
  provider_enrollment_id text,
  access_token_secret_id uuid,
  institution_name text,
  status text not null default 'active' check (status in ('active','needs_reauth','disconnected','error')),
  sync_cursor text,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  type text not null check (type in ('checking','savings','credit_card','loan','cash','payment_processor','asset','equity')),
  institution_name text,
  mask_last4 char(4),
  currency char(3) not null default 'USD',
  opening_balance numeric(14,2) not null default 0,
  opening_balance_date date,
  current_balance numeric(14,2),
  source text not null default 'upload' check (source in ('teller','plaid','simplefin','upload','manual')),
  bank_connection_id uuid references public.bank_connections(id) on delete set null,
  provider_account_id text,
  last_reconciled_date date,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (bank_connection_id, provider_account_id)
);

-- ---------------------------------------------------------------- transactions and categories

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses(id) on delete cascade, -- null = recommended (system) category
  parent_id uuid references public.categories(id) on delete restrict,
  code text unique, -- stable key for system categories, e.g. 'meals'
  name text not null,
  kind text not null check (kind in ('income','cogs','expense','non_pl')),
  schedule_c_line text,
  form_1120s_line text,
  deductible_pct numeric(5,2) not null default 100,
  default_business_use_pct numeric(5,2) not null default 100,
  is_system boolean not null default false,
  is_active boolean not null default true,
  sort_order integer,
  notes text
);
create unique index categories_name_uq on public.categories (coalesce(business_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), name);

create table public.files (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  storage_path text not null,
  file_name text not null,
  original_name text,
  folder_path text not null default 'Unfiled',
  status text not null default 'filed' check (status in ('reading','needs_check','ready','filed')),
  mime_type text,
  size_bytes bigint,
  sha256 char(64),
  kind text not null default 'other' check (kind in ('receipt','statement','invoice','w9','tax_form','contract','other')),
  category_id uuid references public.categories(id) on delete set null,
  vendor_name text,
  amount numeric(14,2),
  doc_date date,
  extracted_text text,
  extracted_json jsonb,
  ai_confidence numeric(4,3),
  filed_by text check (filed_by in ('user','ai_confirmed')),
  filed_at timestamptz,
  retain_until date,
  uploaded_at timestamptz not null default now(),
  unique (business_id, sha256)
);
create index files_folder_idx on public.files (business_id, folder_path);

create table public.payees (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null,
  normalized_name text,
  type text not null default 'vendor' check (type in ('vendor','customer','both')),
  is_1099_vendor boolean not null default false,
  w9_file_id uuid references public.files(id) on delete set null,
  tin_secret_id uuid,
  default_category_id uuid references public.categories(id) on delete set null,
  email text
);
create index payees_norm_idx on public.payees (business_id, normalized_name);

create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  file_id uuid references public.files(id) on delete set null,
  format text not null check (format in ('csv','ofx','qfx','pdf','api_sync')),
  column_map jsonb,
  period_start date,
  period_end date,
  statement_ending_balance numeric(14,2),
  rows_total integer,
  rows_imported integer,
  rows_duplicate integer,
  status text not null default 'processing' check (status in ('processing','needs_review','complete','rolled_back')),
  created_at timestamptz not null default now()
);

create table public.categorization_rules (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  priority integer not null default 100,
  match_field text not null check (match_field in ('description','payee','amount','account')),
  match_operator text not null default 'contains' check (match_operator in ('contains','equals','starts_with','regex','between')),
  match_value text not null,
  account_id uuid references public.accounts(id) on delete cascade, -- optional: only apply to this account
  set_category_id uuid not null references public.categories(id) on delete cascade,
  set_payee_id uuid references public.payees(id) on delete set null,
  set_business_use_pct numeric(5,2),
  auto_accept boolean not null default false,
  created_by text not null default 'user' check (created_by in ('user','ai_suggested')),
  times_applied integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete restrict,
  txn_date date not null,
  posted_date date,
  amount numeric(14,2) not null,
  description_raw text,
  payee_name text,
  payee_id uuid references public.payees(id) on delete set null,
  category_id uuid references public.categories(id) on delete set null,
  type text check (type in ('income','expense','transfer','owner_draw','owner_contribution','loan','tax_payment')),
  business_use_pct numeric(5,2) not null default 100,
  memo text,
  status text not null default 'posted' check (status in ('pending','posted','reconciled')),
  review_status text not null default 'needs_review' check (review_status in ('needs_review','reviewed')),
  source text not null default 'manual' check (source in ('bank_feed','upload','manual','mcp')),
  external_id text,
  import_batch_id uuid references public.import_batches(id) on delete set null,
  transfer_pair_id uuid references public.transactions(id) on delete set null,
  is_split boolean not null default false,
  suggested_category_id uuid references public.categories(id) on delete set null, -- from a rule or past match
  suggestion_source text check (suggestion_source in ('rule','past_match','ai')),
  ai_category_id uuid references public.categories(id) on delete set null,
  ai_confidence numeric(4,3),
  ai_reason text,
  rule_id uuid references public.categorization_rules(id) on delete set null,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  unique (account_id, external_id)
);
create index transactions_date_idx on public.transactions (business_id, txn_date desc);
create index transactions_review_idx on public.transactions (business_id, review_status) where deleted_at is null;

create table public.transaction_splits (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  category_id uuid not null references public.categories(id),
  amount numeric(14,2) not null,
  business_use_pct numeric(5,2) not null default 100,
  memo text
);

create table public.transaction_files (
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  file_id uuid not null references public.files(id) on delete cascade,
  match_method text not null default 'manual' check (match_method in ('manual','ai','email_forward')),
  primary key (transaction_id, file_id)
);

-- ---------------------------------------------------------------- tax

create table public.mileage_logs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  trip_date date not null,
  vehicle text,
  purpose text not null,
  from_location text,
  to_location text,
  miles numeric(8,1) not null check (miles > 0),
  rate_per_mile numeric(6,4) not null,
  deduction numeric(14,2) generated always as (round(miles * rate_per_mile, 2)) stored
);

create table public.tax_parameters (
  id uuid primary key default gen_random_uuid(),
  tax_year smallint not null,
  code text not null,
  value numeric(14,4),
  value_text text,
  filing_status text not null default 'all',
  source_url text,
  unique (tax_year, code, filing_status)
);

create table public.tax_estimates (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  tax_year smallint not null,
  as_of_date date not null,
  ytd_net_profit numeric(14,2),
  projected_net_profit numeric(14,2),
  se_tax numeric(14,2),
  qbi_deduction numeric(14,2),
  income_tax numeric(14,2),
  deduction_savings numeric(14,2),
  payments_to_date numeric(14,2),
  next_payment_due date,
  next_payment_amount numeric(14,2)
);

create table public.estimated_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  tax_year smallint not null,
  quarter smallint not null check (quarter between 1 and 4),
  jurisdiction text not null default 'federal' check (jurisdiction in ('federal','state')),
  paid_date date,
  amount numeric(14,2),
  confirmation text,
  transaction_id uuid references public.transactions(id) on delete set null
);

-- ---------------------------------------------------------------- audit

create table public.period_closes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  period_end date not null,
  closed_by uuid references public.profiles(id),
  closed_at timestamptz not null default now(),
  reopened_at timestamptz,
  reopen_reason text
);

create table public.ai_interactions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  channel text not null check (channel in ('in_app','mcp')),
  model text,
  tool_name text,
  request_summary text,
  records_changed uuid[],
  approved_by_user boolean,
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz not null default now()
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  business_id uuid,
  table_name text not null,
  record_id uuid not null,
  action text not null check (action in ('insert','update','soft_delete','restore','delete')),
  old_values jsonb,
  new_values jsonb,
  actor text,
  at timestamptz not null default now()
);

create table public.backups (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  kind text not null check (kind in ('weekly','monthly','manual')),
  file_name text,
  size_bytes bigint,
  sha256 char(64),
  destination text,
  status text not null check (status in ('success','failed')),
  retain_until date,
  restore_tested_at timestamptz
);
