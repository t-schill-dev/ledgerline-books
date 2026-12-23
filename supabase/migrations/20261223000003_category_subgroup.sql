-- Lets a business choose which expense group (in the category pickers) one of its own
-- categories is listed under. Null means follow the category it reports under.
alter table public.categories add column subgroup text
  check (subgroup in ('office', 'travel', 'professional', 'taxes', 'other'));
