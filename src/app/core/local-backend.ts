import { AuthUser, Backend, MfaEnrollment, MfaState } from './backend';
import { today } from './format';
import { PendingInvite, TableName, Tables } from './models';
import { reconcileProblem, summarize, latestReconciliation } from './reconcile';
import { splitProblem, SplitLine } from './splits';
import { closeProblem, isLocked, lockedMessage, reopenTarget } from './periods';
import taxParameters from '../data/tax-parameters.generated.json';
import systemCategories from '../data/categories.generated.json';

const PREFIX = 'll_';
const DEMO_USER: AuthUser = { id: '00000000-0000-4000-8000-000000000001', email: null };

/** Column defaults that Postgres would fill in, so demo rows look like real ones. */
const DEFAULTS: { [T in TableName]?: () => Partial<Tables[T]> } = {
  businesses: () => ({
    entity_type: 'smllc',
    tax_form: 'schedule_c',
    accounting_method: 'cash',
    books_closed_through: null,
    setup_completed_at: null,
  }),
  accounts: () => ({
    institution_name: null,
    mask_last4: null,
    opening_balance: 0,
    opening_balance_date: null,
    source: 'upload',
    bank_connection_id: null,
    last_reconciled_date: null,
    is_active: true,
  }),
  categories: () => ({
    parent_id: null,
    code: null,
    form_1120s_line: null,
    deductible_pct: 100,
    default_business_use_pct: 100,
    is_system: false,
    is_active: true,
    is_default: true,
    sort_order: null,
    notes: null,
  }),
  transactions: () => ({
    status: 'posted',
    reconciliation_id: null,
    is_split: false,
    description_raw: null,
    payee_name: null,
    category_id: null,
    business_use_pct: 100,
    memo: null,
    review_status: 'needs_review',
    source: 'manual',
    external_id: null,
    import_batch_id: null,
    suggested_category_id: null,
    suggestion_source: null,
    ai_reason: null,
    ai_category_id: null,
    ai_confidence: null,
    rule_id: null,
    deleted_at: null,
  }),
  categorization_rules: () => ({
    priority: 100,
    match_operator: 'contains',
    account_id: null,
    set_business_use_pct: null,
    auto_accept: false,
    created_by: 'user',
    times_applied: 0,
  }),
  files: () => ({
    original_name: null,
    folder_path: 'Unfiled',
    status: 'filed',
    mime_type: null,
    size_bytes: null,
    sha256: null,
    kind: 'other',
    category_id: null,
    vendor_name: null,
    amount: null,
    doc_date: null,
    filed_by: null,
    filed_at: null,
    retain_until: null,
    archived_at: null,
  }),
  bank_connections: () => ({ last_synced_at: null, last_error: null }),
  category_preferences: () => ({ name: null, default_business_use_pct: null, removed: false }),
  expected_income: () => ({
    description: null,
    expected_date: null,
    status: 'pending',
    notes: null,
  }),
  fixed_assets: () => ({
    fmv_at_service: null,
    business_use_pct: 100,
    method: 'macrs5',
    notes: null,
  }),
  home_office_plans: () => ({ method: 'actual', office_sqft: 0, home_sqft: 0, months: [] }),
};

const NO_MFA = 'Demo mode has no login, so there is no two-factor sign-in';

type Row = Record<string, unknown>;

/** Demo backend: tables in localStorage, file contents in IndexedDB. */
export class LocalBackend implements Backend {
  readonly mode = 'demo' as const;

  constructor(private readonly storage: Storage = localStorage) {}

  async currentUser(): Promise<AuthUser> {
    return DEMO_USER;
  }
  async signIn(): Promise<AuthUser> {
    return DEMO_USER;
  }
  async signOut(): Promise<void> {}
  async accessToken(): Promise<string | null> {
    return null;
  }
  async changePassword(): Promise<void> {
    throw new Error('Demo mode has no password');
  }
  async sendPasswordReset(): Promise<void> {
    throw new Error('Demo mode has no password');
  }
  async setNewPassword(): Promise<void> {
    throw new Error('Demo mode has no password');
  }

