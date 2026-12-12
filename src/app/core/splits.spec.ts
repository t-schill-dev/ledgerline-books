import { leftToAssign, parseCents, postings, SplitLine, splitProblem, toCents } from './splits';
import { Transaction, TransactionSplit } from './models';

const line = (category_id: string | null, amount: number, use = 100): SplitLine => ({
  category_id,
  amount,
  business_use_pct: use,
  memo: null,
});

describe('split math', () => {
  it('turns dollars into whole cents without drift', () => {
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(-100.1)).toBe(-10010);
    expect(toCents(1.005)).toBe(101);
    expect(toCents(-1.005)).toBe(-101);
    expect(toCents(19.99 * 3)).toBe(5997);
  });

  it('reads typed amounts', () => {
    expect(parseCents('12')).toBe(1200);
    expect(parseCents(' $1,234.5 ')).toBe(123450);
    expect(parseCents('.99')).toBe(99);
    expect(parseCents('0.07')).toBe(7);
    expect(parseCents('12.345')).toBeNull();
    expect(parseCents('')).toBeNull();
    expect(parseCents('abc')).toBeNull();
    expect(parseCents('-5')).toBeNull();
    expect(parseCents('.')).toBeNull();
  });

  it('shows what is left to assign in cents', () => {
    expect(leftToAssign(-100.1, [{ amount: -60.05 }])).toBe(-4005);
    expect(leftToAssign(-100.1, [{ amount: -60.05 }, { amount: -40.05 }])).toBe(0);
    expect(leftToAssign(100, [{ amount: 33.33 }, { amount: 33.33 }, { amount: 33.33 }])).toBe(1);
    expect(leftToAssign(-0.3, [{ amount: -0.1 }, { amount: -0.2 }])).toBe(0);
  });

  it('accepts lines that add up and explains the ones that do not', () => {
    const ok = [line('a', -60.05), line('b', -40.05, 50)];
    expect(splitProblem(-100.1, ok)).toBeNull();
    expect(splitProblem(-100.1, [line('a', -100.1)])).toMatch(/at least two/);
    expect(splitProblem(-100.1, [line('a', -60.05), line('b', -40.04)])).toMatch(
      /add up to \$100\.09, but the transaction is \$100\.10/,
    );
    expect(splitProblem(-100.1, [line('a', -60.05), line(null, -40.05)])).toMatch(/category/);
    expect(splitProblem(-100.1, [line('a', -100.1), line('b', 0)])).toMatch(/above zero/);
    expect(splitProblem(-100.1, [line('a', -200.1), line('b', 100)])).toMatch(/above zero/);
    expect(splitProblem(-100.1, [line('a', -60.05), line('b', -40.05, 120)])).toMatch(/0 and 100/);
    expect(splitProblem(100, [line('a', 50), line('b', 50)])).toBeNull();
  });
});

describe('postings', () => {
  const txn = (id: string, extra: Partial<Transaction> = {}) =>
    ({
      id,
      txn_date: '2026-05-01',
      amount: -100,
      category_id: 'parent',
      business_use_pct: 100,
      memo: 'parent memo',
      is_split: false,
      ...extra,
    }) as Transaction;
  const sp = (
    transaction_id: string,
    category_id: string,
    amount: number,
    memo: string | null = null,
  ) =>
    ({
      id: category_id + transaction_id,
      transaction_id,
      category_id,
      amount,
      business_use_pct: 80,
      memo,
    }) as TransactionSplit;

  it('counts a plain transaction as itself', () => {
    const p = postings([txn('t1')], []);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ category_id: 'parent', amount: -100, business_use_pct: 100 });
  });

  it('counts a split transaction as its lines and ignores the parent category', () => {
    const p = postings(
      [txn('t1', { is_split: true }), txn('t2')],
      [sp('t1', 'a', -70, 'tools'), sp('t1', 'b', -30)],
    );
    expect(p.map((x) => [x.category_id, x.amount, x.business_use_pct, x.memo])).toEqual([
      ['a', -70, 80, 'tools'],
      ['b', -30, 80, 'parent memo'],
      ['parent', -100, 100, 'parent memo'],
    ]);
  });

  it('keeps a split transaction whole when its lines are missing', () => {
    expect(postings([txn('t1', { is_split: true })], [])).toHaveLength(1);
  });
});
