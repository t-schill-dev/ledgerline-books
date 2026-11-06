-- Let a signed-in owner see backup history in Settings. Rows hold only file name, size,
-- status and dates (no business data), and are still written only by the backup job
-- with the service role. Ledgerline is a single-owner install, so every signed-in
-- user is that owner.
create policy backups_read on public.backups for select to authenticated using (true);
