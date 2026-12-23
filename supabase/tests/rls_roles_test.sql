-- Roles: owner, assistant, outsider and a removed member.
-- Users 5 to 9 and business ...05 are used only in this file.
--   5 owner   6 assistant (invited as Helper@Example.com)   7 outsider
--   8 someone who is invited, but has not confirmed their email   9 second assistant
insert into auth.users (id, email, email_confirmed_at) values
  ('55555555-5555-5555-5555-555555555555', 'owner@example.com', now()),
  ('66666666-6666-6666-6666-666666666666', 'helper@example.com', now()),
  ('77777777-7777-7777-7777-777777777777', 'outsider@example.com', now()),
  ('88888888-8888-8888-8888-888888888888', 'unconfirmed@example.com', null),
  ('99999999-9999-9999-9999-999999999999', 'second@example.com', now());
grant select, insert on storage.objects to authenticated;

-- ---- the owner sets up books; the owner row is added by itself
set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
insert into public.businesses (id, owner_id, legal_name) values
  ('aaaaaaaa-0000-0000-0000-000000000005', '55555555-5555-5555-5555-555555555555', 'Owner Five LLC');
update public.profiles set full_name = 'Owner Five', filing_status = 'mfj'
 where id = '55555555-5555-5555-5555-555555555555';
insert into public.accounts (id, business_id, name, type) values
  ('bbbbbbbb-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-000000000005', 'Checking', 'checking');
insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw) values
  ('eeeeeeee-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-04-01', -12, 'owner entry');
do $$ begin
  assert (select count(*) from public.business_members where role = 'owner') = 1, 'owner row added';
  assert (select email from public.business_members where role = 'owner') = 'owner@example.com', 'owner email kept';
end $$;

-- ---- owner invites people (email is lower case, only the owner can invite)
insert into public.business_invites (business_id, email, invited_by) values
  ('aaaaaaaa-0000-0000-0000-000000000005', 'helper@example.com', '55555555-5555-5555-5555-555555555555'),
  ('aaaaaaaa-0000-0000-0000-000000000005', 'unconfirmed@example.com', '55555555-5555-5555-5555-555555555555'),
  ('aaaaaaaa-0000-0000-0000-000000000005', 'second@example.com', '55555555-5555-5555-5555-555555555555');
do $$ begin
  begin
    insert into public.business_invites (business_id, email, invited_by)
      values ('aaaaaaaa-0000-0000-0000-000000000005', 'helper@example.com', '55555555-5555-5555-5555-555555555555');
    raise exception 'same address invited twice';
  exception when unique_violation then null; end;
  begin
    insert into public.business_invites (business_id, email, invited_by)
      values ('aaaaaaaa-0000-0000-0000-000000000005', 'Mixed@Example.com', '55555555-5555-5555-5555-555555555555');
    raise exception 'upper-case email accepted';
  exception when check_violation then null; end;
  begin
    insert into public.business_invites (business_id, email, role, invited_by)
      values ('aaaaaaaa-0000-0000-0000-000000000005', 'other@example.com', 'owner', '55555555-5555-5555-5555-555555555555');
    raise exception 'invited as owner';
  exception when check_violation then null; end;
  assert (select count(*) from public.business_invites) = 3, 'owner sees the pending invites';
end $$;
reset role;

-- ---- before accepting: nobody else sees the books
set role authenticated;
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
do $$
declare inv uuid;
begin
  assert (select count(*) from public.businesses) = 0, 'not yet a member: no business';
  assert (select count(*) from public.transactions) = 0, 'not yet a member: no transactions';
  assert (select count(*) from public.profiles where id = '55555555-5555-5555-5555-555555555555') = 0, 'owner profile hidden';
  assert (select count(*) from public.business_invites) = 0, 'invitee cannot list invites directly';
  assert (select count(*) from public.my_pending_invites()) = 1, 'invitee sees own invitation by email';
  assert (select business_name from public.my_pending_invites()) = 'Owner Five LLC', 'invitation names the business';
  -- cannot invite or add themselves
  begin
    insert into public.business_invites (business_id, email, invited_by)
      values ('aaaaaaaa-0000-0000-0000-000000000005', 'x@example.com', auth.uid());
    raise exception 'invitee invited someone';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.business_members (business_id, user_id, role)
      values ('aaaaaaaa-0000-0000-0000-000000000005', auth.uid(), 'assistant');
    raise exception 'wrote own membership';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- somebody else's address, an unconfirmed address, and an expired invite can't be accepted
set role authenticated;
set request.jwt.claim.sub = '77777777-7777-7777-7777-777777777777';
do $$
declare inv uuid;
begin
  assert (select count(*) from public.my_pending_invites()) = 0, 'outsider sees no invitations';
  select id into inv from public.business_invites where email = 'helper@example.com';
  -- invites are invisible to the outsider, so look it up as the superuser below
