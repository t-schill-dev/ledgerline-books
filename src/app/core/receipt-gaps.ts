import { Category, FileRecord, Transaction, TransactionFile } from './models';

export interface GapResult {
  /** Expenses in the year that have no receipt attached. */
  receipts: Transaction[];
  /** Money-in (invoice payments) in the year that have no invoice attached. */
  invoices: Transaction[];
}

/** True for a transaction that counts on Schedule C and can be matched with a document. */
function open(t: Transaction): boolean {
  return t.review_status === 'reviewed' && !t.deleted_at && !t.excluded_at;
}

/**
 * Reviewed transactions in `year` with nothing attached. Expenses need a receipt (at or above
 * `minAmount`), deposits in income categories need an invoice. Transfers, owner draws and tax
 * payments are left out because they are not income or expenses.
 */
export function transactionGaps(
  ledger: readonly Transaction[],
  categories: readonly Category[],
  links: readonly TransactionFile[],
  year: number,
  minAmount = 0,
): GapResult {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const linked = new Set(links.map((l) => l.transaction_id));
  const out: GapResult = { receipts: [], invoices: [] };
  for (const t of ledger) {
    if (!open(t) || !t.txn_date.startsWith(String(year)) || linked.has(t.id)) continue;
    const c = byId.get(t.category_id ?? '');
    if (!c) continue;
    if (t.amount < 0 && (c.kind === 'expense' || c.kind === 'cogs')) {
      if (-t.amount >= minAmount) out.receipts.push(t);
    } else if (t.amount > 0 && c.kind === 'income' && c.code !== 'interest_income') {
      out.invoices.push(t);
    }
  }
  const byDate = (a: Transaction, b: Transaction) => b.txn_date.localeCompare(a.txn_date);
  out.receipts.sort(byDate);
  out.invoices.sort(byDate);
  return out;
}

/** Receipts and invoices that are filed but not attached to any transaction. */
export function filesWithoutTransaction(
  files: readonly FileRecord[],
  links: readonly TransactionFile[],
): FileRecord[] {
  const linked = new Set(links.map((l) => l.file_id));
  return files.filter((f) => (f.kind === 'receipt' || f.kind === 'invoice') && !linked.has(f.id));
}

/**
 * Transactions a loose file could belong to: no document yet, same direction, ranked by how
 * close the amount and date are. Only used to suggest; the owner picks.
 */
export function candidatesForFile(
  file: Pick<FileRecord, 'kind' | 'amount' | 'doc_date'>,
  ledger: readonly Transaction[],
  links: readonly TransactionFile[],
  limit = 5,
): Transaction[] {
  const linked = new Set(links.map((l) => l.transaction_id));
  const wantsIncome = file.kind === 'invoice';
  const day = file.doc_date ? Date.parse(file.doc_date) : null;
  const score = (t: Transaction) => {
    const amountGap =
      file.amount == null ? 0 : Math.abs(Math.abs(t.amount) - Math.abs(file.amount));
    const dayGap = day == null ? 0 : Math.abs(Date.parse(t.txn_date) - day) / 864e5;
    return amountGap * 1000 + dayGap;
  };
  return ledger
    .filter((t) => open(t) && !linked.has(t.id) && (wantsIncome ? t.amount > 0 : t.amount < 0))
    .sort((a, b) => score(a) - score(b))
    .slice(0, limit);
}
