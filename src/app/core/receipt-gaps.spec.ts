import systemCategories from '../data/categories.generated.json';
import { candidatesForFile, filesWithoutTransaction, transactionGaps } from './receipt-gaps';
import { Category, FileRecord, Transaction, TransactionFile } from './models';

const categories = systemCategories as unknown as Category[];
const cat = (code: string) => categories.find((c) => c.code === code)!;
let n = 0;
const txn = (date: string, amount: number, code: string, extra: Partial<Transaction> = {}) =>
  ({
    id: `t${++n}`,
    txn_date: date,
    amount,
    category_id: cat(code).id,
    review_status: 'reviewed',
    payee_name: 'X',
    ...extra,
  }) as unknown as Transaction;
const link = (transaction_id: string, file_id: string): TransactionFile => ({
  transaction_id,
  file_id,
  match_method: 'manual',
});
const file = (id: string, kind: FileRecord['kind'], extra: Partial<FileRecord> = {}) =>
  ({ id, kind, amount: null, doc_date: null, ...extra }) as unknown as FileRecord;

describe('receipt gaps', () => {
  const income = categories.find((c) => c.kind === 'income' && c.code !== 'interest_income')!
    .code as string;
  it('finds expenses without a receipt and deposits without an invoice', () => {
    const a = txn('2026-03-01', -45, 'small_tools');
    const b = txn('2026-03-02', -60, 'small_tools');
    const c = txn('2026-03-03', 900, income);
    const r = transactionGaps([a, b, c], categories, [link(a.id, 'f1')], 2026);
    expect(r.receipts.map((t) => t.id)).toEqual([b.id]);
    expect(r.invoices.map((t) => t.id)).toEqual([c.id]);
  });

  it('applies the minimum, the year and the review status', () => {
    const small = txn('2026-03-01', -10, 'small_tools');
    const old = txn('2025-03-01', -80, 'small_tools');
    const unreviewed = txn('2026-03-01', -80, 'small_tools', { review_status: 'needs_review' });
    const excluded = txn('2026-03-01', -80, 'small_tools', { excluded_at: '2026-03-02' });
    const r = transactionGaps([small, old, unreviewed, excluded], categories, [], 2026, 25);
    expect(r.receipts).toEqual([]);
  });

  it('lists loose receipts and invoices, not statements', () => {
    const files = [
      file('a', 'receipt'),
      file('b', 'invoice'),
      file('c', 'statement'),
      file('d', 'receipt'),
    ];
    const loose = filesWithoutTransaction(files, [link('t', 'd')]);
    expect(loose.map((f) => f.id)).toEqual(['a', 'b']);
  });

  it('suggests the closest unmatched transaction first, in the right direction', () => {
    const near = txn('2026-03-10', -45.2, 'small_tools');
    const far = txn('2026-06-10', -45.2, 'small_tools');
    const wrongAmount = txn('2026-03-10', -99, 'small_tools');
    const deposit = txn('2026-03-10', 45.2, income);
    const got = candidatesForFile(
      file('f', 'receipt', { amount: 45.2, doc_date: '2026-03-11' }),
      [far, wrongAmount, deposit, near],
      [],
    );
    expect(got[0].id).toBe(near.id);
    expect(got.map((t) => t.id)).not.toContain(deposit.id);
  });
});
