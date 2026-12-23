-- Generated from supabase/migrations/20261107000003_grants.sql for schema "test". Do not edit.
-- Explicit Data API privileges, so Supabase's "Automatically expose new tables" can stay
-- off. Signed-in owners get what the app uses; row-level security still limits them to
-- their own business. The anon role (not signed in) gets nothing.
revoke all on all tables in schema test from anon;

grant usage on schema test to authenticated;

grant select, insert, update, delete on
  test.profiles, test.businesses, test.bank_connections, test.accounts,
  test.categories, test.files, test.payees, test.import_batches,
  test.categorization_rules, test.transactions, test.transaction_splits,
  test.transaction_files, test.mileage_logs, test.tax_estimates,
  test.estimated_payments, test.period_closes, test.ai_interactions
to authenticated;

-- Read-only from the app: figures, history and the audit trail are written elsewhere.
grant select on test.tax_parameters, test.audit_log, test.backups to authenticated;
