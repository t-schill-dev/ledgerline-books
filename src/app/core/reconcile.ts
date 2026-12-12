import { money } from './format';
import { Account, Reconciliation, Transaction } from './models';

/** Reconciliation math, in whole cents so nothing drifts. The database repeats the same check. */

export function toCents(n: number): number {
  return Math.round(n * 100 + (n < 0 ? -1e-9 : 1e-9));
}

/** Reads a typed balance such as "1,234.50", "$12" or "-85.10" as cents; null if it is not an amount. */
export function parseBalance(text: string): number | null {
  const s = text
    .trim()
    .replace(/^(-?)\$/, '$1')
    .replace(/,/g, '');
  if (!/^-?(\d+\.?\d{0,2}|\.\d{1,2})$/.test(s)) return null;
  const neg = s.startsWith('-');
  const [whole, frac = ''] = s.replace('-', '').split('.');
  const c = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0') || '0');
  return neg ? -c : c;
}

export const isReconciled = (t: Pick<Transaction, 'status'>): boolean => t.status === 'reconciled';

/** Transactions that can still be ticked: on this account, not deleted, not reconciled, on or before the statement date. */
export function openTransactions(
  ledger: Transaction[],
  accountId: string,
  statementDate: string,
): Transaction[] {
  return ledger
    .filter(
      (t) =>
        t.account_id === accountId &&
        !t.deleted_at &&
        !isReconciled(t) &&
        (!statementDate || t.txn_date <= statementDate),
    )
    .sort((a, b) => a.txn_date.localeCompare(b.txn_date));
}

export interface ReconcileSummary {
  /** Opening balance plus everything reconciled before plus the ticked transactions. */
  clearedCents: number;
  /** Statement ending balance minus clearedCents. Zero means it matches. */
  differenceCents: number;
}

export function summarize(
  account: Pick<Account, 'opening_balance'>,
  ledger: Transaction[],
  ticked: ReadonlySet<string>,
  endingCents: number,
): ReconcileSummary {
  let cleared = toCents(account.opening_balance);
  for (const t of ledger)
    if (!t.deleted_at && (isReconciled(t) || ticked.has(t.id))) cleared += toCents(t.amount);
  return { clearedCents: cleared, differenceCents: endingCents - cleared };
}

/** Why this cannot be marked reconciled yet, in plain words, or null when it can. */
export function reconcileProblem(opts: {
  statementDate: string;
  endingCents: number | null;
  differenceCents: number;
  lastStatementDate: string | null;
  today: string;
}): string | null {
  if (!opts.statementDate) return 'Enter the statement end date';
  if (opts.statementDate > opts.today) return 'The statement date can’t be in the future';
  if (opts.lastStatementDate && opts.statementDate <= opts.lastStatementDate)
    return `This account is already reconciled through ${opts.lastStatementDate}`;
  if (opts.endingCents === null) return 'Enter the ending balance from your statement';
  if (opts.differenceCents !== 0)
    return `The difference is ${money(opts.differenceCents / 100)}. It needs to be $0.00`;
  return null;
}

/** The newest reconciliation that has not been undone for an account. */
export function latestReconciliation(
  list: Reconciliation[],
  accountId: string,
): Reconciliation | null {
  return (
    list
      .filter((r) => r.account_id === accountId && !r.undone_at)
      .sort(
        (a, b) =>
          b.statement_date.localeCompare(a.statement_date) ||
          b.created_at.localeCompare(a.created_at),
      )[0] ?? null
  );
}
