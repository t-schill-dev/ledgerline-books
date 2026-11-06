import systemCategories from '../data/categories.generated.json';
import {
  allFolders,
  categoryForFolder,
  fileNameFor,
  matchTransaction,
  NEEDS_FOLDER,
  readFromName,
  retainUntil,
  slug,
} from './filing';
import { Category, Transaction } from './models';

const categories = systemCategories as unknown as Category[];
const cat = (code: string) => categories.find((c) => c.code === code)!;

const txn = (t: Partial<Transaction>): Transaction =>
  ({
    id: 't',
    account_id: 'a',
    amount: -10,
    txn_date: '2026-10-20',
    payee_name: null,
    description_raw: null,
    category_id: null,
    suggested_category_id: null,
    review_status: 'reviewed',
    ...t,
  }) as Transaction;

const ledger = [
  txn({ id: 'meal', amount: -64.18, txn_date: '2026-10-22', payee_name: 'Harbor Grill' }),
  txn({
    id: 'inv',
    amount: 3850,
    txn_date: '2026-10-21',
    payee_name: 'Brightway Logistics',
    category_id: cat('revenue').id,
  }),
  txn({
    id: 'past',
    amount: -20,
    txn_date: '2026-09-02',
    payee_name: 'Staples',
    description_raw: 'STAPLES 001190',
    category_id: cat('supplies').id,
  }),
];
const ctx = { categories, rules: [], ledger };

describe('filing', () => {
  it('builds date_vendor_amount names', () => {
    expect(slug('Olive & Vine Bistro')).toBe('Olive-and-Vine-Bistro');
    expect(
      fileNameFor(
        { date: '2026-10-20', vendor: 'Harbor Grill', amount: -64.18, kind: 'receipt' },
        'jpg',
      ),
    ).toBe('2026-10-20_Harbor-Grill_64.18.jpg');
    expect(
      fileNameFor({ date: '2026-02-03', vendor: 'Coastal Video', amount: null, kind: 'w9' }, 'pdf'),
    ).toBe('2026-02-03_Coastal-Video_W-9.pdf');
  });

  it('lists category subfolders and maps them back', () => {
    const folders = allFolders(categories);
    expect(folders).toContain('Expenses/Business meals');
    expect(folders).toContain('Income/Sales and service revenue');
    expect(folders).toContain('Statements');
    expect(folders).toContain(NEEDS_FOLDER);
    expect(folders.some((f) => f.includes('Owner draw'))).toBe(false);
    expect(categoryForFolder('Expenses/Business meals', categories)).toBe(cat('meals').id);
    expect(categoryForFolder('Statements', categories)).toBeNull();
  });

  it('matches a transaction by amount within three days', () => {
    expect(matchTransaction(64.18, '2026-10-24', ledger)).toBe('meal');
    expect(matchTransaction(64.18, '2026-10-30', ledger)).toBeNull();
    expect(matchTransaction(null, '2026-10-22', ledger)).toBeNull();
  });

  it('files a receipt next to its matched transaction', () => {
    const g = readFromName({ name: '2026-10-22 Harbor Grill 64.18.jpg' }, ctx);
    expect(g.transactionId).toBe('meal');
    expect(g.amount).toBe(-64.18);
    // The matched transaction has no category yet, so the owner picks the folder.
    expect(g.folder).toBe(NEEDS_FOLDER);
    expect(g.sure).toBe(false);

    const inv = readFromName({ name: 'Invoice Brightway INV-2731 2026-10-21 3850.00.pdf' }, ctx);
    expect(inv.kind).toBe('invoice');
    expect(inv.amount).toBe(3850);
    expect(inv.folder).toBe('Income/Sales and service revenue');
  });

  it('recognizes tax forms and statements', () => {
    expect(readFromName({ name: 'W9 Coastal Video.pdf' }, ctx)).toMatchObject({
      kind: 'w9',
      folder: 'Tax documents',
      vendor: 'Coastal Video',
      amount: null,
    });
    expect(readFromName({ name: 'First Coast Bank statement 2026-10-28.pdf' }, ctx)).toMatchObject({
      kind: 'statement',
      folder: 'Statements',
      date: '2026-10-28',
    });
  });

  it('uses past matches for vendors without a transaction', () => {
    const g = readFromName({ name: 'staples receipt 2026-11-01 12.99.pdf' }, ctx);
    expect(g.folder).toBe('Expenses/Supplies');
    expect(g.amount).toBe(-12.99);
  });

  it('asks for a folder when nothing is known', () => {
    const g = readFromName({ name: 'photo (3).heic', lastModified: Date.parse('2026-10-23') }, ctx);
    expect(g.folder).toBe(NEEDS_FOLDER);
    expect(g.date).toBe('2026-10-23');
    expect(g.vendor).toBe('Unknown');
  });

  it('keeps files seven years', () => {
    expect(retainUntil('2026-10-22')).toBe('2033-10-22');
  });
});
