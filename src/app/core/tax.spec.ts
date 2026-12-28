import systemCategories from '../data/categories.generated.json';
import taxRows from '../data/tax-parameters.generated.json';
import { Category, TaxParameter, Transaction, TransactionSplit } from './models';
import {
  breakdown,
  estimatedPayments,
  estimateTax,
  incomeTax,
  necDueDate,
  qbiFactor,
  quarterlyExportRows,
  safeHarbor,
  scheduleC,
  seTax,
  taxParams as taxParamsFor,
  timeframeStart,
  vendors1099,
  yearTotals,
} from './tax';

const categories = systemCategories as unknown as Category[];
const rows = taxRows as TaxParameter[];
const taxParams = (year: number, status: Parameters<typeof taxParamsFor>[2]) =>
  taxParamsFor(rows, year, status);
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

const ledger: Transaction[] = [
  txn('2026-01-10', 50000, 'revenue'),
  txn('2026-02-10', -1000, 'meals'),
  txn('2026-03-10', -1200, 'phone_internet', { business_use_pct: 50 }),
  txn('2026-03-11', -3000, 'owner_draw'),
  txn('2026-04-15', -2400, 'estimated_tax'),
  txn('2026-05-01', -2500, 'contract_labor', { payee_name: 'Jordan Lee Design' }),
  txn('2026-05-02', -300, 'legal', { payee_name: 'Smith CPA' }),
  txn('2026-06-01', -99, 'supplies', { review_status: 'needs_review' }),
  txn('2025-12-31', 999, 'revenue'),
];