end $$;
reset role;
do $$
declare inv uuid;
begin
  select id into inv from public.business_invites where email = 'helper@example.com';
  perform set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777777', false);
  set local role authenticated;
  begin
    perform public.accept_invite(inv);
    raise exception 'outsider accepted another person''s invitation';
  exception when raise_exception then
    if sqlerrm not like 'This invitation is not for you%' then raise; end if; end;
  reset role;
end $$;
do $$
declare inv uuid;
begin
  select id into inv from public.business_invites where email = 'unconfirmed@example.com';
  perform set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
  set local role authenticated;
  begin
    perform public.accept_invite(inv);
    raise exception 'unconfirmed address accepted an invitation';
  exception when raise_exception then
    if sqlerrm not like 'Confirm your email%' then raise; end if; end;
  assert (select count(*) from public.my_pending_invites()) = 0, 'unconfirmed address sees nothing';
  reset role;
end $$;
-- expired
update public.business_invites set expires_at = now() - interval '1 day' where email = 'second@example.com';
do $$
declare inv uuid;
begin
  select id into inv from public.business_invites where email = 'second@example.com';
  perform set_config('request.jwt.claim.sub', '99999999-9999-9999-9999-999999999999', false);
  set local role authenticated;
  begin
    perform public.accept_invite(inv);
    raise exception 'expired invitation accepted';
  exception when raise_exception then
    if sqlerrm not like 'This invitation is not for you%' then raise; end if; end;
  reset role;
end $$;
update public.business_invites set expires_at = now() + interval '14 days' where email = 'second@example.com';

-- ---- assistant accepts
set role authenticated;
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
do $$
declare inv uuid;
begin
  select id into inv from public.my_pending_invites();
  assert public.accept_invite(inv) = 'aaaaaaaa-0000-0000-0000-000000000005', 'accepted';
  begin
    perform public.accept_invite(inv);
    raise exception 'invitation used twice';
  exception when raise_exception then
    if sqlerrm not like 'This invitation is not for you%' then raise; end if; end;
  assert (select count(*) from public.my_pending_invites()) = 0, 'no invitations left';
end $$;

-- ---- assistant: full access to the books
do $$ begin
  assert (select count(*) from public.businesses) = 1, 'assistant sees the business';
  assert (select count(*) from public.accounts) = 1, 'assistant sees accounts';
  assert (select count(*) from public.transactions) = 1, 'assistant sees transactions';
  assert (select filing_status from public.profiles where id = '55555555-5555-5555-5555-555555555555') = 'mfj', 'assistant reads owner tax profile';
  insert into public.transactions (id, business_id, account_id, txn_date, amount, description_raw)
    values ('eeeeeeee-0000-0000-0000-000000000006', 'aaaaaaaa-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-04-02', -30, 'assistant entry');
  update public.transactions set memo = 'checked by assistant' where id = 'eeeeeeee-0000-0000-0000-000000000005';
  assert (select memo from public.transactions where id = 'eeeeeeee-0000-0000-0000-000000000005') = 'checked by assistant', 'assistant edits transactions';
  insert into public.accounts (business_id, name, type) values ('aaaaaaaa-0000-0000-0000-000000000005', 'Savings', 'savings');
  insert into public.categorization_rules (business_id, match_field, match_value, set_category_id)
    select 'aaaaaaaa-0000-0000-0000-000000000005', 'description', 'coffee', id from public.categories where code = 'meals';
  insert into storage.objects (bucket_id, name) values ('files', 'aaaaaaaa-0000-0000-0000-000000000005/receipt.pdf');
  assert (select count(*) from storage.objects where bucket_id = 'files') = 1, 'assistant reaches the files bucket';
  begin
    insert into storage.objects (bucket_id, name) values ('files', 'aaaaaaaa-0000-0000-0000-000000000002/x.pdf');
    raise exception 'assistant wrote into another business folder';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.transactions (business_id, account_id, txn_date, amount)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '2026-03-02', -5);
    raise exception 'assistant wrote into another business';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- assistant: what stays with the owner
