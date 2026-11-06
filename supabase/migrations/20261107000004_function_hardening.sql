-- Fixes from Supabase's security advisor.
-- Trigger functions are never called directly, so nobody needs EXECUTE through the API.
revoke execute on function public.audit_row() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
-- RLS policies call this as the signed-in user; visitors who aren't signed in never need it.
revoke execute on function public.my_business_ids() from public, anon;
grant execute on function public.my_business_ids() to authenticated;
-- Pin the search path so a same-named object in another schema can't be swapped in.
alter function public.block_hard_delete() set search_path = public;
