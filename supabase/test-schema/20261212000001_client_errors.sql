-- Generated from supabase/migrations/20261212000001_client_errors.sql for schema "test". Do not edit.
-- Errors the app reports from the browser, so the owner can see them in Settings.
-- Rows hold no transaction contents or personal data: the app removes emails, numbers
-- and ids from the message before sending (src/app/core/error-report.ts).

create table test.client_errors (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references test.businesses(id) on delete cascade,
  user_id uuid not null default auth.uid() references test.profiles(id) on delete cascade,
  source text not null check (source in ('window_error', 'unhandled_rejection', 'angular')),
  message text not null check (char_length(message) between 1 and 500),
  stack text check (char_length(stack) <= 4000),
  route text check (char_length(route) <= 200),
  user_agent text check (char_length(user_agent) <= 300),
  fingerprint text not null check (char_length(fingerprint) <= 64),
  created_at timestamptz not null default now()
);
create index client_errors_business_created on test.client_errors (business_id, created_at desc);

alter table test.client_errors enable row level security;

-- Signed-in users add rows for their own business only, as themselves.
create policy client_errors_insert on test.client_errors for insert to authenticated
  with check (business_id in (select test.my_business_ids()) and user_id = auth.uid());
-- The owner reads them. There is no update or delete from the app.
create policy client_errors_read on test.client_errors for select to authenticated
  using (business_id in (select test.my_business_ids()));

revoke all on test.client_errors from anon;
grant select, insert on test.client_errors to authenticated;