  // Sharing the books needs a second login, which demo mode doesn't have.
  async pendingInvites(): Promise<PendingInvite[]> {
    return [];
  }
  async acceptInvite(): Promise<string> {
    throw new Error('Demo mode has no login, so there is nobody to invite');
  }
  // Two-factor sign-in needs a real login, so demo mode only reports "not set up".
  async mfaState(): Promise<MfaState> {
    return { enrolled: false, needsCode: false, factorId: null };
  }
  async mfaEnroll(): Promise<MfaEnrollment> {
    throw new Error(NO_MFA);
  }
  async mfaConfirmEnroll(): Promise<void> {
    throw new Error(NO_MFA);
  }
  async mfaVerify(): Promise<void> {
    throw new Error(NO_MFA);
  }
  async mfaDisable(): Promise<void> {
    throw new Error(NO_MFA);
  }
  async mfaCancelEnroll(): Promise<void> {
    throw new Error(NO_MFA);
  }
  async newRecoveryCodes(): Promise<string[]> {
    throw new Error(NO_MFA);
  }
  async recoveryCodesLeft(): Promise<number> {
    return 0;
  }
  async useRecoveryCode(): Promise<boolean> {
    throw new Error(NO_MFA);
  }

  async select<T extends TableName>(table: T, match?: Partial<Tables[T]>): Promise<Tables[T][]> {
    let rows = this.read(table);
    if (table === 'categories') rows = [...(systemCategories as Row[]), ...rows];
    if (table === 'tax_parameters') rows = taxParameters as Row[];
    if (match) rows = rows.filter((r) => matches(r, match as Row));
    return structuredClone(rows) as unknown as Tables[T][];
  }

  async insert<T extends TableName>(table: T, rows: Partial<Tables[T]>[]): Promise<Tables[T][]> {
    const now = new Date().toISOString();
    const defaults = (DEFAULTS[table] ?? (() => ({}))) as () => Row;
    const created = rows.map((r) => ({
      ...defaults(),
      ...(table === 'transaction_files' ? {} : { id: crypto.randomUUID() }),
      ...(table === 'files' ? { uploaded_at: now } : { created_at: now }),
      ...(r as Row),
    }));
    if (table === 'transactions') {
      created.forEach((r) => this.checkClosed(r));
      this.checkUnique(table, created, ['account_id', 'external_id']);
    }
    if (table === 'files') this.checkUnique(table, created, ['business_id', 'sha256']);
    this.write(table, [...this.read(table), ...created]);
    return structuredClone(created) as unknown as Tables[T][];
  }

  async update<T extends TableName>(
    table: T,
    id: string,
    patch: Partial<Tables[T]>,
  ): Promise<Tables[T]> {
    const rows = this.read(table);
    const i = rows.findIndex((r) => r['id'] === id);
    if (i < 0) throw new Error(`${table} ${id} not found`);
    if (table === 'transactions') {
      const old = rows[i];
      const next = { ...old, ...(patch as Row) };
      this.checkClosed(old);
      this.checkClosed(next);
      if (
        old['status'] === 'reconciled' &&
        next['status'] === 'reconciled' &&
        (next['amount'] !== old['amount'] ||
          next['txn_date'] !== old['txn_date'] ||
          next['account_id'] !== old['account_id'] ||
          (!old['deleted_at'] && next['deleted_at']) ||
          (!old['excluded_at'] && next['excluded_at']))
      )
        throw new Error(
          'This transaction is reconciled. Undo the reconciliation to change its amount, date or account, or to delete it',
        );
    }
    if (table === 'businesses' && 'books_closed_through' in (patch as Row))
      throw new Error('Use close_period or reopen_period to change the closed date');
    rows[i] = { ...rows[i], ...(patch as Row) };
    this.write(table, rows);
    return structuredClone(rows[i]) as unknown as Tables[T];
  }

