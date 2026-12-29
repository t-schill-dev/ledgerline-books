import systemCategories from '../data/categories.generated.json';
import { homeOfficeYear, homeShare, emptyMonths, normalizeMonths } from './home-office';
import { Category, HomeOfficeMonth, Transaction } from './models';
import { scheduleC, yearTotals } from './tax';

const categories = systemCategories as unknown as Category[];
const cat = (code: string) => categories.find((c) => c.code === code)!.id;
let n = 0;
const txn = (date: string, amount: number, code: string, extra: Partial<Transaction> = {}) =>
  ({
    id: `t${++n}`,
    account_id: 'a',
    txn_date: date,
    amount,
    category_id: cat(code),
    business_use_pct: 100,
    review_status: 'reviewed',
    payee_name: null,
    description_raw: null,
    ...extra,
  }) as Transaction;

// 110 of 1,400 sq ft, like the owner's tracker (7.857%).
const months = (over: Partial<HomeOfficeMonth> = {}): HomeOfficeMonth[] =>
  emptyMonths().map((m) => ({
    ...m,
    est_rent: 2438.9,
    est_utilities: 200,
    est_other: 52.15,
    ...over,
  }));
const plan = (extra: object = {}) => ({
  method: 'actual' as const,
  office_sqft: 110,
  home_sqft: 1400,
  months: months(),
  ...extra,
});

describe('home office', () => {
  it('works out the business share', () => {
    expect(homeShare(110, 1400)).toBeCloseTo(0.07857, 5);
    expect(homeShare(0, 1400)).toBe(0);
    expect(homeShare(100, 0)).toBe(0);
    expect(homeShare(2000, 1400)).toBe(1);
  });

  it('matches the owner tracker for one month of estimates', () => {
    // January in the tracker: 2,438.90 + 198.78 + 52.15 = 2,689.83, deductible 211.34.
    const p = plan({ months: months({ est_utilities: 198.78 }) });
    const y = homeOfficeYear(p, [], 2026);
    expect(y.rows[0].usedTotal).toBe(2689.83);
    expect(y.rows[0].deductible).toBe(211.34);
    expect(y.monthsInBusiness).toBe(12);
    expect(y.deduction).toBeCloseTo(y.estimatedDeduction, 2);
    expect(y.actualDeduction).toBe(0);
  });

  it('uses a billed amount instead of the estimate, line by line', () => {
    const ledger = [
      txn('2026-02-10', -252.56, 'utilities', { home_expense_kind: 'utilities' }),
      txn('2026-02-12', -30, 'utilities', { home_expense_kind: 'utilities' }),
    ];
    const y = homeOfficeYear(plan(), ledger, 2026);
    const feb = y.rows[1];
    expect(feb.lines.utilities.actual).toBe(282.56);
    expect(feb.lines.utilities.billed).toBe(true);
    expect(feb.lines.utilities.used).toBe(282.56);
    // Rent and other stay on their estimates because nothing was billed for them.
    expect(feb.lines.rent.used).toBe(2438.9);
    expect(feb.lines.rent.billed).toBe(false);
    expect(feb.usedTotal).toBeCloseTo(2438.9 + 282.56 + 52.15, 2);
    expect(y.actualDeduction).toBeCloseTo(282.56 * (110 / 1400), 2);
  });

  it('only utilities use billed bills; rent and other tags are ignored', () => {
    const ledger = [
      txn('2026-02-10', -3000, 'utilities', { home_expense_kind: 'rent' }),
      txn('2026-02-11', -90, 'utilities', { home_expense_kind: 'other' }),
    ];
    const y = homeOfficeYear(plan(), ledger, 2026);
    expect(y.rows[1].lines.rent.billed).toBe(false);
    expect(y.rows[1].lines.rent.used).toBe(2438.9);
    expect(y.rows[1].lines.other.billed).toBe(false);
    expect(y.actualDeduction).toBe(0);
  });

  it('ignores unreviewed, deleted, excluded and other-year bills, and nets refunds', () => {
    const t = (e: Partial<Transaction>, d = '2026-03-05') =>
      txn(d, -100, 'utilities', { home_expense_kind: 'utilities', ...e });
    const ledger = [
      t({ review_status: 'needs_review' }),
      t({ deleted_at: '2026-03-06' }),
      t({ excluded_at: '2026-03-06' }),
      t({}, '2025-03-05'),
      t({ amount: 40 }), // a refund of a bill
      t({}), // counts
    ];
    const y = homeOfficeYear(plan(), ledger, 2026);
    expect(y.rows[2].lines.utilities.actual).toBe(60);
  });

  it('leaves out months marked not in business and reports their bills', () => {
    const m = months();
    m[0] = { ...m[0], in_business: false };
    const ledger = [txn('2026-01-09', -90, 'utilities', { home_expense_kind: 'utilities' })];
    const y = homeOfficeYear(plan({ months: m }), ledger, 2026);
    expect(y.monthsInBusiness).toBe(11);
    expect(y.rows[0].deductible).toBe(0);
    expect(y.skippedBilled).toBe(90);
  });

  it('stops at the as-of month for a year-to-date figure', () => {
    const full = homeOfficeYear(plan(), [], 2026);
    const ytd = homeOfficeYear(plan(), [], 2026, '2026-03-15');
    expect(ytd.monthsInBusiness).toBe(3);
    expect(ytd.deduction).toBeCloseTo(full.deduction / 4, 2);
    // A different year ignores `through`.
    expect(homeOfficeYear(plan(), [], 2026, '2027-03-15').monthsInBusiness).toBe(12);
  });

  it('simplified method: $5 per sq ft up to 300, by months in business', () => {
    const y = homeOfficeYear(plan({ method: 'simplified', office_sqft: 400 }), [], 2026);
    expect(y.deduction).toBe(1500);
    const half = homeOfficeYear(
      plan({ method: 'simplified', office_sqft: 110 }),
      [],
      2026,
      '2026-06-30',
    );
    expect(half.deduction).toBe(275);
  });

  it('is zero with no plan, and tolerates short saved months', () => {
    expect(homeOfficeYear(null, [], 2026).deduction).toBe(0);
    expect(normalizeMonths([{ est_rent: -5 }]).length).toBe(12);
    expect(normalizeMonths([{ est_rent: -5 }])[0].est_rent).toBe(0);
  });
});

