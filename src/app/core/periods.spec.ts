import {
  closeProblem,
  isLocked,
  monthEnd,
  nextMonthEnd,
  nextToClose,
  reopenTarget,
} from './periods';
import { PeriodClose } from './models';

const close = (period_end: string, closed_at: string, reopened_at: string | null = null) =>
  ({
    id: period_end + closed_at,
    business_id: 'b',
    period_end,
    closed_by: null,
    closed_at,
    reopened_at,
    reopen_reason: reopened_at ? 'why' : null,
  }) as PeriodClose;

describe('periods', () => {
  it('finds month ends, including leap years and year ends', () => {
    expect(monthEnd('2026-02-10')).toBe('2026-02-28');
    expect(monthEnd('2028-02-10')).toBe('2028-02-29');
    expect(nextMonthEnd('2026-12-31')).toBe('2027-01-31');
    expect(nextMonthEnd('2026-01-31')).toBe('2026-02-28');
  });

  it('locks transactions on or before the closed date', () => {
    expect(isLocked('2026-03-31', '2026-03-31')).toBe(true);
    expect(isLocked('2026-04-01', '2026-03-31')).toBe(false);
    expect(isLocked('2020-01-01', null)).toBe(false);
  });

  it('says which month is next to close', () => {
    expect(nextToClose('2026-03-31', null, '2026-12-12')).toBe('2026-04-30');
    expect(nextToClose(null, '2026-02-14', '2026-12-12')).toBe('2026-02-28');
    expect(nextToClose('2026-11-30', null, '2026-12-12')).toBeNull();
    expect(nextToClose(null, null, '2026-12-12')).toBeNull();
  });

  it('explains why a month cannot be closed', () => {
    const base = { closedThrough: '2026-03-31', today: '2026-12-12', waiting: 0 };
    expect(closeProblem({ ...base, through: '2026-04-30' })).toBeNull();
    expect(closeProblem({ ...base, through: '2026-04-15' })).toMatch(/last day/);
    expect(closeProblem({ ...base, through: '2026-03-31' })).toMatch(/already closed/);
    expect(closeProblem({ ...base, through: '2026-06-30' })).toMatch(/in order/);
    expect(closeProblem({ ...base, through: '2027-01-31' })).toMatch(/not ended/);
    expect(closeProblem({ ...base, through: '2026-04-30', waiting: 3 })).toMatch(/3 transaction/);
    expect(closeProblem({ ...base, closedThrough: null, through: '2026-06-30' })).toBeNull();
  });

  it('reopens the latest month that is still closed', () => {
    const closes = [
      close('2026-01-31', '2026-02-02'),
      close('2026-02-28', '2026-03-02'),
      close('2026-03-31', '2026-04-02', '2026-04-05'),
    ];
    const t = reopenTarget(closes);
    expect(t.latest?.period_end).toBe('2026-02-28');
    expect(t.backTo).toBe('2026-01-31');
    expect(reopenTarget([])).toEqual({ latest: null, backTo: null });
  });
});