  async remove<T extends TableName>(table: T, match: Partial<Tables[T]>): Promise<void> {
    if (table === 'transactions')
      this.read(table)
        .filter((r) => matches(r, match as Row))
        .forEach((r) => this.checkClosed(r));
    this.write(
      table,
      this.read(table).filter((r) => !matches(r, match as Row)),
    );
  }

  async reconcileAccount(
    accountId: string,
    statementDate: string,
    endingBalance: number,
    transactionIds: string[],
  ): Promise<void> {
    const account = this.read('accounts').find((a) => a['id'] === accountId);
    if (!account) throw new Error('Account not found');
    const txns = this.read('transactions') as unknown as Tables['transactions'][];
    const ledger = txns.filter((t) => t.account_id === accountId && !t.deleted_at);
    const ids = new Set(transactionIds);
    const lastDone = latestReconciliation(
      this.read('reconciliations') as unknown as Tables['reconciliations'][],
      accountId,
    )?.statement_date;
    if (lastDone && statementDate <= lastDone)
      throw new Error(`This account is already reconciled through ${lastDone}`);
    const picked = ledger.filter(
      (t) => ids.has(t.id) && t.status !== 'reconciled' && t.txn_date <= statementDate,
    );
    if (picked.length !== ids.size)
      throw new Error('Some ticked transactions are not available to reconcile');
    picked.forEach((t) => this.checkClosed(t as unknown as Row));
    const all = this.read('reconciliations') as unknown as Tables['reconciliations'][];
    const last = latestReconciliation(all, accountId)?.statement_date ?? null;
    const endingCents = Math.round(endingBalance * 100);
    const { differenceCents } = summarize(
      account as unknown as Tables['accounts'],
      ledger,
      ids,
      endingCents,
    );
    const problem = reconcileProblem({
      statementDate,
      endingCents,
      differenceCents,
      lastStatementDate: last,
      today: today(),
    });
    if (problem) throw new Error(problem);
    const rec = {
      id: crypto.randomUUID(),
      business_id: account['business_id'],
      account_id: accountId,
      statement_date: statementDate,
      statement_ending_balance: endingBalance,
      cleared_count: picked.length,
      created_by: DEMO_USER.id,
      created_at: new Date().toISOString(),
      undone_at: null,
    };
    this.write('reconciliations', [...this.read('reconciliations'), rec]);
    this.write(
      'transactions',
      this.read('transactions').map((t) =>
        ids.has(t['id'] as string) ? { ...t, status: 'reconciled', reconciliation_id: rec.id } : t,
      ),
    );
    this.patchAccount(accountId, { last_reconciled_date: statementDate });
  }

  async undoReconciliation(reconciliationId: string): Promise<void> {
    const all = this.read('reconciliations') as unknown as Tables['reconciliations'][];
    const rec = all.find((r) => r.id === reconciliationId);
    if (!rec) throw new Error('Reconciliation not found');
    if (rec.undone_at) throw new Error('This reconciliation was already undone');
    if (latestReconciliation(all, rec.account_id)?.id !== rec.id)
      throw new Error('Only the latest reconciliation can be undone');
    this.write(
      'transactions',
      this.read('transactions').map((t) =>
        t['reconciliation_id'] === rec.id ? { ...t, status: 'posted', reconciliation_id: null } : t,
      ),
    );
    const now = new Date().toISOString();
    const updated = all.map((r) => (r.id === rec.id ? { ...r, undone_at: now } : r));
    this.write('reconciliations', updated as unknown as Row[]);
    this.patchAccount(rec.account_id, {
      last_reconciled_date: latestReconciliation(updated, rec.account_id)?.statement_date ?? null,
    });
  }

  private patchAccount(id: string, patch: Row): void {
    this.write(
      'accounts',
      this.read('accounts').map((a) => (a['id'] === id ? { ...a, ...patch } : a)),
    );
  }

