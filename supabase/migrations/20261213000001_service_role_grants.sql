-- The API worker (hub reads, bank feed, Claude connector) uses the service_role key. With
-- "Automatically expose new tables" off, service_role has no table privileges unless granted, so
-- reads of the core tables answered 403. Same tables the signed-in app uses. Safe to run again.
do $$
begin
  if exists (select from pg_roles where rolname = 'service_role') then
    grant usage on schema public to service_role;
    grant select, insert, update, delete on
      public.businesses, public.accounts, public.categories, public.payees,
      public.import_batches, public.transactions, public.transaction_splits,
      public.transaction_files, public.bank_connections, public.ai_interactions
    to service_role;
  end if;
end $$;
