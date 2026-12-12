-- Claude settings (ai_settings): off by default, per business, capped, owner-only to change,
-- readable by an assistant, hidden from other businesses and from password-only sessions.
-- Users a1 to a3 and businesses ...0a1, ...0a2 are used only in this file.
--   a1 owner of business a1   a2 assistant of business a1   a3 owner of business a2
reset role;
insert into auth.users (id, email, email_confirmed_at) values
  ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'ai-owner@example.com', now()),
  ('a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'ai-helper@example.com', now()),
  ('a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'ai-other@example.com', now());
insert into public.businesses (id, owner_id, legal_name) values
  ('aaaaaaaa-0000-0000-0000-0000000000a1', 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'AI Owner LLC'),
  ('aaaaaaaa-0000-0000-0000-0000000000a2', 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3', 'AI Other LLC');
insert into public.business_members (business_id, user_id, role, email) values
  ('aaaaaaaa-0000-0000-0000-0000000000a1', 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2', 'assistant', 'ai-helper@example.com');

-- owner: off by default, default cap $5, can turn on and set a cap
set role authenticated;
set request.jwt.claim.sub = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
set request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","aal":"aal1"}';
do $$ begin
  insert into public.ai_settings (business_id) values ('aaaaaaaa-0000-0000-0000-0000000000a1');
  assert (select ai_enabled from public.ai_settings) = false, 'AI is off by default';
  assert (select monthly_cap_cents from public.ai_settings) = 500, 'default cap is $5';
  update public.ai_settings set ai_enabled = true, monthly_cap_cents = 1000;
  assert (select ai_enabled from public.ai_settings), 'owner can turn AI on';
  begin
    insert into public.ai_settings (business_id) values ('aaaaaaaa-0000-0000-0000-0000000000a2');
    raise exception 'settings written for another business';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.ai_settings set monthly_cap_cents = -1;
    raise exception 'negative cap accepted';
  exception when check_violation then null;
  end;
  begin
    update public.ai_settings set monthly_cap_cents = 100001;
    raise exception 'huge cap accepted';
  exception when check_violation then null;
  end;
end $$;
reset role;

-- assistant: can read the switch and cap (the worker needs them) but cannot change them
set role authenticated;
set request.jwt.claim.sub = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2';
set request.jwt.claims = '{"sub":"a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2","aal":"aal1"}';
do $$ begin
  assert (select count(*) from public.ai_settings) = 1, 'assistant reads the settings';
  assert (select monthly_cap_cents from public.ai_settings) = 1000, 'assistant sees the cap';
  update public.ai_settings set ai_enabled = false, monthly_cap_cents = 100000;
  begin
    delete from public.ai_settings;
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$ begin
  assert (select ai_enabled from public.ai_settings) = true, 'assistant could not turn AI off';
  assert (select monthly_cap_cents from public.ai_settings) = 1000, 'assistant could not raise the cap';
end $$;

-- another business's owner: sees nothing, changes nothing
set role authenticated;
set request.jwt.claim.sub = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3';
set request.jwt.claims = '{"sub":"a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3","aal":"aal1"}';
do $$ begin
  assert (select count(*) from public.ai_settings) = 0, 'other business settings hidden';
  update public.ai_settings set ai_enabled = false;
end $$;
reset role;
do $$ begin
  assert (select ai_enabled from public.ai_settings) = true, 'other owner could not change settings';
end $$;

-- signed out
set role anon;
do $$ begin
  begin
    perform count(*) from public.ai_settings;
    raise exception 'anon could read ai_settings';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- two-step sign-in: with an authenticator set up, a password-only session sees and changes nothing
insert into auth.mfa_factors (user_id, status) values ('a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1', 'verified');
do $$ begin
  assert exists (select 1 from pg_policies where tablename = 'ai_settings' and policyname = 'mfa_required' and permissive = 'RESTRICTIVE'), 'mfa_required policy on ai_settings';
end $$;
set role authenticated;
set request.jwt.claim.sub = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
set request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","aal":"aal1"}';
do $$ begin
  assert (select count(*) from public.ai_settings) = 0, 'aal1 with authenticator: ai_settings hidden';
  update public.ai_settings set ai_enabled = false;
end $$;
set request.jwt.claims = '{"sub":"a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1","aal":"aal2"}';
do $$ begin
  assert (select count(*) from public.ai_settings) = 1, 'aal2: ai_settings visible';
  assert (select ai_enabled from public.ai_settings) = true, 'aal1 attempt changed nothing';
end $$;
reset role;
select 'AI settings tests passed' as result;
