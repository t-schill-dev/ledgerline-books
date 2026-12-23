-- Gives people who already have a login a profile in "test", so they can sign in to QA.
-- New logins get theirs from the on_auth_user_created_test trigger.
insert into test.profiles (id, full_name)
select id, coalesce(raw_user_meta_data->>'full_name', '') from auth.users
on conflict (id) do nothing;
