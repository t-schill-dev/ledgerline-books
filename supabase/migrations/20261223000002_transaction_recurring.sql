-- Recurring: mark a transaction as part of a regular charge or deposit (subscription, rent,
-- retainer). It only labels the row. Categories, totals and tax are unchanged.
-- The CSV import skips its possible-duplicate warning for amounts that are marked recurring.
alter table public.transactions add column is_recurring boolean not null default false;
