-- Row-level security, audit log, closed periods and sign-up trigger.

-- Businesses the signed-in user owns.
create or replace function public.my_business_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from public.businesses where owner_id = auth.uid()
$$;

-- New login -> profile row.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
create policy profiles_own on public.profiles for all
  using (id = auth.uid()) with check (id = auth.uid());

alter table public.businesses enable row level security;
create policy businesses_own on public.businesses for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Tables keyed directly by business_id.
do $$
declare t text;
begin
  foreach t in array array['bank_connections','accounts','files','payees','import_batches',
    'categorization_rules','transactions','mileage_logs','tax_estimates','estimated_payments',
    'period_closes','ai_interactions']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all using (business_id in (select public.my_business_ids())) with check (business_id in (select public.my_business_ids()))', t || '_own', t);
  end loop;
end $$;

-- Categories: everyone reads system categories; users manage their own.
alter table public.categories enable row level security;
create policy categories_read on public.categories for select
  using (business_id is null or business_id in (select public.my_business_ids()));
create policy categories_write on public.categories for insert
  with check (business_id in (select public.my_business_ids()));
create policy categories_update on public.categories for update
  using (business_id in (select public.my_business_ids()));
create policy categories_delete on public.categories for delete
  using (business_id in (select public.my_business_ids()) and not is_system);

-- Child tables go through their parent transaction.
alter table public.transaction_splits enable row level security;
create policy splits_own on public.transaction_splits for all
  using (transaction_id in (select id from public.transactions where business_id in (select public.my_business_ids())))
  with check (transaction_id in (select id from public.transactions where business_id in (select public.my_business_ids())));

alter table public.transaction_files enable row level security;
create policy txn_files_own on public.transaction_files for all
  using (transaction_id in (select id from public.transactions where business_id in (select public.my_business_ids())))
  with check (transaction_id in (select id from public.transactions where business_id in (select public.my_business_ids())));

-- Tax figures are public reference data.
alter table public.tax_parameters enable row level security;
create policy tax_parameters_read on public.tax_parameters for select using (true);

-- Audit log: read your own; written only by the trigger.
alter table public.audit_log enable row level security;
create policy audit_read on public.audit_log for select
  using (business_id in (select public.my_business_ids()));

-- Backups are written by the backup job with the service role only.
alter table public.backups enable row level security;

-- ---------------------------------------------------------------- audit trigger

create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  act text;
  rec jsonb;
begin
  if tg_op = 'INSERT' then act := 'insert'; rec := to_jsonb(new);
  elsif tg_op = 'DELETE' then act := 'delete'; rec := to_jsonb(old);
  elsif new is distinct from old and to_jsonb(new) ? 'deleted_at'
        and (to_jsonb(old)->>'deleted_at') is null and (to_jsonb(new)->>'deleted_at') is not null then act := 'soft_delete'; rec := to_jsonb(new);
  else act := 'update'; rec := to_jsonb(new);
  end if;
  insert into public.audit_log (business_id, table_name, record_id, action, old_values, new_values, actor)
  values ((rec->>'business_id')::uuid, tg_table_name, (rec->>'id')::uuid, act,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end,
          coalesce(auth.uid()::text, 'system'));
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['accounts','transactions','categorization_rules','files','categories','bank_connections']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row()', t || '_audit', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- closed periods

create or replace function public.block_closed_period() returns trigger
language plpgsql set search_path = public as $$
declare closed date;
begin
  select books_closed_through into closed from public.businesses
   where id = coalesce(new.business_id, old.business_id);
  if closed is not null and (
       (tg_op <> 'INSERT' and old.txn_date <= closed) or
       (tg_op <> 'DELETE' and new.txn_date <= closed)) then
    raise exception 'Books are closed through %; reopen the period to change this transaction', closed;
  end if;
  return coalesce(new, old);
end $$;

create trigger transactions_closed_period before insert or update or delete on public.transactions
  for each row execute function public.block_closed_period();

-- Hard deletes of transactions are blocked; use deleted_at.
create or replace function public.block_hard_delete() returns trigger
language plpgsql as $$
begin
  raise exception 'Transactions are kept for 7 years. Set deleted_at instead of deleting.';
end $$;
create trigger transactions_no_delete before delete on public.transactions
  for each row execute function public.block_hard_delete();

-- ---------------------------------------------------------------- storage bucket for files

insert into storage.buckets (id, name, public) values ('files', 'files', false)
  on conflict (id) do nothing;

-- Objects live under <business_id>/..., so the first path segment decides access.
create policy files_bucket_own on storage.objects for all
  using (bucket_id = 'files' and (storage.foldername(name))[1]::uuid in (select public.my_business_ids()))
  with check (bucket_id = 'files' and (storage.foldername(name))[1]::uuid in (select public.my_business_ids()));
