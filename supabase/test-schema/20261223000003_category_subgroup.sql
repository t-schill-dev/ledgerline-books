-- Generated from supabase/migrations/20261223000003_category_subgroup.sql for schema "test". Do not edit.
-- Lets a business choose which expense group (in the category pickers) one of its own
-- categories is listed under. Null means follow the category it reports under.
alter table test.categories add column subgroup text
  check (subgroup in ('office', 'travel', 'professional', 'taxes', 'other'));
