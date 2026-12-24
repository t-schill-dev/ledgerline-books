-- Reimbursements: track expenses the owner paid personally and the business repaid later.
-- It only labels rows. Categories, totals and tax are unchanged: the expense keeps its own
-- category and date, and the repayment is an ordinary transfer (Owner draw).
--   owner_paid     the expense was paid from a personal account or card, so the business owes it back.
--   reimbursed_by  the repayment transaction that paid it back; null while still owed.
alter table public.transactions add column owner_paid boolean not null default false;
alter table public.transactions
  add column reimbursed_by uuid references public.transactions (id) on delete set null;
create index transactions_owner_paid_idx on public.transactions (business_id)
  where owner_paid and reimbursed_by is null;
