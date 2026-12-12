-- Claude features: each business's own switch and monthly spending cap.
-- Off by default. The AI worker reads these with the signed-in owner's token, so
-- row-level security decides who can see and change them.

create table public.ai_settings (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references public.businesses(id) on delete cascade,
  ai_enabled boolean not null default false,
  -- Most the worker may spend on Claude per calendar month (UTC), in cents. 0 = nothing.
  monthly_cap_cents integer not null default 500 check (monthly_cap_cents between 0 and 100000),
  updated_at timestamptz not null default now()
);

alter table public.ai_settings enable row level security;
create policy ai_settings_own on public.ai_settings for all
  using (business_id in (select public.my_business_ids()))
  with check (business_id in (select public.my_business_ids()));

grant select, insert, update, delete on public.ai_settings to authenticated;

-- Spending is summed per month from ai_interactions.
create index if not exists ai_interactions_month_idx on public.ai_interactions (business_id, created_at desc);
