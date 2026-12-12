# Tax logic for CPA review

Ledgerline Books shows federal tax **estimates** for a single-member LLC that files Schedule C on the cash basis. The figures and formulas below have **not** been reviewed or approved by a CPA. The screens and exports say "estimate for your CPA to review". Nothing is filed, and nothing here is tax advice.

Code: `src/app/core/tax.ts` (formulas) and `src/app/core/tax-plan.ts` (wiring). Tests with worked examples: `src/app/core/tax.spec.ts`. Figures live in the `tax_parameters` table (seeded by `supabase/migrations/20261106000003_seed.sql`, `20261107000002_tax_parameters_more.sql`, and corrected by `20261212000007_tax_parameters_update.sql`). Figures last checked against the sources below on 2026-12-12.

## Please confirm

1. The assumptions in the last section, especially: no W-2 wages, consulting treated as a specified service business (SSTB), no credits or withholding, state tax as a flat rate.
2. That the safe harbor is shown the right way (equal quarterly payments, no annualized income method).
3. The QBI phase-in shortcut for a business with no W-2 wages.
4. The 2026 figures in the tables, against the source links.

## Formulas

Let P be projected profit: year-to-date profit divided by the share of the year that has passed (the as-of day counts, so Dec 31 means the full year). Profit is reviewed income minus deductible expenses (meals at 50%, mixed-use items at their business-use percentage; owner draws, transfers and tax payments are not expenses; interest income is excluded).

| Step | Formula |
|---|---|
| Net SE earnings | E = P x 92.35%. Zero if E is under $400. |
| Social Security | min(E, wage base) x 12.4% |
| Medicare | E x 2.9% |
| Additional Medicare | (E - threshold) x 0.9% when E is over the threshold for the filing status |
| SE tax | Social Security + Medicare + Additional Medicare |
| SE deduction | (Social Security + Medicare) / 2. The additional tax is not deducted. |
| AGI | P - SE deduction + other income (profile setting) |
| Taxable before QBI | max(0, AGI - standard deduction) |
| QBI income | max(0, P - SE deduction) |
| QBI factor | 1 if taxable before QBI is at or under the threshold. Otherwise A x A, where A = 1 - (excess over threshold / phase-in range). 0 once the excess reaches the range. |
| QBI deduction | min( max(20% x QBI income x factor, $400 when QBI income is at least $1,000), 20% x taxable before QBI ) |
| Taxable income | taxable before QBI - QBI deduction |
| Income tax | Sum over the ordinary brackets for the filing status |
| Federal total | SE tax + income tax |
| State tax | max(0, P) x the state rate in the profile (flat, on profit) |
| Remaining | max(0, federal total - estimated payments recorded in the year) |
| Deduction savings (dashboard) | Recorded deductions x SE factor x 15.3%, plus (deductions - half of that) x (1 - 20% x QBI factor) x marginal rate |

### Safe harbor and quarterly payments

| Step | Formula |
|---|---|
| This-year target | 90% x federal total |
| Last-year target | 100% x last year's total tax (Form 1040 line 24), or 110% when last year's AGI was over $150,000 ($75,000 for married filing separately). Exactly at the limit counts as 100%. |
| Required for the year | The smaller of the two targets. Only this-year target until last year's tax is entered. If last year's tax is entered without AGI, 110% is assumed. |
| No payments needed | When federal total is under $1,000 |
| Quarterly amount | Required / 4, rounded to cents. Q4 takes the rounding difference. |
| Paid in a quarter | Payments recorded as "Estimated tax payment" (category code `estimated_tax`) dated up to that quarter's due date and after the previous one. Q4 includes payments through its due date in January of the next year. |
| Late payments | A payment after a due date counts toward the next quarter. Extra paid in one quarter carries forward. |
| Remaining | Quarterly amount - paid (including carry-forward) |

Pub. 505 worked example (in the tests): last year's tax $42,581 at AGI $180,000 gives 110% = $46,839.10; 90% of a projected $71,253 is $64,127.70; the required payment is $46,839.10.

## Parameters (tax year 2026)