describe('home office in totals and Schedule C', () => {
  const ledger = [
    txn('2026-02-01', 20000, 'service_revenue'),
    txn('2026-02-10', -250, 'utilities', { home_expense_kind: 'utilities' }),
    txn('2026-02-11', -100, 'utilities'),
  ];

  it('does not deduct a tagged bill under its own category', () => {
    const t = yearTotals(ledger, categories, 2026);
    // Only the untagged $100 utilities bill is deducted on its own.
    expect(t.deductible).toBe(100);
    expect(t.expenses).toBe(350);
    expect(scheduleC(ledger, categories, 2026).lines.find((l) => l.line === '25')?.amount).toBe(
      100,
    );
  });

  it('adds the home office deduction to deductions and profit', () => {
    const t = yearTotals(ledger, categories, 2026, undefined, [], 700);
    expect(t.homeOffice).toBe(700);
    expect(t.deductible).toBe(800);
    expect(t.profit).toBe(20000 - 800);
  });

  it('shows the worksheet on line 30 and takes it off net profit', () => {
    const s = scheduleC(ledger, categories, 2026, [], 700);
    expect(s.lines.find((l) => l.line === '30')?.amount).toBe(700);
    expect(s.netProfit).toBe(20000 - 100 - 700);
    // Line 30 is not part of total expenses (line 28).
    expect(s.totalExpenses).toBe(100);
  });
});