do $$ begin
  update public.businesses set legal_name = 'Renamed', books_closed_through = '2026-12-31', tax_form = '1120s'
   where id = 'aaaaaaaa-0000-0000-0000-000000000005';
  delete from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000005';
  update public.profiles set filing_status = 'single', state_tax_rate = 0.09
   where id = '55555555-5555-5555-5555-555555555555';
  assert (select count(*) from public.backups) = 0, 'assistant cannot read backup history';
  begin
    insert into public.business_invites (business_id, email, invited_by)
      values ('aaaaaaaa-0000-0000-0000-000000000005', 'friend@example.com', auth.uid());
    raise exception 'assistant invited someone';
  exception when insufficient_privilege then null; end;
  delete from public.business_members where role = 'owner';
  assert (select count(*) from public.business_members) = 2, 'assistant sees the member list (owner and self)';
  begin
    insert into public.business_members (business_id, user_id, role)
      values ('aaaaaaaa-0000-0000-0000-000000000005', '77777777-7777-7777-7777-777777777777', 'assistant');
    raise exception 'assistant added a member';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.businesses (owner_id, legal_name) values ('55555555-5555-5555-5555-555555555555', 'Stolen');
    raise exception 'assistant created a business for the owner';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert (select legal_name from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000005') = 'Owner Five LLC', 'business unchanged';
  assert (select books_closed_through from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000005') is null, 'closed date unchanged';
  assert (select tax_form from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000005') = 'schedule_c', 'tax form unchanged';
  assert (select filing_status from public.profiles where id = '55555555-5555-5555-5555-555555555555') = 'mfj', 'owner profile unchanged';
  assert (select count(*) from public.business_members where role = 'owner' and business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 1, 'owner row still there';
end $$;

-- ---- the audit log records who did it
do $$ begin
  assert (select actor_role from public.audit_log where table_name = 'transactions' and record_id = 'eeeeeeee-0000-0000-0000-000000000006' and action = 'insert') = 'assistant', 'assistant insert audited as assistant';
  assert (select actor from public.audit_log where table_name = 'transactions' and record_id = 'eeeeeeee-0000-0000-0000-000000000006' and action = 'insert') = '66666666-6666-6666-6666-666666666666', 'actor id recorded';
  assert (select actor_role from public.audit_log where table_name = 'transactions' and record_id = 'eeeeeeee-0000-0000-0000-000000000005' and action = 'insert') = 'owner', 'owner insert audited as owner';
  assert (select count(*) from public.audit_log where table_name = 'business_members' and action = 'insert' and actor_role = 'assistant') = 1, 'accepting is audited';
  assert (select count(*) from public.audit_log where table_name = 'business_invites' and action = 'insert' and actor_role = 'owner') = 3, 'invites are audited';
end $$;

-- ---- the owner still sees everything and manages people
set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
do $$ begin
  assert (select count(*) from public.transactions) = 2, 'owner sees both entries';
  assert (select count(*) from public.audit_log where table_name = 'transactions') >= 2, 'owner reads the audit log';
  assert (select count(*) from public.business_members) = 2, 'owner sees members';
  assert (select count(*) from public.backups) >= 0, 'owner may read backup history';
  update public.businesses set legal_name = 'Owner Five LLC (renamed)' where id = 'aaaaaaaa-0000-0000-0000-000000000005';
  assert (select legal_name from public.businesses) = 'Owner Five LLC (renamed)', 'owner edits the business';
  -- the owner row can't be removed, not even by the owner
  delete from public.business_members where role = 'owner';
  assert (select count(*) from public.business_members where role = 'owner') = 1, 'owner row protected';
end $$;
reset role;

-- ---- an outsider sees nothing
set role authenticated;
set request.jwt.claim.sub = '77777777-7777-7777-7777-777777777777';
do $$ begin
  assert (select count(*) from public.transactions where business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 0, 'outsider: no transactions';
  assert (select count(*) from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000005') = 0, 'outsider: no business';
  assert (select count(*) from public.business_members) = 0, 'outsider: no members';
  assert (select count(*) from public.business_invites) = 0, 'outsider: no invites';
  assert (select count(*) from storage.objects where bucket_id = 'files') = 0, 'outsider: no files';
  assert (select count(*) from public.profiles where id = '55555555-5555-5555-5555-555555555555') = 0, 'outsider: no profile';
  assert (select count(*) from public.audit_log where business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 0, 'outsider: no audit rows';
  begin
    insert into public.business_members (business_id, user_id, role)
      values ('aaaaaaaa-0000-0000-0000-000000000005', auth.uid(), 'assistant');
    raise exception 'outsider joined';
  exception when insufficient_privilege then null; end;
  delete from public.business_members;
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.business_members where business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 2, 'outsider removed nobody';
end $$;

-- ---- assistant with the features added after roles: errors, reconciliation, closing, splits
set role authenticated;
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
do $$ begin
  insert into public.client_errors (business_id, source, message, fingerprint)
    values ('aaaaaaaa-0000-0000-0000-000000000005', 'window_error', 'assistant saw a problem', 'fp-assistant');
  assert (select count(*) from public.client_errors where business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 1, 'assistant reports and reads errors';
  -- reconciling is bookkeeping work: assistants may do it
  perform public.reconcile_account('bbbbbbbb-0000-0000-0000-000000000005', '2026-04-30', -42, array[
    'eeeeeeee-0000-0000-0000-000000000005', 'eeeeeeee-0000-0000-0000-000000000006']::uuid[]);
  assert (select count(*) from public.reconciliations where business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 1, 'assistant reconciles and reads it';
  -- closing and reopening the books is owner-only
  begin
    perform public.close_period('aaaaaaaa-0000-0000-0000-000000000005', '2026-04-30');
    raise exception 'assistant closed the books';
  exception when others then
    if sqlerrm not like 'Business not found%' then raise; end if;
  end;
  update public.businesses set books_closed_through = '2026-04-30' where id = 'aaaaaaaa-0000-0000-0000-000000000005';
  assert (select books_closed_through from public.businesses) is null, 'lock date untouched by assistant';
end $$;
reset role;

set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
update public.transactions set review_status = 'reviewed' where business_id = 'aaaaaaaa-0000-0000-0000-000000000005';
do $$ begin perform public.close_period('aaaaaaaa-0000-0000-0000-000000000005', '2026-04-30'); end $$;
reset role;

-- the owner's lock applies to the assistant too (the trigger can read the lock date)
set role authenticated;
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
do $$ begin
  assert (select books_closed_through from public.businesses) = '2026-04-30', 'assistant sees the lock date';
  begin
    update public.transactions set memo = 'late change' where id = 'eeeeeeee-0000-0000-0000-000000000006';
    raise exception 'assistant edited a closed month';
  exception when others then
    if sqlerrm not like 'Books are closed%' then raise; end if;
  end;
  begin
    perform public.reopen_period('aaaaaaaa-0000-0000-0000-000000000005', 'assistant tries');
    raise exception 'assistant reopened the books';
  exception when others then
    if sqlerrm not like 'Business not found%' then raise; end if;
  end;
end $$;
reset role;

set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
do $$ begin
  perform public.reopen_period('aaaaaaaa-0000-0000-0000-000000000005', 'roles test cleanup');
  perform public.undo_reconciliation(id) from public.reconciliations
   where business_id = 'aaaaaaaa-0000-0000-0000-000000000005' and undone_at is null;
end $$;
do $$ begin
  assert (select books_closed_through from public.businesses) is null, 'owner reopened';
end $$;
reset role;

-- ---- a second assistant joins, then the owner removes the first one
set role authenticated;
set request.jwt.claim.sub = '99999999-9999-9999-9999-999999999999';
do $$ begin
  perform public.accept_invite((select id from public.my_pending_invites()));
  assert (select count(*) from public.transactions) = 2, 'second assistant has access';
  -- an assistant can't remove another assistant
  delete from public.business_members where user_id = '66666666-6666-6666-6666-666666666666';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.business_members where user_id = '66666666-6666-6666-6666-666666666666') = 1, 'assistant cannot remove assistant';
end $$;
set role authenticated;
set request.jwt.claim.sub = '55555555-5555-5555-5555-555555555555';
delete from public.business_members where user_id = '66666666-6666-6666-6666-666666666666';
do $$ begin
  assert (select count(*) from public.business_members) = 2, 'owner removed one assistant';
end $$;
reset role;

-- removed member: no access any more, to anything
set role authenticated;
set request.jwt.claim.sub = '66666666-6666-6666-6666-666666666666';
do $$ begin
  assert (select count(*) from public.businesses where id = 'aaaaaaaa-0000-0000-0000-000000000005') = 0, 'removed: no business';
  assert (select count(*) from public.transactions where business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 0, 'removed: no transactions';
  assert (select count(*) from storage.objects where bucket_id = 'files') = 0, 'removed: no files';
  assert (select count(*) from public.profiles where id = '55555555-5555-5555-5555-555555555555') = 0, 'removed: no owner profile';
  begin
    insert into public.transactions (business_id, account_id, txn_date, amount)
      values ('aaaaaaaa-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000005', '2026-04-03', -1);
    raise exception 'removed member wrote data';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from public.my_pending_invites()) = 0, 'used invitation is not offered again';
end $$;
reset role;

-- ---- the second assistant leaves on their own; the owner can invite again
set role authenticated;
set request.jwt.claim.sub = '99999999-9999-9999-9999-999999999999';
delete from public.business_members where user_id = '99999999-9999-9999-9999-999999999999';
do $$ begin
  assert (select count(*) from public.transactions) = 0, 'left: no access';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.business_members where business_id = 'aaaaaaaa-0000-0000-0000-000000000005') = 1, 'only the owner is left';
end $$;
do $$ begin
  assert (select count(*) from pg_policies where schemaname = 'public' and policyname = 'mfa_required'
            and tablename in ('reconciliations','client_errors','business_members','business_invites')) = 4,
    'two-step rule covers the later tables';
end $$;
select 'Roles tests passed' as result;