describe('tax', () => {
  it('totals reviewed P&L activity for the year', () => {
    const t = yearTotals(ledger, categories, 2026);
    expect(t.income).toBe(50000);
    expect(t.expenses).toBe(1000 + 1200 + 2500 + 300);
    // Meals at 50%, phone at 50% business use.
    expect(t.deductible).toBe(500 + 600 + 2500 + 300);
    expect(t.profit).toBe(50000 - 3900);
    expect(t.estimatedPaid).toBe(2400);
    expect(t.pending).toBe(1);
    expect(t.byMonth[0].income).toBe(50000);
  });

  it('shows money in and out, with refunds kept apart from profit', () => {
    const l = [
      txn('2026-03-01', 1500, 'revenue'),
      txn('2026-03-02', -1500, 'revenue'),
      txn('2026-03-03', -200, 'supplies'),
      txn('2026-03-04', 50, 'supplies'),
    ];
    const t = yearTotals(l, categories, 2026);
    expect(t.income).toBe(0);
    expect(t.incomeIn).toBe(1500);
    expect(t.incomeBack).toBe(1500);
    expect(t.expenses).toBe(150);
    expect(t.expensesOut).toBe(200);
    expect(t.expensesBack).toBe(50);
    expect(t.byMonth[2].income).toBe(1500);
    expect(t.byMonth[2].expenses).toBe(200);
  });

  it('applies brackets', () => {
    const p = taxParams(2026, 'single');
    expect(incomeTax(12400, p.brackets)).toBeCloseTo(1240);
    expect(incomeTax(50400, p.brackets)).toBeCloseTo(1240 + 38000 * 0.12);
  });

  it('refuses to estimate without tax figures', () => {
    expect(() => taxParamsFor([], 2026, 'single')).toThrow(/No tax figures/);
  });

  it('reads brackets and the SE floor from the tax_parameters rows', () => {
    const p = taxParams(2026, 'mfj');
    expect(p.brackets.map(([, r]) => r)).toEqual([0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37]);
    expect(p.brackets[0][0]).toBe(24800);
    expect(p.brackets.at(-1)![0]).toBe(Infinity);
    expect(p.seMinEarnings).toBe(400);
  });

  it('estimates federal tax for a full year', () => {
    const totals = yearTotals(ledger, categories, 2026);
    const e = estimateTax(totals, {
      params: taxParams(2026, 'single'),
      asOf: '2026-12-31',
      otherIncome: 0,
      stateRate: 0,
    });
    const se = 46100 * 0.9235 * 0.153;
    expect(e.seTax).toBeCloseTo(se, 0);
    const preQbi = 46100 - se / 2 - 16100;
    expect(e.qbiDeduction).toBeCloseTo(0.2 * preQbi, 0);
    expect(e.federalTotal).toBeGreaterThan(e.seTax);
    expect(e.remaining).toBeCloseTo(e.federalTotal - 2400, 2);
    expect(e.nextDue?.quarter).toBe(4);
  });

  it('builds Schedule C lines', () => {
    const s = scheduleC(ledger, categories, 2026);
    expect(s.grossIncome).toBe(50000);
    expect(s.lines.find((l) => l.line === '24b')?.amount).toBe(500);
    expect(s.lines.find((l) => l.line === '27a')?.amount).toBe(600);
    expect(s.totalExpenses).toBe(3900);
    expect(s.netProfit).toBe(46100);
    expect(s.lines.map((l) => l.line)).toEqual(['1', '11', '17', '24b', '27a']);
  });

  it('flags 1099-NEC vendors and W-9s on file', () => {
    const files = [{ kind: 'w9', vendor_name: 'Jordan Lee Design' }] as never;
    const v = vendors1099(ledger, categories, files, 2026, 2000);
    expect(v).toEqual([
      { payee: 'Jordan Lee Design', paid: 2500, needsForm: true, w9OnFile: true },
      { payee: 'Smith CPA', paid: 300, needsForm: false, w9OnFile: false },
    ]);
  });

  it('moves the 1099-NEC deadline off weekends', () => {
    expect(necDueDate(rows, 2026)).toBe('2027-02-01'); // Jan 31, 2027 is a Sunday
    expect(necDueDate(rows, 2024)).toBe('2025-01-31');
  });
  describe('split transactions', () => {
    const line = (transaction_id: string, code: string, amount: number, use = 100) =>
      ({
        id: `${transaction_id}-${code}`,
        transaction_id,
        category_id: cat(code),
        amount,
        business_use_pct: use,
        memo: null,
      }) as TransactionSplit;
    // One $200.10 store receipt: supplies, meals (50% limit) and a personal part at 0% business use.
    const receipt = txn('2026-07-01', -200.1, 'uncategorized', { id: 'rcpt', is_split: true });
    const splits = [
      line('rcpt', 'supplies', -120.05),
      line('rcpt', 'meals', -60.03),
      line('rcpt', 'supplies', -20.02, 0),
    ];
    const books = [txn('2026-07-02', 1000, 'revenue'), receipt];

    it('uses the lines, not the parent category, in year totals', () => {
      const t = yearTotals(books, categories, 2026, undefined, splits);
      expect(t.income).toBe(1000);
      expect(t.expenses).toBeCloseTo(200.1, 10);
      // 120.05 + 60.03 * 50% + 20.02 * 0%
      expect(t.deductible).toBeCloseTo(120.05 + 30.015, 10);
      expect(t.byCategory.map((r) => r.category.code).sort()).toEqual(['meals', 'supplies']);
      const supplies = t.byCategory.find((r) => r.category.code === 'supplies')!;
      expect(supplies.amount).toBeCloseTo(140.07, 10);
      expect(t.byMonth[6].expenses).toBeCloseTo(200.1, 10);
      expect(t.pending).toBe(0);
    });

    it('would miss the expense if the lines were ignored', () => {
      expect(yearTotals(books, categories, 2026).expenses).toBe(0);
    });

    it('puts each line on its own Schedule C line', () => {
      const s = scheduleC(books, categories, 2026, splits);
      const line = (l: string) => s.lines.find((x) => x.line === l)?.amount;
      const suppliesLine = categories.find((c) => c.code === 'supplies')!.schedule_c_line!;
      const mealsLine = categories.find((c) => c.code === 'meals')!.schedule_c_line!;
      expect(line(suppliesLine)).toBeCloseTo(120.05, 10);
      expect(line(mealsLine)).toBeCloseTo(30.015, 10);
      expect(s.netProfit).toBeCloseTo(1000 - 150.065, 10);
    });

    it('matches the same purchase entered as separate transactions', () => {
      const separate = [
        txn('2026-07-02', 1000, 'revenue'),
        txn('2026-07-01', -120.05, 'supplies'),
        txn('2026-07-01', -60.03, 'meals'),
        txn('2026-07-01', -20.02, 'supplies', { business_use_pct: 0 }),
      ];
      const a = yearTotals(separate, categories, 2026);
      const b = yearTotals(books, categories, 2026, undefined, splits);
      expect(b.expenses).toBeCloseTo(a.expenses, 10);
      expect(b.deductible).toBeCloseTo(a.deductible, 10);
      expect(b.profit).toBeCloseTo(a.profit, 10);
      expect(scheduleC(books, categories, 2026, splits).netProfit).toBeCloseTo(
        scheduleC(separate, categories, 2026).netProfit,
        10,
      );
    });

    it('feeds the tax estimate through the profit', () => {
      const p = taxParams(2026, 'single');
      const opts = { params: p, asOf: '2026-12-31', otherIncome: 0, stateRate: 0 };
      const est = estimateTax(yearTotals(books, categories, 2026, undefined, splits), opts);
      const flat = estimateTax(yearTotals(books, categories, 2026), opts);
      expect(est.projectedProfit).toBeCloseTo(1000 - 150.065, 6);
      expect(est.projectedProfit).toBeLessThan(flat.projectedProfit);
    });

    it('counts split lines toward a 1099 vendor by line category', () => {
      const bill = txn('2026-08-01', -900, 'uncategorized', {
        id: 'bill',
        is_split: true,
        payee_name: 'Jordan Lee Design',
      });
      const lines = [line('bill', 'contract_labor', -600), line('bill', 'supplies', -300)];
      const v = vendors1099([bill], categories, [], 2026, 600, lines);
      expect(v).toHaveLength(1);
      expect(v[0].paid).toBe(600);
      expect(v[0].needsForm).toBe(true);
      expect(vendors1099([bill], categories, [], 2026, 600, [])).toEqual([]);
    });
  });

  it('has its own brackets for married filing separately and head of household', () => {
    const mfs = taxParams(2026, 'mfs');
    const single = taxParams(2026, 'single');
    expect(mfs.brackets[5][0]).toBe(384350); // 35% ends here for separate filers
    expect(single.brackets[5][0]).toBe(640600);
    expect(mfs.stdDeduction).toBe(16100);
    expect(mfs.qbiThreshold).toBe(201750);
    expect(taxParams(2026, 'hoh').brackets[3][0]).toBe(201750); // not 201,775
    expect(taxParams(2026, 'hoh').stdDeduction).toBe(24150);
    // $500,000 taxable: single pays 35% on the slice to 500,000, separate filers pay 37% above 384,350.
    expect(incomeTax(500000, single.brackets)).toBeCloseTo(58448 + 0.35 * (500000 - 256225), 2);
    expect(incomeTax(500000, mfs.brackets)).toBeCloseTo(
      58448 + 0.35 * (384350 - 256225) + 0.37 * (500000 - 384350),
      2,
    );
  });

  it('matches the 2026 IRS figures', () => {
    const p = taxParams(2026, 'single');
    expect(p.ssWageBase).toBe(184500);
    expect(p.mileageRate).toBe(0.725);
    expect(p.stdDeduction).toBe(16100);
    expect(taxParams(2026, 'mfj').stdDeduction).toBe(32200);
    expect(p.qbiThreshold).toBe(201750);
    expect(taxParams(2026, 'mfj').qbiThreshold).toBe(403500);
    expect(p.qbiPhaseInRange).toBe(75000);
    expect(taxParams(2026, 'mfj').qbiPhaseInRange).toBe(150000);
    expect(p.nec1099Threshold).toBe(2000);
    expect(p.dueDates).toEqual(['2026-04-15', '2026-06-15', '2026-09-15', '2027-01-15']);
    expect(p.safeHarbor).toEqual({
      currentPct: 0.9,
      priorPct: 1,
      priorPctHigh: 1.1,
      highAgi: 150000,
      minOwed: 1000,
    });
    expect(taxParams(2026, 'mfs').safeHarbor.highAgi).toBe(75000);
  });

  it('worked example: self-employment tax on $100,000 profit', () => {
    const se = seTax(100000, taxParams(2026, 'single'));
    // 92,350 x 12.4% = 11,451.40, plus 92,350 x 2.9% = 2,678.15.
    expect(se.total).toBeCloseTo(14129.55, 2);
    expect(se.half).toBeCloseTo(7064.775, 3);
  });

  it('worked example: wage base cap and additional Medicare tax on $250,000 profit', () => {
    const se = seTax(250000, taxParams(2026, 'single'));
    // Earnings 230,875. Social Security stops at 184,500 (22,878). Medicare 6,695.375.
    // Additional Medicare: (230,875 - 200,000) x 0.9% = 277.875.
    expect(se.total).toBeCloseTo(22878 + 6695.375 + 277.875, 3);
    expect(se.half).toBeCloseTo((22878 + 6695.375) / 2, 3);
    expect(seTax(250000, taxParams(2026, 'mfj')).total).toBeCloseTo(22878 + 6695.375, 3);
  });

  it('charges no self-employment tax under $400 of earnings', () => {
    expect(seTax(400, taxParams(2026, 'single')).total).toBe(0);
    expect(seTax(500, taxParams(2026, 'single')).total).toBeGreaterThan(0);
  });

  it('phases the QBI deduction out for a service business', () => {
    const p = taxParams(2026, 'single');
    expect(qbiFactor(150000, p)).toBe(1);
    expect(qbiFactor(201750, p)).toBe(1);
    // Halfway through the $75,000 range: applicable 50%, so 25% of the deduction is left.
    expect(qbiFactor(201750 + 37500, p)).toBeCloseTo(0.25, 6);
    expect(qbiFactor(276750, p)).toBe(0);
    expect(qbiFactor(400000, p)).toBe(0);
    expect(qbiFactor(403500 + 75000, taxParams(2026, 'mfj'))).toBeCloseTo(0.25, 6);
  });

  it('worked example: federal estimate for $100,000 profit, single', () => {
    const totals = { profit: 100000, deductible: 0, estimatedPaid: 0 } as never;
    const e = estimateTax(totals, {
      params: taxParams(2026, 'single'),
      asOf: '2026-12-31',
      otherIncome: 0,
      stateRate: 0,
    });
    // SE tax 14,129.55. AGI 100,000 - 7,064.775 = 92,935.225. Less 16,100 = 76,835.225.
    // QBI is 20% of the smaller of 92,935.225 and 76,835.225 = 15,367.045.
    // Taxable 61,468.18: 5,800 + 22% of 11,068.18 = 8,234.99.
    expect(e.seTax).toBeCloseTo(14129.55, 2);
    expect(e.qbiDeduction).toBeCloseTo(15367.045, 3);
    expect(e.taxableIncome).toBeCloseTo(61468.18, 2);
    expect(e.incomeTax).toBeCloseTo(8234.99, 1);
    expect(e.federalTotal).toBeCloseTo(22364.54, 1);
    expect(e.marginalRate).toBe(0.22);
    expect(e.qbiLimited).toBe(false);
  });

  it('worked example: partial QBI deduction for $300,000 profit, single', () => {
    const totals = { profit: 300000, deductible: 0, estimatedPaid: 0 } as never;
    const p = taxParams(2026, 'single');
    const e = estimateTax(totals, { params: p, asOf: '2026-12-31', otherIncome: 0, stateRate: 0 });
    const se = seTax(300000, p);
    const preQbi = 300000 - se.half - 16100;
    expect(preQbi).toBeGreaterThan(201750);
    expect(preQbi).toBeLessThan(276750);
    expect(e.qbiLimited).toBe(true);
    expect(e.qbiFactor).toBeGreaterThan(0);
    expect(e.qbiFactor).toBeLessThan(1);
    expect(e.qbiDeduction).toBeCloseTo(0.2 * (300000 - se.half) * e.qbiFactor, 2);
  });

  describe('safe harbor', () => {
    const p = taxParams(2026, 'single');
    const none = { priorYearTax: null, priorYearAgi: null };

    it('uses 100% of last year when AGI was $150,000 or less', () => {
      // Last year tax 20,000, AGI 100,000: 20,000. This year 90% of 30,000 = 27,000.
      const s = safeHarbor(
        30000,
        [],
        p,
        { priorYearTax: 20000, priorYearAgi: 100000 },
        '2026-01-02',
      );
      expect(s.priorYearPct).toBe(1);
      expect(s.priorYearTarget).toBe(20000);
      expect(s.currentYearTarget).toBe(27000);
      expect(s.requiredAnnual).toBe(20000);
      expect(s.basis).toBe('prior_year');
      expect(s.quarters.map((q) => q.amount)).toEqual([5000, 5000, 5000, 5000]);
      expect(s.quarters.map((q) => q.dueDate)).toEqual(p.dueDates);
    });

    it('uses 110% of last year when AGI was over $150,000', () => {
      const s = safeHarbor(
        30000,
        [],
        p,
        { priorYearTax: 20000, priorYearAgi: 180000 },
        '2026-01-02',
      );
      expect(s.priorYearPct).toBe(1.1);
      expect(s.requiredAnnual).toBe(22000);
      expect(s.quarters.map((q) => q.amount)).toEqual([5500, 5500, 5500, 5500]);
      // Exactly $150,000 is not over the limit.
      const edge = safeHarbor(
        30000,
        [],
        p,
        { priorYearTax: 20000, priorYearAgi: 150000 },
        '2026-01-02',
      );
      expect(edge.requiredAnnual).toBe(20000);
    });

    it('uses 90% of this year when that is smaller', () => {
      // Last year 40,000 at AGI 160,000 is 44,000. This year 90% of 30,000 = 27,000.
      const s = safeHarbor(
        30000,
        [],
        p,
        { priorYearTax: 40000, priorYearAgi: 160000 },
        '2026-01-02',
      );
      expect(s.requiredAnnual).toBe(27000);
      expect(s.basis).toBe('current_year');
      expect(s.quarters[0].amount).toBe(6750);
    });

    it('uses 90% of this year until last year is entered', () => {
      const s = safeHarbor(30000, [], p, none, '2026-01-02');
      expect(s.priorYearTarget).toBeNull();
      expect(s.requiredAnnual).toBe(27000);
    });

    it('assumes the higher 110% when last year tax is entered without AGI', () => {
      const s = safeHarbor(30000, [], p, { priorYearTax: 20000, priorYearAgi: null }, '2026-01-02');
      expect(s.assumedHighAgi).toBe(true);
      expect(s.requiredAnnual).toBe(22000);
    });

    it('uses the $75,000 AGI limit for married filing separately', () => {
      const mfs = taxParams(2026, 'mfs');
      const s = safeHarbor(
        30000,
        [],
        mfs,
        { priorYearTax: 20000, priorYearAgi: 80000 },
        '2026-01-02',
      );
      expect(s.priorYearPct).toBe(1.1);
    });

    it('needs no payments when the year owes under $1,000', () => {
      const s = safeHarbor(999.99, [], p, none, '2026-01-02');
      expect(s.basis).toBe('none_needed');
      expect(s.requiredAnnual).toBe(0);
      expect(s.quarters.every((q) => q.status === 'paid')).toBe(true);
      expect(safeHarbor(1000, [], p, none, '2026-01-02').basis).toBe('current_year');
    });

    it('needs nothing when last year had no tax', () => {
      const s = safeHarbor(30000, [], p, { priorYearTax: 0, priorYearAgi: 20000 }, '2026-01-02');
      expect(s.requiredAnnual).toBe(0);
      expect(s.basis).toBe('prior_year');
    });

    it('matches the IRS Publication 505 example', () => {
      // Prior-year tax 42,581 at AGI 180,000 gives 110% = 46,839.10; 90% of 71,253 = 64,127.70.
      const s = safeHarbor(
        71253,
        [],
        p,
        { priorYearTax: 42581, priorYearAgi: 180000 },
        '2026-01-02',
      );
      expect(s.currentYearTarget).toBeCloseTo(64127.7, 2);
      expect(s.priorYearTarget).toBeCloseTo(46839.1, 2);
      expect(s.requiredAnnual).toBeCloseTo(46839.1, 2);
    });

    it('splits cents so the four payments add up exactly', () => {
      const s = safeHarbor(11111.12, [], p, none, '2026-01-02'); // 90% = 10,000.008 -> 10,000.01
      expect(s.requiredAnnual).toBe(10000.01);
      expect(s.quarters.map((q) => q.amount)).toEqual([2500, 2500, 2500, 2500.01]);
      const total = s.quarters.reduce((t, q) => t + Math.round(q.amount * 100), 0);
      expect(total).toBe(1000001);
    });

    it('tracks paid and remaining for each quarter', () => {
      const prior = { priorYearTax: 20000, priorYearAgi: 100000 };
      const pays = [
        { date: '2026-04-10', amount: 5000 },
        { date: '2026-06-20', amount: 5000 }, // five days late: counts toward the third quarter
      ];
      const s = safeHarbor(30000, pays, p, prior, '2026-12-12');
      expect(s.quarters.map((q) => q.status)).toEqual(['paid', 'late', 'paid', 'upcoming']);
      expect(s.quarters.map((q) => q.remaining)).toEqual([0, 5000, 0, 5000]);
      expect(s.paid).toBe(10000);
      expect(s.remaining).toBe(10000);
    });

    it('carries an extra payment into the next quarter', () => {
      const s = safeHarbor(
        30000,
        [{ date: '2026-04-01', amount: 10000 }],
        p,
        { priorYearTax: 20000, priorYearAgi: 1 },
        '2026-04-02',
      );
      expect(s.quarters.map((q) => q.remaining)).toEqual([0, 0, 5000, 5000]);
      expect(s.quarters[1].paid).toBe(5000);
    });

    it('counts the January payment toward the year it is due for', () => {
      const ledger2 = [
        txn('2026-04-10', -4000, 'estimated_tax'),
        txn('2027-01-10', -3000, 'estimated_tax'),
        txn('2027-01-20', -900, 'estimated_tax'),
        txn('2026-05-01', -100, 'estimated_tax', { review_status: 'needs_review' }),
      ];
      const pays = estimatedPayments(ledger2, categories, 2026, p.dueDates[3]);
      expect(pays).toEqual([
        { date: '2026-04-10', amount: 4000 },
        { date: '2027-01-10', amount: 3000 },
      ]);
    });

    it('leaves state payments out of the federal payments and totals', () => {
      const ledger2 = [
        txn('2026-04-10', -4000, 'estimated_tax'),
        txn('2026-04-12', -700, 'estimated_tax', { tax_payment_kind: 'state' }),
        txn('2026-06-10', -1000, 'estimated_tax', { tax_payment_kind: 'federal' }),
      ];
      const pays = estimatedPayments(ledger2, categories, 2026, p.dueDates[3]);
      expect(pays).toEqual([
        { date: '2026-04-10', amount: 4000 },
        { date: '2026-06-10', amount: 1000 },
      ]);
      expect(yearTotals(ledger2, categories, 2026).estimatedPaid).toBe(5000);
    });
  });
});