  async setSplits(transactionId: string, lines: SplitLine[]): Promise<void> {
    const txn = this.read('transactions').find((t) => t['id'] === transactionId);
    if (!txn) throw new Error('Transaction not found');
    const closed = this.read('businesses').find((b) => b['id'] === txn['business_id'])?.[
      'books_closed_through'
    ] as string | null | undefined;
    if (closed && (txn['txn_date'] as string) <= closed)
      throw new Error(
        `Books are closed through ${closed}; reopen the period to change this transaction`,
      );
    if (lines.length) {
      const problem = splitProblem(txn['amount'] as number, lines);
      if (problem) throw new Error(problem);
    }
    const others = this.read('transaction_splits').filter(
      (s) => s['transaction_id'] !== transactionId,
    );
    this.write('transaction_splits', [
      ...others,
      ...lines.map((l) => ({
        id: crypto.randomUUID(),
        transaction_id: transactionId,
        category_id: l.category_id,
        amount: l.amount,
        business_use_pct: l.business_use_pct,
        memo: l.memo?.trim() || null,
      })),
    ]);
    this.write(
      'transactions',
      this.read('transactions').map((t) =>
        t['id'] === transactionId
          ? {
              ...t,
              is_split: lines.length > 0,
              ...(lines.length ? { review_status: 'reviewed' } : {}),
            }
          : t,
      ),
    );
  }

  async deleteTransactionForever(id: string): Promise<void> {
    const t = this.read('transactions').find((r) => r['id'] === id);
    if (!t) throw new Error('Transaction not found');
    if (!t['deleted_at']) throw new Error('Delete the transaction first, then delete it forever');
    if (t['status'] === 'reconciled') throw new Error('Reconciled. Undo the reconciliation first');
    this.checkClosed(t);
    this.write(
      'transactions',
      this.read('transactions').filter((r) => r['id'] !== id),
    );
    this.write(
      'transaction_splits',
      this.read('transaction_splits').filter((r) => r['transaction_id'] !== id),
    );
  }

  async deleteCategory(id: string, moveTo: string | null): Promise<void> {
    const swap = (table: TableName, cols: string[]) =>
      this.write(
        table,
        this.read(table).map((r) => {
          const next = { ...r };
          for (const c of cols) if (next[c] === id) next[c] = moveTo;
          return next;
        }),
      );
    if (moveTo) {
      swap('transactions', ['category_id', 'suggested_category_id', 'ai_category_id']);
      swap('transaction_splits', ['category_id']);
      swap('categorization_rules', ['set_category_id']);
      swap('files', ['category_id']);
    }
    this.write(
      'categories',
      this.read('categories').filter((r) => r['id'] !== id),
    );
  }

  async removeCategory(businessId: string, id: string, moveTo: string | null): Promise<void> {
    if (moveTo) {
      const swap = (table: TableName, cols: string[]) =>
        this.write(
          table,
          this.read(table).map((r) => {
            const next = { ...r };
            for (const c of cols) if (next[c] === id) next[c] = moveTo;
            return next;
          }),
        );
      swap('transactions', ['category_id', 'suggested_category_id', 'ai_category_id']);
      swap('transaction_splits', ['category_id']);
      swap('categorization_rules', ['set_category_id']);
      swap('files', ['category_id']);
    }
    const prefs = this.read('category_preferences');
    const have = prefs.find((p) => p['category_id'] === id);
    this.write(
      'category_preferences',
      have
        ? prefs.map((p) => (p === have ? { ...p, enabled: false, removed: true } : p))
        : [
            ...prefs,
            {
              id: crypto.randomUUID(),
              business_id: businessId,
              category_id: id,
              enabled: false,
              removed: true,
              name: null,
              default_business_use_pct: null,
              created_at: new Date().toISOString(),
            },
          ],
    );
  }

  async mergeAccounts(): Promise<{ moved: number; duplicates_removed: number }> {
    throw new Error('Merging accounts needs a bank feed, which the demo does not have.');
  }

