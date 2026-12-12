import { Account, Reconciliation, Transaction } from './models';
import {
  latestReconciliation,
  openTransactions,
  parseBalance,
  reconcileProblem,
  summarize,
} from './reconcile';
import { toCents } from './splits';

const acct = { opening_balance: 1000 } as Account;
const t = (id: string, date: string, amount: number, extra: Partial<Transaction> = {}) =>
  ({
    id,
    account_id: 'a',
    txn_date: date,
    amount,
    status: 'posted',
    deleted_at: null,
    ...extra,
  }) as Transaction;

describe('reconcile math', () => {
  it('works in whole cents', () => {
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(-1149.9)).toBe(-114990);
    expect(parseBalance('1,149.90')).toBe(114990);
    expect(parseBalance('-250')).toBe(-25000);
    expect(parseBalance('$-5.5')).toBe(-550);
    expect(parseBalance('.5')).toBe(50);
    expect(parseBalance('12.345')).toBeNull();
    expect(parseBalance('')).toBeNull();
    expect(parseBalance('abc')).toBeNull();
  });

  it('lists transactions that are still open up to the statement date', () => {
    const ledger = [
      t('1', '2026-08-02', -100.1),
      t('2', '2026-08-15', 250, { status: 'reconciled' }),
      t('3', '2026-09-03', -20),
      t('4', '2026-08-04', -1, { deleted_at: 'x' }),
      t('5', '2026-08-04', -1, { account_id: 'other' }),
    ];
    expect(openTransactions(ledger, 'a', '2026-08-31').map((x) => x.id)).toEqual(['1']);
    expect(openTransactions(ledger, 'a', '2026-09-30').map((x) => x.id)).toEqual(['1', '3']);
  });

  it('adds opening balance, earlier reconciled and ticked transactions', () => {
    const ledger = [
      t('1', '2026-08-02', -100.1),
      t('2', '2026-08-15', 250.0),
      t('3', '2026-07-01', 0.3, { status: 'reconciled' }),
      t('4', '2026-07-02', 0.1, { status: 'reconciled' }),
    ];
    // 1000 + 0.30 + 0.10 + ticked(-100.10 + 250.00) = 1150.30
    const s = summarize(acct, ledger, new Set(['1', '2']), 115030);
    expect(s.clearedCents).toBe(115030);
    expect(s.differenceCents).toBe(0);
    const off = summarize(acct, ledger, new Set(['1']), 115030);
    expect(off.differenceCents).toBe(115030 - (100000 + 40 - 10010));
    // a one cent gap is not zero
    expect(summarize(acct, ledger, new Set(['1', '2']), 115031).differenceCents).toBe(1);
  });

  it('only allows marking reconciled at a zero difference', () => {
    const base = {
      statementDate: '2026-08-31',
      endingCents: 100,
      differenceCents: 0,
      lastStatementDate: null,
      today: '2026-12-12',
    };
    expect(reconcileProblem(base)).toBeNull();
    expect(reconcileProblem({ ...base, differenceCents: 1 })).toMatch(/difference is \$0\.01/);
    expect(reconcileProblem({ ...base, differenceCents: -4005 })).toMatch(/−\$40\.05/);
    expect(reconcileProblem({ ...base, endingCents: null })).toMatch(/ending balance/);
    expect(reconcileProblem({ ...base, statementDate: '' })).toMatch(/end date/);
    expect(reconcileProblem({ ...base, statementDate: '2027-01-31' })).toMatch(/future/);
    expect(reconcileProblem({ ...base, lastStatementDate: '2026-08-31' })).toMatch(
      /already reconciled/,
    );
  });

  it('finds the latest reconciliation that is not undone', () => {
    const r = (id: string, d: string, undone: string | null = null) =>
      ({
        id,
        account_id: 'a',
        statement_date: d,
        created_at: d,
        undone_at: undone,
      }) as Reconciliation;
    const list = [r('1', '2026-07-31'), r('2', '2026-08-31'), r('3', '2026-09-30', 'x')];
    expect(latestReconciliation(list, 'a')?.id).toBe('2');
    expect(latestReconciliation(list, 'b')).toBeNull();
  });
});