describe('quarterly export', () => {
  it('lists each quarter, a total and the estimate reminder', () => {
    const p = taxParamsFor(rows, 2026, 'single');
    const s = safeHarbor(
      30000,
      [{ date: '2026-04-10', amount: 5000 }],
      p,
      { priorYearTax: 20000, priorYearAgi: 100000 },
      '2026-12-12',
    );
    const out = quarterlyExportRows(s, 2026);
    expect(out[0]).toEqual(['Q1 2026', '2026-04-15', '5000.00', '5000.00', '0.00', 'Paid']);
    expect(out[1]).toEqual(['Q2 2026', '2026-06-15', '5000.00', '0.00', '5000.00', 'Past due']);
    expect(out[4]).toEqual(['Total', '', '20000.00', '5000.00', '15000.00', '']);
    expect(out.at(-1)![0]).toMatch(/CPA to review/);
  });
});

describe('breakdown and timeframes', () => {
  it('computes window starts', () => {
    expect(timeframeStart('month', '2026-12-24')).toBe('2026-12-01');
    expect(timeframeStart('quarter', '2026-11-05')).toBe('2026-10-01');
    expect(timeframeStart('ytd', '2026-12-24')).toBe('2026-01-01');
    expect(timeframeStart('last12', '2026-12-24')).toBe('2026-01-01');
    expect(timeframeStart('last12', '2026-03-10')).toBe('2025-04-01');
  });

  it('groups income by payee and expenses by category inside the window', () => {
    const l = [
      txn('2026-12-02', 10000, 'revenue', { payee_name: 'Client A' }),
      txn('2026-12-09', 5000, 'revenue', { payee_name: 'Client A' }),
      txn('2026-12-10', 2500, 'revenue', { payee_name: 'Client B' }),
      txn('2026-11-30', 9999, 'revenue', { payee_name: 'Client C' }),
      txn('2026-12-11', -4000, 'software'),
      txn('2026-12-12', 1000, 'software'),
      txn('2026-12-13', -15000, 'revenue', { payee_name: 'Client A' }),
    ];
    const b = breakdown(l, categories, '2026-12-01', '2026-12-31');
    expect(b.income).toEqual([
      { label: 'Client A', amount: 15000 },
      { label: 'Client B', amount: 2500 },
    ]);
    expect(b.expenses.length).toBe(1);
    expect(b.expenses[0].amount).toBe(4000);
  });
});
