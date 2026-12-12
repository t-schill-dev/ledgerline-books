-- Roles: the owner, plus an "assistant" with full Books access through their own login.
--
-- Every existing policy already asks "is business_id in my_business_ids()?", so teaching
-- that one function about members gives assistants the same reach as the owner on the
-- books themselves (transactions, accounts, files, rules, storage and so on). What
-- assistants do NOT get, because these policies stay owner-only:
--   * the business row: they can read it but not change it or delete it (name, entity and
--     tax form, accounting method, closed-through date, setup state)
--   * the owner's tax profile: readable (the tax estimate needs it), not editable
--   * who has access: only the owner invites or removes people
--   * backup history: owner only
-- Each person manages their own two-step sign-in and password; nobody can touch another
-- person's login.

-- ---------------------------------------------------------------- members and invites

create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','assistant')),
  email text,
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (business_id, user_id)
);
create index business_members_user_idx on public.business_members (user_id);

-- A pending invitation: an email address and a role, until someone signs in with that
-- (confirmed) address and accepts. Rows turn into business_members rows via accept_invite().
create table public.business_invites (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role text not null default 'assistant' check (role = 'assistant'),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null
);
create unique index business_invites_open_uq on public.business_invites (business_id, email)
  where accepted_at is null;

-- ---------------------------------------------------------------- who can see what

-- Owner or member. Policies on every data table (and the storage bucket) call this.
create or replace function public.my_business_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from public.businesses where owner_id = auth.uid()
  union
  select business_id from public.business_members where user_id = auth.uid()
$$;

-- True for the person who owns this business (assistants are false).
create or replace function public.i_own_business(bid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.businesses where id = bid and owner_id = auth.uid())
$$;
revoke execute on function public.i_own_business(uuid) from public, anon;
grant execute on function public.i_own_business(uuid) to authenticated;

-- Owners of the businesses I belong to (so an assistant can read the tax profile).
create or replace function public.my_owner_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select owner_id from public.businesses where id in (select public.my_business_ids())
$$;
revoke execute on function public.my_owner_ids() from public, anon;
grant execute on function public.my_owner_ids() to authenticated;

-- Businesses: members may read. Writing and deleting stay with businesses_own (owner only).
create policy businesses_member_read on public.businesses for select
  using (id in (select public.my_business_ids()));

-- Profiles: members may read the owner's profile (filing status, state rate). Editing stays
-- with profiles_own (your own row only).
create policy profiles_owner_read on public.profiles for select
  using (id in (select public.my_owner_ids()));

-- Backup history is for the owner.
drop policy backups_read on public.backups;
create policy backups_read on public.backups for select to authenticated
  using (exists (select 1 from public.businesses where owner_id = auth.uid()));

alter table public.business_members enable row level security;
-- Everyone in a business can see who is in it. Rows are added only by accept_invite() and
-- the owner trigger below (no insert policy), and the owner row can't be removed.
create policy members_read on public.business_members for select
  using (business_id in (select public.my_business_ids()));
-- The owner removes assistants; an assistant can remove themself.
create policy members_remove on public.business_members for delete
  using (role <> 'owner' and (public.i_own_business(business_id) or user_id = auth.uid()));

alter table public.business_invites enable row level security;
create policy invites_owner on public.business_invites for all
  using (public.i_own_business(business_id))
  with check (public.i_own_business(business_id) and invited_by = auth.uid());

grant select, delete on public.business_members to authenticated;
grant select, insert, delete on public.business_invites to authenticated;
revoke all on public.business_members, public.business_invites from anon;

-- ---------------------------------------------------------------- owner row

create or replace function public.add_owner_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.business_members (business_id, user_id, role, email)
  values (new.id, new.owner_id, 'owner', (select lower(email) from auth.users where id = new.owner_id))
  on conflict (business_id, user_id) do nothing;
  return new;
end $$;
revoke execute on function public.add_owner_member() from public, anon, authenticated;
create trigger businesses_owner_member after insert on public.businesses
  for each row execute function public.add_owner_member();

