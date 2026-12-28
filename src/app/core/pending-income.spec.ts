import taxRows from '../data/tax-parameters.generated.json';
import { TaxParameter } from './models';
import { estimateTax, taxParams, withPendingIncome, yearFraction, yearTotals } from './tax';

const params = taxParams(taxRows as TaxParameter[], 2026, 'single');
const base = () => yearTotals([], [], 2026);

describe('pending income', () => {
  it('works out the share of the year that has passed', () => {
    expect(yearFraction(2026, '2026-12-31')).toBe(1);
    expect(yearFraction(2026, '2026-01-01')).toBeCloseTo(1 / 365, 5);
    expect(yearFraction(2026, '2025-06-01')).toBeCloseTo(1 / 365, 5);
    expect(yearFraction(2026, '2027-06-01')).toBe(1);
  });

  it('leaves the totals alone when nothing is pending', () => {
    const t = { ...base(), profit: 1000 };
    expect(withPendingIncome(t, 0, 0.5)).toBe(t);
  });

  it('raises the projected profit by exactly the pending amount, whatever the date', () => {
    const t = { ...base(), income: 10000, incomeIn: 10000, profit: 10000 };
    for (const asOf of ['2026-03-31', '2026-07-01', '2026-12-31']) {
      const frac = yearFraction(2026, asOf);
      const opts = { params, asOf, otherIncome: 0, stateRate: 0 };
      const now = estimateTax(t, opts);
      const after = estimateTax(withPendingIncome(t, 8000, frac), opts);
      expect(after.projectedProfit - now.projectedProfit).toBeCloseTo(8000, 2);
      expect(after.federalTotal).toBeGreaterThan(now.federalTotal);
    }
  });

  it('does not change the original totals', () => {
    const t = { ...base(), income: 5, incomeIn: 5, profit: 5 };
    const after = withPendingIncome(t, 100, 0.5);
    expect(t.profit).toBe(5);
    expect(after.income).toBe(105);
    expect(after.profit).toBe(55);
  });
});
