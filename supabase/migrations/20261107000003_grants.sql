-- Explicit Data API privileges, so Supabase's "Automatically expose new tables" can stay
-- off. Signed-in owners get what the app uses; row-level security still limits them to
-- their own business. The anon role (not signed in) gets nothing.
revoke all on all tables in schema public from anon;

grant usage on schema public to authenticated;

grant select, insert, update, delete on
  public.profiles, public.businesses, public.bank_connections, public.accounts,
  public.categories, public.files, public.payees, public.import_batches,
  public.categorization_rules, public.transactions, public.transaction_splits,
  public.transaction_files, public.mileage_logs, public.tax_estimates,
  public.estimated_payments, public.period_closes, public.ai_interactions
to authenticated;

-- Read-only from the app: figures, history and the audit trail are written elsewhere.
grant select on public.tax_parameters, public.audit_log, public.backups to authenticated;
