import { TestBed } from '@angular/core/testing';
import { BACKEND } from './backend';
import { BooksStore } from './books.store';
import { LocalBackend } from './local-backend';
import { Transaction } from './models';

function mem(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

const txn = (id: string, extra: Partial<Transaction>): Transaction =>
  ({
    id,
    business_id: 'b',
    account_id: 'a',
    txn_date: '2026-12-01',
    amount: -10,
    status: 'posted',
    review_status: 'needs_review',
    source: 'manual',
    deleted_at: null,
    created_at: '2026-12-01T00:00:00Z',
    ...extra,
  }) as Transaction;

describe('transactions added through the connector', () => {
  let store: BooksStore;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [{ provide: BACKEND, useValue: new LocalBackend(mem()) }],
    });
    store = TestBed.inject(BooksStore);
    store.transactions.set([
      txn('posted', { review_status: 'reviewed' }),
      txn('waiting', {}),
      txn('proposed', { status: 'pending', source: 'mcp' }),
      txn('gone', { deleted_at: '2026-12-02T00:00:00Z' }),
    ]);
  });

  it('do not count in the books until approved', () => {
    expect(store.ledger().map((t) => t.id)).toEqual(['posted', 'waiting']);
  });

  it('still appear in the review queue', () => {
    expect(
      store
        .reviewQueue()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['proposed', 'waiting']);
  });

  it('become posted when the owner accepts them', async () => {
    const proposed = store.transactions().find((t) => t.id === 'proposed')!;
    const seen: Partial<Transaction>[] = [];
    store.updateTransaction = async (_id, patch) => {
      seen.push(patch);
      return { ...proposed, ...patch };
    };
    await store.accept(proposed, 'cat-1');
    expect(seen[0]).toMatchObject({
      category_id: 'cat-1',
      review_status: 'reviewed',
      status: 'posted',
    });
  });
});
