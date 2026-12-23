-- Generated from supabase/migrations/20261107000002_tax_parameters_more.sql for schema "test". Do not edit.
-- Tax figures the app used to hardcode. The tax_parameters table is the source of truth.
insert into test.tax_parameters (tax_year, code, filing_status, value, value_text, source_url) values
  (2026, 'BRACKET_TOP_RATE', 'all', 0.37, null, 'https://www.irs.gov/filing/federal-income-tax-rates-and-brackets'),
  (2026, 'SE_MIN_EARNINGS', 'all', 400, null, 'https://www.irs.gov/businesses/small-businesses-self-employed/self-employment-tax-social-security-and-medicare-taxes'),
  (2026, 'FORM_1099_NEC_DUE', 'all', null, '2027-02-01', 'https://www.irs.gov/instructions/i1099mec (Jan 31, 2027 is a Sunday)');