  async deleteAccount(
    accountId: string,
    transactions: 'keep' | 'delete',
  ): Promise<{ transactions: number }> {
    const acct = this.read('accounts').find((a) => a['id'] === accountId);
    if (!acct) throw new Error('Account not found');
    const mine = this.read('transactions').filter((t) => t['account_id'] === accountId);
    if (mine.some((t) => t['status'] === 'reconciled'))
      throw new Error('This account has reconciled activity. Undo the reconciliation first');
    const closed = this.business(acct['business_id'] as string)['books_closed_through'] as
      | string
      | null;
    if (closed && mine.some((t) => String(t['txn_date']) <= closed))
      throw new Error(`Books are closed through ${closed}; reopen the period before deleting this account`);
    if (transactions === 'keep' && mine.length) {
      let to = this.read('accounts').find(
        (a) =>
          a['business_id'] === acct['business_id'] &&
          a['name'] === 'No account (to sort)' &&
          a['id'] !== accountId,
      )?.['id'];
      if (!to) {
        const [made] = await this.insert('accounts', [
          {
            business_id: acct['business_id'],
            name: 'No account (to sort)',
            type: 'checking',
            source: 'manual',
            opening_balance: 0,
            is_active: true,
          } as never,
        ]);
        to = made.id;
      }
      this.write(
        'transactions',
        this.read('transactions').map((t) =>
          t['account_id'] === accountId ? { ...t, account_id: to } : t,
        ),
      );
    } else if (transactions === 'delete') {
      const ids = new Set(mine.map((t) => t['id']));
      this.write(
        'transaction_splits',
        this.read('transaction_splits').filter((r) => !ids.has(r['transaction_id'])),
      );
      this.write(
        'transaction_files',
        this.read('transaction_files').filter((r) => !ids.has(r['transaction_id'])),
      );
      this.write(
        'transactions',
        this.read('transactions').filter((t) => t['account_id'] !== accountId),
      );
    }
    for (const t of ['reconciliations', 'categorization_rules', 'import_batches'] as TableName[])
      this.write(
        t,
        this.read(t).filter((r) => r['account_id'] !== accountId),
      );
    this.write(
      'accounts',
      this.read('accounts').filter((a) => a['id'] !== accountId),
    );
    return { transactions: mine.length };
  }

  async resetBusinessData(businessId: string, confirmation: string): Promise<void> {
    if (confirmation !== 'RESET DATA') throw new Error('Type RESET DATA to confirm');
    const closed = this.business(businessId)['books_closed_through'] as string | null;
    if (closed)
      throw new Error(
        `Books are closed through ${closed}. Reopen the closed months before resetting`,
      );
    const mine = (r: Row) => r['business_id'] === businessId;
    const txnIds = new Set(
      this.read('transactions')
        .filter(mine)
        .map((t) => t['id']),
    );
    const accountIds = new Set(
      this.read('accounts')
        .filter(mine)
        .map((a) => a['id']),
    );
    const keep = (table: TableName, drop: (r: Row) => boolean) =>
      this.write(
        table,
        this.read(table).filter((r) => !drop(r)),
      );
    keep('transaction_splits', (r) => txnIds.has(r['transaction_id']));
    keep('transaction_files', (r) => txnIds.has(r['transaction_id']));
    keep('transactions', mine);
    keep('reconciliations', (r) => accountIds.has(r['account_id']));
    for (const t of [
      'import_batches',
      'mileage_logs',
      'tax_estimates',
      'estimated_payments',
      'period_closes',
      'ai_interactions',
      'categorization_rules',
      'files',
      'payees',
      'bank_connections',
      'accounts',
    ] as TableName[])
      keep(t, mine);
  }

