import { money } from './format';
import { Transaction, TransactionSplit } from './models';

/** One line of a split as the editor and the backends pass it around. Amounts are signed like the transaction. */
export interface SplitLine {
  category_id: string | null;
  amount: number;
  business_use_pct: number;
  memo: string | null;
}

/** Dollars to whole cents, without floating-point drift. */
export function toCents(n: number): number {
  return Math.round(n * 100 + (n < 0 ? -1e-9 : 1e-9));
}

/**
 * Reads what someone typed in an amount box ("12", "1,234.50", "$3.1") as whole cents.
 * Returns null for anything that is not a plain amount with at most two decimals.
 */
export function parseCents(text: string): number | null {
  const s = text.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d*\.?\d{0,2}$/.test(s) || s === '' || s === '.') return null;
  const [whole, frac = ''] = s.split('.');
  return Number(whole || '0') * 100 + Number(frac.padEnd(2, '0') || '0');
}

/** Cents left to assign: the transaction minus the lines. Zero means the split is balanced. */
export function leftToAssign(parentAmount: number, lines: Pick<SplitLine, 'amount'>[]): number {
  return toCents(parentAmount) - lines.reduce((s, l) => s + toCents(l.amount), 0);
}

/** Why these lines cannot be saved as a split, in plain words, or null when they can. */
export function splitProblem(parentAmount: number, lines: SplitLine[]): string | null {
  if (lines.length < 2) return 'A split needs at least two lines';
  const sign = Math.sign(parentAmount);
  for (const l of lines) {
    if (!l.category_id) return 'Choose a category for every line';
    if (toCents(l.amount) === 0 || Math.sign(l.amount) !== sign)
      return 'Every line needs an amount above zero';
    if (!(l.business_use_pct >= 0 && l.business_use_pct <= 100))
      return 'Business use must be between 0 and 100';
  }
  const left = leftToAssign(parentAmount, lines);
  if (left !== 0) {
    const total = lines.reduce((s, l) => s + toCents(l.amount), 0) / 100;
    return `The lines add up to ${money(Math.abs(total))}, but the transaction is ${money(Math.abs(parentAmount))}`;
  }
  return null;
}

/** One amount that counts toward the books: a whole transaction, or one line of a split. */
export interface Posting {
  txn: Transaction;
  category_id: string | null;
  amount: number;
  business_use_pct: number;
  memo: string | null;
}

/**
 * The amounts the reports add up. A split transaction counts as its lines, with each
 * line's own category and business use; any other transaction counts as itself.
 * A transaction marked as split with no lines on file counts whole, so no money drops out.
 */
export function postings(ledger: Transaction[], splits: readonly TransactionSplit[]): Posting[] {
  const byTxn = new Map<string, TransactionSplit[]>();
  for (const s of splits) {
    const list = byTxn.get(s.transaction_id) ?? [];
    list.push(s);
    byTxn.set(s.transaction_id, list);
  }
  return ledger.flatMap((txn): Posting[] => {
    const lines = txn.is_split ? byTxn.get(txn.id) : undefined;
    if (!lines?.length)
      return [
        {
          txn,
          category_id: txn.category_id,
          amount: txn.amount,
          business_use_pct: txn.business_use_pct,
          memo: txn.memo,
        },
      ];
    return lines.map((l) => ({
      txn,
      category_id: l.category_id,
      amount: l.amount,
      business_use_pct: l.business_use_pct,
      memo: l.memo ?? txn.memo,
    }));
  });
}
