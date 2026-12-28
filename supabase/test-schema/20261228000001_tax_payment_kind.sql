-- Generated from supabase/migrations/20261228000001_tax_payment_kind.sql for schema "test". Do not edit.
-- Estimated tax payments: say whether a payment went to the federal government or to the state.
-- Federal and state payments share one category. The federal safe-harbor check counted both, so a
-- state payment looked like a federal one. Existing rows stay "federal", so nothing changes until a
-- payment is marked "state". Only used on transactions in the "Estimated tax payment" category.
alter table test.transactions
  add column tax_payment_kind text not null default 'federal'
  check (tax_payment_kind in ('federal', 'state'));