| Code | Value | Source |
|---|---|---|
| SS_WAGE_BASE | $184,500 | https://www.ssa.gov/oact/cola/cbb.html |
| SE_SS_RATE / SE_MEDICARE_RATE / SE_TAX_RATE | 12.4% / 2.9% / 15.3% | https://www.irs.gov/taxtopics/tc554 |
| SE_EARNINGS_FACTOR | 92.35% | https://www.irs.gov/taxtopics/tc554 |
| SE_MIN_EARNINGS | $400 | https://www.irs.gov/taxtopics/tc554 |
| ADDL_MEDICARE_RATE | 0.9% | https://www.irs.gov/taxtopics/tc560 |
| ADDL_MEDICARE_THRESHOLD | single and HOH $200,000; MFJ $250,000; MFS $125,000 | https://www.irs.gov/taxtopics/tc560 |
| STD_DEDUCTION | single and MFS $16,100; MFJ $32,200; HOH $24,150 | https://www.irs.gov/pub/irs-drop/rp-25-32.pdf |
| QBI_RATE | 20% | https://www.irs.gov/pub/irs-drop/rp-25-32.pdf |
| QBI_THRESHOLD | single, HOH and MFS $201,750; MFJ $403,500 | https://www.irs.gov/pub/irs-drop/rp-25-32.pdf |
| QBI_PHASE_IN_RANGE | $75,000; MFJ $150,000 | https://www.irs.gov/publications/p505 (What's New for 2026) |
| QBI_MIN_DEDUCTION | $400 when QBI is at least $1,000 | https://www.irs.gov/publications/p505 (What's New for 2026) |
| MILEAGE_RATE | 72.5 cents per mile | https://www.irs.gov/pub/irs-drop/n-26-10.pdf |
| FORM_1099_NEC_THRESHOLD | $2,000 (payments made after Dec 31, 2025) | https://www.irs.gov/instructions/i1099mec |
| SAFE_HARBOR_CURRENT_PCT / PRIOR_PCT / PRIOR_PCT_HIGH | 90% / 100% / 110% | https://www.irs.gov/publications/p505 |
| SAFE_HARBOR_HIGH_AGI | $150,000; MFS $75,000 | https://www.irs.gov/publications/p505 |
| SAFE_HARBOR_MIN_OWED | $1,000 | https://www.irs.gov/publications/p505 |
| EST_TAX_DUE_Q1..Q4 | Apr 15 2026, Jun 15 2026, Sep 15 2026, Jan 15 2027 | https://www.irs.gov/publications/p505 |
| BRACKET_TOP_RATE | 37% | https://www.irs.gov/publications/p505 (2026 Tax Rate Schedules) |

Ordinary income brackets, top of each bracket (source: Rev. Proc. 2025-32, https://www.irs.gov/pub/irs-drop/rp-25-32.pdf, and the Pub. 505 2026 rate schedules):

| Rate | Single | MFJ | MFS | HOH |
|---|---|---|---|---|
| 10% | $12,400 | $24,800 | $12,400 | $17,700 |
| 12% | $50,400 | $100,800 | $50,400 | $67,450 |
| 22% | $105,700 | $211,400 | $105,700 | $105,700 |
| 24% | $201,775 | $403,550 | $201,775 | $201,750 |
| 32% | $256,225 | $512,450 | $256,225 | $256,200 |
| 35% | $640,600 | $768,700 | $384,350 | $640,600 |
| 37% | above | above | above | above |

Other seeded figures not used in the estimate (Section 179, de minimis safe harbor, SALT cap, Form 1099-K, meals percentage) are listed in the seed migrations with their sources; they are shown for reference only.

## What was corrected in the review

- Head of household 24% bracket top was $201,775; the IRS figure is $201,750.
- Married filing separately used the single brackets. It now has its own 35% bracket top ($384,350) and QBI threshold.
- QBI was dropped completely above the threshold. It now phases out over the $75,000 / $150,000 range and applies the $400 minimum.
- The 0.9% additional Medicare tax was missing. It is now included.
- Safe harbor (90% / 100% / 110% / $1,000) and quarterly amounts were not shown. They are now.
- Source links for several rows were names ("IRS Schedule SE") or secondary sites. They now point to IRS or SSA pages.

## Assumptions and known limits

- Single-member LLC taxed as a sole proprietor (Schedule C), cash basis, one business.
- No W-2 wages. The full Social Security wage base is used by the business, and the additional Medicare tax counts only self-employment earnings. Spouse earnings on a joint return are not modeled.
- The business is treated as a specified service business (consulting, training). With no W-2 wages or property, the QBI deduction in the phase-in range is 20% x QBI x A x A. Above the range it is zero (except the $400 minimum).
- Only the standard deduction. No itemized deductions, credits, withholding, capital gains, or other taxes. "Other income" is one number in the profile and is added to AGI.
- Self-employed health insurance, retirement contributions and the home office simplified method are not modeled beyond what is categorized as an expense.
- State tax is a flat percentage of profit. It is not part of the safe harbor.
- Safe harbor assumes last year was a full 12-month year and the owner was a US citizen or resident. The farm and fishing rule and the annualized income method are not modeled. Quarterly amounts are always equal.
- Payments are matched by transaction date and the "Estimated tax payment" category. Federal and state payments share the category, so state payments would be counted as federal. The `estimated_payments` table exists but is not used yet.
- Last year's tax and AGI are typed in by the owner and kept in the browser (local storage), not in the database.
- Weekend and holiday due dates are stored as the shifted date where the IRS shifts them. The 2026 dates all fall on weekdays.
- If the IRS figures for a year are not loaded, the app uses the latest earlier year and says so on screen.
