import systemCategories from '../data/categories.generated.json';
import taxRows from '../data/tax-parameters.generated.json';
import { Category, TaxParameter, Transaction, TransactionSplit } from './models';
import {
  estimateTax,
  incomeTax,
  necDueDate,
  scheduleC,
  taxParams as taxParamsFor,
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
});
