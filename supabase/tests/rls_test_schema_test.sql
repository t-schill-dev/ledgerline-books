-- The QA copy of the database ("test", built by scripts/make-test-schema.mjs) works on its own and
-- never touches the production tables in "public". Run after the test-schema files are applied.
\set ON_ERROR_STOP on
do $$
declare uid uuid := gen_random_uuid(); bid uuid; n int; before_pub int;
begin
  select count(*) into before_pub from public.businesses;
  -- A login gets a profile in both schemas only through the shared auth trigger; here we add one.
  insert into auth.users (id, email) values (uid, 'qa@example.com');
  perform set_config('request.jwt.claim.sub', uid::text, true);
  if not exists (select from test.profiles where id = uid) then
    raise exception 'sign-up trigger did not create a test profile';
  end if;
  insert into test.businesses (owner_id, legal_name) values (uid, 'QA Co') returning id into bid;
  select count(*) into n from test.businesses where id = bid;
  if n <> 1 then raise exception 'test business missing'; end if;
  if (select count(*) from public.businesses) <> before_pub then
    raise exception 'test data leaked into public.businesses';
  end if;
  if exists (select from public.businesses where legal_name = 'QA Co') then
    raise exception 'QA Co found in public';
  end if;
  -- The helper functions read the test tables, not the public ones.
  if bid not in (select test.my_business_ids()) then
    raise exception 'test.my_business_ids() does not see the test business';
  end if;
  if bid in (select public.my_business_ids()) then
    raise exception 'public.my_business_ids() sees the test business';
  end if;
  -- Nothing in "test" still points at public.
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'test' and p.prosrc ~ '\mpublic\.';
  if n > 0 then raise exception '% test functions still mention public.', n; end if;
  select count(*) into n from information_schema.table_constraints c
   join information_schema.constraint_column_usage u using (constraint_name, constraint_schema)
   where c.constraint_schema = 'test' and c.constraint_type = 'FOREIGN KEY' and u.table_schema = 'public';
  if n > 0 then raise exception '% test foreign keys point at public', n; end if;
end $$;
