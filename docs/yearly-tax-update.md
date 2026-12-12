# Yearly tax update checklist

Do this every autumn, when the IRS publishes next year's inflation adjustments (usually October or November), and again in January before the first estimated payment. Until it is done, the app uses the latest year on file and shows a notice on the quarterly payments panel.

1. **Collect the sources** and open each one:
   - IRS Revenue Procedure with the new inflation adjustments (brackets, standard deduction, QBI threshold, Section 179, 2026 was Rev. Proc. 2025-32).
   - SSA "Contribution and Benefit Base" page for the Social Security wage base.
   - IRS notice for the standard mileage rate (published in December).
   - IRS Publication 505 for the new year (estimated tax due dates, safe harbor rules, QBI notes).
   - Instructions for Forms 1099-MISC and 1099-NEC (reporting threshold and due date).
   - Check for new tax law that changes a rule, not just a number (for example QBI, SE tax, safe harbor).
2. **Write a new migration** named `YYYYMMDDHHMMSS_tax_parameters_<year>.sql`. Copy `supabase/migrations/20261212000007_tax_parameters_update.sql`, change the year and values, and keep `on conflict (tax_year, code, filing_status) do update`. Every row needs a `source_url` that points to the IRS or SSA page. Do not edit old migrations.
3. **Check every code** in `docs/tax-review-for-cpa.md`, including all four filing statuses for brackets, standard deduction, QBI threshold and additional Medicare threshold.
4. **Due dates**: write each `EST_TAX_DUE_Q1..Q4` as the real date. If one lands on a weekend or federal holiday, use the next business day. Add `FORM_1099_NEC_DUE` the same way.
5. **Update the unit tests** in `src/app/core/tax.spec.ts`: the "matches the 2026 IRS figures" test and the worked examples. Add the new year's expected numbers.
6. **Run** `npm test`, `npm run build`, and `supabase/tests/run.sh`.
7. **Owner applies the migration by hand** to the live database after approval. Never apply it before the numbers have been checked.
8. **Send `docs/tax-review-for-cpa.md` to the CPA** with the new year's changes. Update the "last checked" date at the top once the CPA has looked at it, and write down what they said. Do not describe the logic as reviewed until they have.
9. **Check the screens**: the dashboard tax card, Quarterly payments panel, and Reports > Quarterly schedule (CSV and printable view) for the new year.
