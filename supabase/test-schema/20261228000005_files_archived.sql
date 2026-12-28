-- Generated from supabase/migrations/20261228000005_files_archived.sql for schema "test". Do not edit.
-- Archived files: the stored copy was removed to free up space after the owner downloaded it.
-- The record (name, vendor, amount, date, transaction link) stays, so a transaction that had
-- a receipt still counts as having one.
alter table test.files
  add column archived_at timestamptz;
