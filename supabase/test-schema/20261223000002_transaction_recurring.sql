-- Generated from supabase/migrations/20261223000002_transaction_recurring.sql for schema "test". Do not edit.
-- Recurring: mark a transaction as part of a regular charge or deposit (subscription, rent,
-- retainer). It only labels the row. Categories, totals and tax are unchanged.
-- The CSV import skips its possible-duplicate warning for amounts that are marked recurring.
alter table test.transactions add column is_recurring boolean not null default false;
