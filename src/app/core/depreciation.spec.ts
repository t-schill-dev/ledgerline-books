import systemCategories from '../data/categories.generated.json';
import { depreciableBasis, depreciationForYear, depreciationSchedule } from './depreciation';
import { Category, FixedAsset, Transaction } from './models';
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

// The owner's tracker: a MacBook bought 11/06/2024 for $1,726.92, worth $999 on 07/01/2026.
const macbook = {
  id: 'a1',
  name: 'MacBook Pro',
  date_acquired: '2024-11-06',
  cost: 1726.92,
  placed_in_service: '2026-07-01',
  fmv_at_service: 999,
  business_use_pct: 100,
  method: 'macrs5',
} as FixedAsset;

describe('depreciation', () => {
  it('uses the lower of cost and value on the day it went into business use', () => {
    expect(depreciableBasis(macbook)).toBe(999);
    expect(depreciableBasis({ ...macbook, fmv_at_service: 5000 })).toBe(1726.92);
    expect(depreciableBasis({ ...macbook, fmv_at_service: null })).toBe(1726.92);
    expect(depreciableBasis({ ...macbook, business_use_pct: 50 })).toBe(499.5);
  });

  it('matches the tracker: 5-year half-year schedule', () => {
    const s = depreciationSchedule(macbook);
    expect(s.map((r) => r.year)).toEqual([2026, 2027, 2028, 2029, 2030, 2031]);
    expect(s.map((r) => r.amount)).toEqual([199.8, 319.68, 191.81, 115.08, 115.08, 57.55]);
    // The last year takes the rounding, so the six years add up to the basis exactly
    // (the owner's tracker ends 1 cent short, at 998.99).
    expect(s.reduce((t, r) => t + r.amount, 0)).toBeCloseTo(999, 2);
  });

  it('section 179 takes all of it in the first year', () => {
    const s = depreciationSchedule({ ...macbook, method: 'section179' });
    expect(s).toEqual([{ year: 2026, amount: 999 }]);
  });

  it('works out a year with earlier years and what is left', () => {
    const y = depreciationForYear([macbook], 2027);
    expect(y.total).toBe(319.68);
    expect(y.rows[0].before).toBe(199.8);
    expect(y.rows[0].remaining).toBeCloseTo(999 - 199.8 - 319.68, 2);
    expect(depreciationForYear([macbook], 2025).rows).toEqual([]);
    expect(depreciationForYear([macbook], 2032).rows).toEqual([]);
  });

  it('takes only the months passed for a year-to-date figure', () => {
    const y = depreciationForYear([macbook], 2026, '2026-09-30');
    expect(y.total).toBe(199.8);
    expect(y.throughTotal).toBeCloseTo(199.8 * 0.75, 2);
    expect(depreciationForYear([macbook], 2026).throughTotal).toBe(199.8);
  });
});

describe('depreciation in totals and Schedule C', () => {
  const ledger = [
    txn('2026-02-01', 20000, 'service_revenue'),
    txn('2026-03-01', -3000, 'small_tools', { fixed_asset_id: 'a1' }),
    txn('2026-03-02', -100, 'supplies'),
  ];

  it('does not deduct a purchase linked to an asset as an expense', () => {
    const t = yearTotals(ledger, categories, 2026);
    expect(t.deductible).toBe(100);
  });

  it('adds depreciation to deductions, profit and line 13', () => {
    const t = yearTotals(ledger, categories, 2026, undefined, [], 0, 600);
    expect(t.depreciation).toBe(600);
    expect(t.deductible).toBe(700);
    expect(t.profit).toBe(20000 - 700);
    const s = scheduleC(ledger, categories, 2026, [], 0, 600);
    expect(s.lines.find((l) => l.line === '13')?.amount).toBe(600);
    // Line 13 is part of total expenses (line 28).
    expect(s.totalExpenses).toBe(700);
    expect(s.netProfit).toBe(20000 - 700);
  });
});
