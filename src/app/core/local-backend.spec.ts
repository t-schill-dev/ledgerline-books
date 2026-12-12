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
  describe('reconciliation', () => {
    it('reconciles at a zero difference, protects cleared transactions and undoes the latest', async () => {
      const [b] = await db.insert('businesses', [{ owner_id: 'u1', legal_name: 'TRTS LLC' }]);
      const [a] = await db.insert('accounts', [
        { business_id: b.id, name: 'Checking', type: 'checking', opening_balance: 1000 },
      ]);
      const mk = (txn_date: string, amount: number) => ({
        business_id: b.id,
        account_id: a.id,
        txn_date,
        amount,
      });
      const [t1, t2, t3] = await db.insert('transactions', [
        mk('2026-08-02', -100.1),
        mk('2026-08-15', 250),
        mk('2026-09-03', -20),
      ]);
      await expect(
        db.reconcileAccount(a.id, '2026-08-31', 1149.91, [t1.id, t2.id]),
      ).rejects.toThrow(/difference/);
      await expect(
        db.reconcileAccount(a.id, '2026-08-31', 1129.9, [t1.id, t2.id, t3.id]),
      ).rejects.toThrow(/not available/);
      expect((await db.select('transactions')).every((t) => t.status === 'posted')).toBe(true);

      await db.reconcileAccount(a.id, '2026-08-31', 1149.9, [t1.id, t2.id]);
      const after = await db.select('transactions');
      expect(after.filter((t) => t.status === 'reconciled')).toHaveLength(2);
      expect((await db.select('accounts'))[0].last_reconciled_date).toBe('2026-08-31');
      await expect(db.update('transactions', t1.id, { amount: -1 })).rejects.toThrow(/reconciled/);
      await expect(db.update('transactions', t1.id, { deleted_at: 'now' })).rejects.toThrow(
        /reconciled/,
      );
      await expect(db.update('transactions', t1.id, { memo: 'ok' })).resolves.toBeTruthy();
      await expect(db.reconcileAccount(a.id, '2026-08-31', 1129.9, [t3.id])).rejects.toThrow(
        /already reconciled/,
      );

      await db.reconcileAccount(a.id, '2026-09-30', 1129.9, [t3.id]);
      const [first, second] = await db.select('reconciliations');
      await expect(db.undoReconciliation(first.id)).rejects.toThrow(/latest/);
      await db.undoReconciliation(second.id);
      expect((await db.select('transactions', { id: t3.id }))[0].status).toBe('posted');
      expect((await db.select('accounts'))[0].last_reconciled_date).toBe('2026-08-31');
      await db.undoReconciliation(first.id);
      expect((await db.select('accounts'))[0].last_reconciled_date).toBeNull();
      await expect(db.update('transactions', t1.id, { amount: -1 })).resolves.toBeTruthy();
    });
  });
});
