-- Generated from supabase/migrations/20261213000001_service_role_grants.sql for schema "test". Do not edit.
-- The API worker (hub reads, bank feed, Claude connector) uses the service_role key. With
-- "Automatically expose new tables" off, service_role has no table privileges unless granted, so
-- reads of the core tables answered 403. Same tables the signed-in app uses. Safe to run again.
do $$
begin
  if exists (select from pg_roles where rolname = 'service_role') then
    grant usage on schema test to service_role;
    grant select, insert, update, delete on
      test.businesses, test.accounts, test.categories, test.payees,
      test.import_batches, test.transactions, test.transaction_splits,
      test.transaction_files, test.bank_connections, test.ai_interactions
    to service_role;
  end if;
end $$;
