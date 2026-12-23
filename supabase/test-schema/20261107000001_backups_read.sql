-- Generated from supabase/migrations/20261107000001_backups_read.sql for schema "test". Do not edit.
-- Let a signed-in owner see backup history in Settings. Rows hold only file name, size,
-- status and dates (no business data), and are still written only by the backup job
-- with the service role. Ledgerline is a single-owner install, so every signed-in
-- user is that owner.
create policy backups_read on test.backups for select to authenticated using (true);
