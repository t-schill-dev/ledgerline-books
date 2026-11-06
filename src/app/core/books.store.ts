import { computed, inject, Injectable, signal } from '@angular/core';
import { AuthUser, BACKEND } from './backend';
import { suggest } from './categorize';
import { cents } from './format';
import {
  Account,
  Business,
  CategorizationRule,
  Category,
  FilingStatus,
  ImportBatch,
  Profile,
  Transaction,
} from './models';

/**
 * App-wide state for the signed-in owner's books. Pages read the signals;
 * every write goes through the backend first and then updates the signal.
 */
@Injectable({ providedIn: 'root' })
export class BooksStore {
  readonly backend = inject(BACKEND);

  readonly user = signal<AuthUser | null>(null);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);

  readonly profile = signal<Profile | null>(null);
  readonly business = signal<Business | null>(null);
  readonly accounts = signal<Account[]>([]);
  readonly categories = signal<Category[]>([]);
  readonly transactions = signal<Transaction[]>([]);
  readonly rules = signal<CategorizationRule[]>([]);

  readonly isDemo = this.backend.mode === 'demo';
  readonly setupDone = computed(() => !!this.business()?.setup_completed_at);
  /** Transactions that are not deleted, newest first. */
  readonly ledger = computed(() =>
    this.transactions()
      .filter((t) => !t.deleted_at)
      .sort(
        (a, b) => b.txn_date.localeCompare(a.txn_date) || b.created_at.localeCompare(a.created_at),
      ),
  );
  readonly reviewQueue = computed(() =>
    this.ledger().filter((t) => t.review_status === 'needs_review'),
  );
  readonly categoryByCode = computed(
    () =>
      new Map(
        this.categories()
          .filter((c) => c.code)
          .map((c) => [c.code!, c]),
      ),
  );
  readonly categoryById = computed(() => new Map(this.categories().map((c) => [c.id, c])));
  readonly activeCategories = computed(() =>
    this.categories()
      .filter((c) => c.is_active)
      .sort(
        (a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999) || a.name.localeCompare(b.name),
      ),
  );

  private loading: Promise<void> | null = null;

  /** Loads the session and, if signed in, the business data. Safe to call repeatedly. */
  init(): Promise<void> {
    return (this.loading ??= this.load());
  }

  async reload(): Promise<void> {
    this.loading = null;
    return this.init();
  }

  private async load(): Promise<void> {
    try {
      const user = await this.backend.currentUser();
      this.user.set(user);
      if (!user) return;
      const [profiles, businesses, categories] = await Promise.all([
        this.backend.select('profiles', { id: user.id }),
        this.backend.select('businesses', { owner_id: user.id }),
        this.backend.select('categories'),
      ]);
      this.profile.set(profiles[0] ?? null);
      const business = businesses[0] ?? null;
      this.business.set(business);
      this.categories.set(categories);
      if (business) await this.loadBusinessData(business.id);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.loaded.set(true);
    }
  }

  /** Loads the tables that belong to one business. Feature areas add their tables here. */
  protected async loadBusinessData(businessId: string): Promise<void> {
    const [accounts, transactions, rules] = await Promise.all([
      this.backend.select('accounts', { business_id: businessId }),
      this.backend.select('transactions', { business_id: businessId }),
      this.backend.select('categorization_rules', { business_id: businessId }),
    ]);
    this.accounts.set(accounts);
    this.transactions.set(transactions);
    this.rules.set(rules);
  }

  async signIn(email: string, password: string): Promise<void> {
    await this.backend.signIn(email, password);
    await this.reload();
  }

  async signOut(): Promise<void> {
    await this.backend.signOut();
    this.user.set(null);
    this.business.set(null);
    this.accounts.set([]);
    this.transactions.set([]);
    this.rules.set([]);
    this.loading = null;
  }

  /** Creates or updates the owner profile and business from the setup wizard. */
  async saveBusinessProfile(input: {
    legal_name: string;
    entity_type: Business['entity_type'];
    tax_form: Business['tax_form'];
    accounting_method: Business['accounting_method'];
    full_name: string;
    filing_status: FilingStatus;
    state: string | null;
  }): Promise<void> {
    const user = this.user();
    if (!user) throw new Error('Not signed in');
    const profilePatch = {
      full_name: input.full_name,
      filing_status: input.filing_status,
      state: input.state,
    };
    const profile = this.profile()
      ? await this.backend.update('profiles', user.id, profilePatch)
      : (await this.backend.insert('profiles', [{ id: user.id, ...profilePatch }]))[0];
    this.profile.set(profile);

    const businessPatch = {
      legal_name: input.legal_name,
      entity_type: input.entity_type,
      tax_form: input.tax_form,
      accounting_method: input.accounting_method,
    };
    const current = this.business();
    const business = current
      ? await this.backend.update('businesses', current.id, businessPatch)
      : (await this.backend.insert('businesses', [{ owner_id: user.id, ...businessPatch }]))[0];
    this.business.set(business);
  }

  async completeSetup(): Promise<void> {
    const b = this.requireBusiness();
    this.business.set(
      await this.backend.update('businesses', b.id, {
        setup_completed_at: new Date().toISOString(),
      }),
    );
  }

  async addAccount(input: Partial<Account>): Promise<Account> {
    const b = this.requireBusiness();
    const [a] = await this.backend.insert('accounts', [{ ...input, business_id: b.id }]);
    this.accounts.update((list) => [...list, a]);
    return a;
  }

  async updateAccount(id: string, patch: Partial<Account>): Promise<Account> {
    const a = await this.backend.update('accounts', id, patch);
    this.accounts.update((list) => list.map((x) => (x.id === id ? a : x)));
    return a;
  }

  /** Current balance: opening balance plus every transaction on the account. */
  balance(accountId: string): number {
    const a = this.accounts().find((x) => x.id === accountId);
    if (!a) return 0;
    return cents(
      this.ledger()
        .filter((t) => t.account_id === accountId)
        .reduce((sum, t) => sum + t.amount, a.opening_balance),
    );
  }

  // ------------------------------------------------------------ transactions

  /**
   * Adds transactions after running rules and past matches on each one.
   * Rows a rule marks as auto-accept are filed as reviewed; the rest wait in Review.
   */
  async addTransactions(rows: Partial<Transaction>[]): Promise<Transaction[]> {
    const b = this.requireBusiness();
    const history = this.ledger();
    const prepared = rows.map((r) => {
      const base = { business_id: b.id, review_status: 'needs_review' as const, ...r };
      if (base.category_id) return base;
      const s = suggest(
        {
          account_id: base.account_id!,
          amount: base.amount!,
          description_raw: base.description_raw ?? null,
          payee_name: base.payee_name ?? null,
        },
        this.rules(),
        history,
      );
      if (!s) return base;
      return {
        ...base,
        suggested_category_id: s.category_id,
        suggestion_source: s.source,
        ai_reason: s.reason,
        rule_id: s.rule_id,
        ...(s.business_use_pct != null ? { business_use_pct: s.business_use_pct } : {}),
        ...(s.auto_accept
          ? { category_id: s.category_id, review_status: 'reviewed' as const }
          : {}),
      };
    });
    const created = await this.backend.insert('transactions', prepared);
    this.transactions.update((list) => [...list, ...created]);
    await this.countRuleUse(created);
    return created;
  }

  async updateTransaction(id: string, patch: Partial<Transaction>): Promise<Transaction> {
    const t = await this.backend.update('transactions', id, patch);
    this.transactions.update((list) => list.map((x) => (x.id === id ? t : x)));
    return t;
  }

  /** Files a waiting transaction under the chosen (or suggested) category. */
  accept(t: Transaction, categoryId?: string | null): Promise<Transaction> {
    const category_id =
      categoryId ||
      t.category_id ||
      t.suggested_category_id ||
      this.categoryByCode().get('uncategorized')!.id;
    const cat = this.categoryById().get(category_id);
    const patch: Partial<Transaction> = { category_id, review_status: 'reviewed' };
    if (cat && t.business_use_pct === 100 && cat.default_business_use_pct !== 100)
      patch.business_use_pct = cat.default_business_use_pct;
    return this.updateTransaction(t.id, patch);
  }

  /** Transactions are kept for 7 years, so "delete" only hides them. */
  deleteTransaction(id: string): Promise<Transaction> {
    return this.updateTransaction(id, { deleted_at: new Date().toISOString() });
  }

  /** Column map saved by the last import into this account, so the next one skips mapping. */
  async lastColumnMap(accountId: string): Promise<Record<string, unknown> | null> {
    const batches = await this.backend.select('import_batches', { account_id: accountId });
    return batches.sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.column_map ?? null;
  }

  async recordImport(batch: Partial<ImportBatch>): Promise<ImportBatch> {
    const b = this.requireBusiness();
    const [created] = await this.backend.insert('import_batches', [
      { ...batch, business_id: b.id },
    ]);
    return created;
  }

  updateImport(id: string, patch: Partial<ImportBatch>): Promise<ImportBatch> {
    return this.backend.update('import_batches', id, patch);
  }

  // ------------------------------------------------------------ rules

  /**
   * Saves a rule and re-suggests every transaction still waiting in Review.
   * Waiting transactions are never accepted here; the owner still confirms each one.
   */
  async saveRule(
    input: Partial<CategorizationRule>,
    id?: string,
  ): Promise<{ rule: CategorizationRule; updated: number }> {
    const b = this.requireBusiness();
    const rule = id
      ? await this.backend.update('categorization_rules', id, input)
      : (await this.backend.insert('categorization_rules', [{ ...input, business_id: b.id }]))[0];
    this.rules.update((list) => (id ? list.map((r) => (r.id === id ? rule : r)) : [...list, rule]));
    const updated = await this.resuggestQueue();
    return { rule, updated };
  }

  async deleteRule(id: string): Promise<void> {
    await this.backend.remove('categorization_rules', { id });
    this.rules.update((list) => list.filter((r) => r.id !== id));
    await this.resuggestQueue();
  }

  /** Recomputes suggestions for waiting transactions; returns how many changed. */
  private async resuggestQueue(): Promise<number> {
    const history = this.ledger().filter((t) => t.review_status === 'reviewed');
    let changed = 0;
    for (const t of this.reviewQueue()) {
      const s = suggest(t, this.rules(), history);
      const next = {
        suggested_category_id: s?.category_id ?? null,
        suggestion_source: s?.source ?? null,
        ai_reason: s?.reason ?? null,
        rule_id: s?.rule_id ?? null,
      };
      if (next.suggested_category_id === t.suggested_category_id && next.rule_id === t.rule_id)
        continue;
      await this.updateTransaction(t.id, next);
      changed++;
    }
    return changed;
  }

  private async countRuleUse(created: Transaction[]): Promise<void> {
    const counts = new Map<string, number>();
    created.forEach((t) => t.rule_id && counts.set(t.rule_id, (counts.get(t.rule_id) ?? 0) + 1));
    for (const [id, n] of counts) {
      const r = this.rules().find((x) => x.id === id);
      if (!r) continue;
      const u = await this.backend.update('categorization_rules', id, {
        times_applied: r.times_applied + n,
      });
      this.rules.update((list) => list.map((x) => (x.id === id ? u : x)));
    }
  }

  requireBusiness(): Business {
    const b = this.business();
    if (!b) throw new Error('Finish setup first');
    return b;
  }

  categoryName(id: string | null): string {
    return (id && this.categoryById().get(id)?.name) || 'Uncategorized';
  }

  accountLabel(id: string): string {
    const a = this.accounts().find((x) => x.id === id);
    return a ? a.name + (a.mask_last4 ? ' ••' + a.mask_last4 : '') : 'Unknown account';
  }
}