  async closePeriod(businessId: string, through: string): Promise<void> {
    const b = this.business(businessId);
    const closedThrough = (b['books_closed_through'] as string | null) ?? null;
    const waiting = this.read('transactions').filter(
      (t) =>
        t['business_id'] === businessId &&
        !t['deleted_at'] &&
        t['review_status'] === 'needs_review' &&
        (t['txn_date'] as string) <= through &&
        (!closedThrough || (t['txn_date'] as string) > closedThrough),
    ).length;
    const problem = closeProblem({ through, closedThrough, today: today(), waiting });
    if (problem) throw new Error(problem);
    this.setClosedThrough(businessId, through);
    this.write('period_closes', [
      ...this.read('period_closes'),
      {
        id: crypto.randomUUID(),
        business_id: businessId,
        period_end: through,
        closed_by: DEMO_USER.id,
        closed_at: new Date().toISOString(),
        reopened_at: null,
        reopen_reason: null,
      },
    ]);
  }

  async reopenPeriod(businessId: string, reason: string): Promise<void> {
    const b = this.business(businessId);
    if (reason.trim().length < 3) throw new Error('Say why you are reopening the books');
    const closes = this.read('period_closes').filter((c) => c['business_id'] === businessId);
    const { latest, backTo } = reopenTarget(closes as unknown as Tables['period_closes'][]);
    if (!latest && !b['books_closed_through'])
      throw new Error('There is no closed month to reopen');
    this.write(
      'period_closes',
      this.read('period_closes').map((c) =>
        c['id'] === latest?.id
          ? { ...c, reopened_at: new Date().toISOString(), reopen_reason: reason.trim() }
          : c,
      ),
    );
    this.setClosedThrough(businessId, backTo);
  }

  async uploadFile(path: string, file: Blob): Promise<void> {
    await idb('readwrite', (s) => s.put(file, path));
  }

  async fileUrl(path: string): Promise<string> {
    const blob = await idb<Blob | undefined>('readonly', (s) => s.get(path));
    if (!blob) throw new Error('File not found in this browser');
    return URL.createObjectURL(blob);
  }

  async removeFile(path: string): Promise<void> {
    await idb('readwrite', (s) => s.delete(path));
  }

  /** Deletes every demo table (used by "Reset demo data"). */
  clearAll(): void {
    Object.keys(this.storage)
      .filter((k) => k.startsWith(PREFIX))
      .forEach((k) => this.storage.removeItem(k));
  }

  private business(id: string): Row {
    const b = this.read('businesses').find((r) => r['id'] === id);
    if (!b) throw new Error('Business not found');
    return b;
  }

  private setClosedThrough(businessId: string, date: string | null): void {
    this.write(
      'businesses',
      this.read('businesses').map((r) =>
        r['id'] === businessId ? { ...r, books_closed_through: date } : r,
      ),
    );
  }

  /** Same rule as the database trigger: a transaction dated in a closed month cannot change. */
  private checkClosed(txn: Row): void {
    const closed = this.read('businesses').find((b) => b['id'] === txn['business_id'])?.[
      'books_closed_through'
    ] as string | null | undefined;
    if (closed && isLocked(txn['txn_date'] as string, closed))
      throw new Error(lockedMessage(closed));
  }

  private read(table: TableName): Row[] {
    try {
      return JSON.parse(this.storage.getItem(PREFIX + table) ?? '[]');
    } catch {
      return [];
    }
  }

  private write(table: TableName, rows: Row[]): void {
    this.storage.setItem(PREFIX + table, JSON.stringify(rows));
  }

  private checkUnique(table: TableName, rows: Row[], cols: string[]): void {
    const key = (r: Row) => cols.map((c) => r[c]).join('|');
    const seen = new Set(
      this.read(table)
        .filter((r) => cols.every((c) => r[c] != null))
        .map(key),
    );
    for (const r of rows) {
      if (cols.some((c) => r[c] == null)) continue;
      if (seen.has(key(r))) throw new Error(`Duplicate ${cols.join(', ')} in ${table}`);
      seen.add(key(r));
    }
  }
}

function matches(row: Row, match: Row): boolean {
  return Object.entries(match).every(([k, v]) => row[k] === v);
}

function idb<T = unknown>(
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('ledgerline-files', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = op(open.result.transaction('files', mode).objectStore('files'));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    };
  });
}
