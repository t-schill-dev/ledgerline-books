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
  describe('closing the books', () => {
    const txn = (
      business_id: string,
      account_id: string,
      txn_date: string,
      review = 'reviewed',
    ) => ({
      business_id,
      account_id,
      txn_date,
      amount: -10,
      review_status: review as 'reviewed' | 'needs_review',
    });
    let bid: string;
    let aid: string;
    beforeEach(async () => {
      [{ id: bid }] = await db.insert('businesses', [{ owner_id: 'u1', legal_name: 'TRTS LLC' }]);
      [{ id: aid }] = await db.insert('accounts', [
        { business_id: bid, name: 'Checking', type: 'checking' },
      ]);
    });
    const closedThrough = async () => (await db.select('businesses'))[0].books_closed_through;

    it('closes a month, locks its transactions and reopens with a reason', async () => {
      const [mar] = await db.insert('transactions', [txn(bid, aid, '2026-03-10')]);
      const [apr] = await db.insert('transactions', [txn(bid, aid, '2026-04-10')]);
      await db.closePeriod(bid, '2026-03-31');
      expect(await closedThrough()).toBe('2026-03-31');
      await expect(db.update('transactions', mar.id, { memo: 'x' })).rejects.toThrow(
        /Books are closed/,
      );
      await expect(db.insert('transactions', [txn(bid, aid, '2026-03-20')])).rejects.toThrow(
        /closed/,
      );
      await expect(db.update('transactions', apr.id, { txn_date: '2026-03-02' })).rejects.toThrow(
        /closed/,
      );
      await expect(db.update('transactions', apr.id, { memo: 'ok' })).resolves.toBeTruthy();
      await expect(db.reopenPeriod(bid, ' ')).rejects.toThrow(/why/);
      await db.reopenPeriod(bid, 'Missed a receipt');
      expect(await closedThrough()).toBeNull();
      const [row] = await db.select('period_closes');
      expect(row.reopen_reason).toBe('Missed a receipt');
      expect(row.reopened_at).toBeTruthy();
      await expect(db.update('transactions', mar.id, { memo: 'x' })).resolves.toBeTruthy();
      await expect(db.reopenPeriod(bid, 'again')).rejects.toThrow(/no closed month/);
    });

    it('closes one month at a time and not while transactions wait for review', async () => {
      await db.insert('transactions', [txn(bid, aid, '2026-03-10', 'needs_review')]);
      await expect(db.closePeriod(bid, '2026-03-31')).rejects.toThrow(/still need review/);
      await expect(db.closePeriod(bid, '2026-03-15')).rejects.toThrow(/last day/);
      await db.update('transactions', (await db.select('transactions'))[0].id, {
        review_status: 'reviewed',
      });
      await db.closePeriod(bid, '2026-03-31');
      await expect(db.closePeriod(bid, '2026-05-31')).rejects.toThrow(/in order/);
      await db.closePeriod(bid, '2026-04-30');
      await db.reopenPeriod(bid, 'Fixing April');
      expect(await closedThrough()).toBe('2026-03-31');
    });

    it('does not let the closed date be edited directly', async () => {
      await expect(
        db.update('businesses', bid, { books_closed_through: '2026-01-31' }),
      ).rejects.toThrow(/close_period/);
    });
  });

  describe('deleteAccount', () => {
    async function setup() {
      const [b] = await db.insert('businesses', [{ owner_id: 'u1', legal_name: 'TRTS LLC' }]);
      const [a] = await db.insert('accounts', [{ business_id: b.id, name: 'Old card', type: 'credit_card' }]);
      await db.insert('transactions', [
        { business_id: b.id, account_id: a.id, txn_date: '2026-03-10', amount: -5 },
        { business_id: b.id, account_id: a.id, txn_date: '2026-03-11', amount: -6 },
      ]);
      return { b, a };
    }

    it('keep moves the transactions to the catch-all account', async () => {
      const { a } = await setup();
      expect((await db.deleteAccount(a.id, 'keep')).transactions).toBe(2);
      const accts = await db.select('accounts');
      expect(accts.find((x) => x.id === a.id)).toBeUndefined();
      const bucket = accts.find((x) => x.name === 'No account (to sort)')!;
      expect((await db.select('transactions')).every((t) => t.account_id === bucket.id)).toBe(true);
    });

    it('delete erases the transactions with the account', async () => {
      const { a } = await setup();
      await db.deleteAccount(a.id, 'delete');
      expect(await db.select('transactions')).toHaveLength(0);
      expect((await db.select('accounts')).find((x) => x.id === a.id)).toBeUndefined();
    });

    it('is refused when a transaction is reconciled', async () => {
      const { a } = await setup();
      const [t] = await db.select('transactions');
      await db.update('transactions', t.id, { status: 'reconciled' });
      await expect(db.deleteAccount(a.id, 'delete')).rejects.toThrow(/reconciled/);
    });
  });
});
