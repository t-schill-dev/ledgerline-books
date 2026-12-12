import { AuthUser, Backend } from './backend';
import { today } from './format';
import { TableName, Tables } from './models';
import { reconcileProblem, summarize, latestReconciliation } from './reconcile';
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
  }),
  bank_connections: () => ({ last_synced_at: null, last_error: null }),
  category_preferences: () => ({ name: null, default_business_use_pct: null }),
};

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
  async signUp(): Promise<AuthUser> {
    return DEMO_USER;
  }
  async signOut(): Promise<void> {}
  async changePassword(): Promise<void> {
    throw new Error('Demo mode has no password');
  }
  async sendPasswordReset(): Promise<void> {
    throw new Error('Demo mode has no password');
  }
  async setNewPassword(): Promise<void> {
    throw new Error('Demo mode has no password');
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
    if (table === 'transactions') this.checkUnique(table, created, ['account_id', 'external_id']);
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
      if (
        old['status'] === 'reconciled' &&
        next['status'] === 'reconciled' &&
        (next['amount'] !== old['amount'] ||
          next['txn_date'] !== old['txn_date'] ||
          next['account_id'] !== old['account_id'] ||
          (!old['deleted_at'] && next['deleted_at']))
      )
        throw new Error(
          'This transaction is reconciled. Undo the reconciliation to change its amount, date or account, or to delete it',
        );
    }
    rows[i] = { ...rows[i], ...(patch as Row) };
    this.write(table, rows);
    return structuredClone(rows[i]) as unknown as Tables[T];
  }

  async remove<T extends TableName>(table: T, match: Partial<Tables[T]>): Promise<void> {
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
