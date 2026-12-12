import { LocalBackend } from './local-backend';

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  clear() {
    this.m.clear();
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

describe('LocalBackend', () => {
  let db: LocalBackend;
  beforeEach(() => (db = new LocalBackend(new MemoryStorage())));

  it('includes the recommended categories', async () => {
    const cats = await db.select('categories');
    expect(cats.filter((c) => c.is_default).length).toBe(41);
    expect(cats.filter((c) => !c.is_default).length).toBe(30);
    expect(cats.find((c) => c.code === 'meals')?.deductible_pct).toBe(50);
  });

  it('inserts with defaults, filters, updates and removes', async () => {
    const [b] = await db.insert('businesses', [{ owner_id: 'u1', legal_name: 'TRTS LLC' }]);
    expect(b.id).toBeTruthy();
    expect(b.accounting_method).toBe('cash');
    const [a] = await db.insert('accounts', [
      { business_id: b.id, name: 'Checking', type: 'checking' },
    ]);
    expect(a.source).toBe('upload');
    expect(await db.select('accounts', { business_id: 'other' })).toEqual([]);
    const u = await db.update('accounts', a.id, { name: 'Business Checking' });
    expect(u.name).toBe('Business Checking');
    await db.remove('accounts', { id: a.id });
    expect(await db.select('accounts')).toEqual([]);
  });

  it('rejects duplicate external ids on the same account', async () => {
    const row = {
      business_id: 'b',
      account_id: 'a',
      txn_date: '2026-01-01',
      amount: -5,
      external_id: 'x1',
    };
    await db.insert('transactions', [row]);
    await expect(db.insert('transactions', [row])).rejects.toThrow(/Duplicate/);
  });
  describe('splits', () => {
    it('saves lines that add up, marks the transaction and removes them again', async () => {
      const [b] = await db.insert('businesses', [{ owner_id: 'u1', legal_name: 'TRTS LLC' }]);
      const [t] = await db.insert('transactions', [
        { business_id: b.id, account_id: 'a', txn_date: '2026-06-10', amount: -100.1 },
      ]);
      const line = (amount: number) => ({
        category_id: 'c',
        amount,
        business_use_pct: 100,
        memo: null,
      });
      await expect(db.setSplits(t.id, [line(-60.05), line(-40.04)])).rejects.toThrow(/add up/);
      await expect(db.setSplits(t.id, [line(-100.1)])).rejects.toThrow(/at least two/);
      expect(await db.select('transaction_splits')).toEqual([]);
      await db.setSplits(t.id, [line(-60.05), line(-40.05)]);
      const [saved] = await db.select('transactions');
      expect(saved.is_split).toBe(true);
      expect(saved.review_status).toBe('reviewed');
      expect(await db.select('transaction_splits', { transaction_id: t.id })).toHaveLength(2);
      await db.setSplits(t.id, [line(-50.05), line(-30), line(-20.05)]);
      expect(await db.select('transaction_splits')).toHaveLength(3);
      await db.setSplits(t.id, []);
      expect((await db.select('transactions'))[0].is_split).toBe(false);
      expect(await db.select('transaction_splits')).toEqual([]);
    });
  });
});