-- Existing businesses.
insert into public.business_members (business_id, user_id, role, email)
select b.id, b.owner_id, 'owner', (select lower(u.email) from auth.users u where u.id = b.owner_id)
  from public.businesses b
on conflict (business_id, user_id) do nothing;

-- ---------------------------------------------------------------- accepting an invite

-- The confirmed email address of the signed-in user, or null.
create or replace function public.my_confirmed_email() returns text
language sql stable security definer set search_path = public as $$
  select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null
$$;
revoke execute on function public.my_confirmed_email() from public, anon, authenticated;

-- Open invitations for the signed-in person's confirmed email address.
create or replace function public.my_pending_invites()
returns table (id uuid, business_name text, role text, invited_at timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.id, b.legal_name, i.role, i.created_at, i.expires_at
    from public.business_invites i
    join public.businesses b on b.id = i.business_id
   where i.accepted_at is null and i.expires_at > now()
     and i.email = public.my_confirmed_email()
$$;

-- Joins the business. The invitation must be open, unexpired, and addressed to the
-- confirmed email of the signed-in user.
create or replace function public.accept_invite(invite_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  mail text := public.my_confirmed_email();
  inv public.business_invites;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if mail is null then raise exception 'Confirm your email address first'; end if;
  select * into inv from public.business_invites
   where id = invite_id and accepted_at is null and expires_at > now() and email = mail
   for update;
  if not found then
    raise exception 'This invitation is not for you, has expired, or was already used';
  end if;
  insert into public.business_members (business_id, user_id, role, email, invited_by)
  values (inv.business_id, auth.uid(), inv.role, mail, inv.invited_by)
  on conflict (business_id, user_id) do nothing;
  update public.business_invites set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
  return inv.business_id;
end $$;

revoke execute on function public.my_pending_invites(), public.accept_invite(uuid) from public, anon;
grant execute on function public.my_pending_invites(), public.accept_invite(uuid) to authenticated;

-- ---------------------------------------------------------------- audit: who did it

alter table public.audit_log add column actor_role text;

create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  act text;
  rec jsonb;
  bid uuid;
  who text;
begin
  if tg_op = 'INSERT' then act := 'insert'; rec := to_jsonb(new);
  elsif tg_op = 'DELETE' then act := 'delete'; rec := to_jsonb(old);
  elsif new is distinct from old and to_jsonb(new) ? 'deleted_at'
        and (to_jsonb(old)->>'deleted_at') is null and (to_jsonb(new)->>'deleted_at') is not null then act := 'soft_delete'; rec := to_jsonb(new);
  else act := 'update'; rec := to_jsonb(new);
  end if;
  bid := (rec->>'business_id')::uuid;
  who := case
    when auth.uid() is null then 'system'
    when exists (select 1 from public.businesses where id = bid and owner_id = auth.uid()) then 'owner'
    else coalesce((select role from public.business_members where business_id = bid and user_id = auth.uid()), 'unknown')
  end;
  insert into public.audit_log (business_id, table_name, record_id, action, old_values, new_values, actor, actor_role)
  values (bid, tg_table_name, (rec->>'id')::uuid, act,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end,
          coalesce(auth.uid()::text, 'system'), who);
  return coalesce(new, old);
end $$;

create trigger business_members_audit after insert or update or delete on public.business_members
  for each row execute function public.audit_row();
create trigger business_invites_audit after insert or update or delete on public.business_invites
  for each row execute function public.audit_row();

-- ---------------------------------------------------------------- two-step sign-in, if present

-- If the two-step migration (20261212000002) is already applied, the new tables follow its
-- rule too. If it is applied later, its own loop covers them.
do $$
declare t text;
begin
  if to_regprocedure('public.mfa_satisfied()') is not null then
    foreach t in array array['business_members','business_invites'] loop
      execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()))', t);
    end loop;
  end if;
end $$;
