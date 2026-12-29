import { computed, inject, Injectable, signal } from '@angular/core';
import { environment } from '../../environments/environment';
import { AiClient, chunk } from './ai';
import { Enrollment } from './plaid-connect';
import { AuthUser, BACKEND, MfaState } from './backend';
import { pickBusiness, roleIn } from './roles';
import { normalize, suggest } from './categorize';
import { cents } from './format';
import { SplitLine } from './splits';
import { isGuest } from './guest';
import {
  Account,
  AiSettings,
  McpToken,
  BankConnection,
  Business,
  CategorizationRule,
  Category,
  CategoryPreference,
  HomeOfficePlan,
  FixedAsset,
  ExpectedIncome,
  BusinessInvite,
  BusinessMember,
  PendingInvite,
  FileRecord,
  MileageLog,
  Reconciliation,
  PeriodClose,
  TaxParameter,
  FilingStatus,
  ImportBatch,
  Profile,
  Transaction,
  TransactionFile,
  TransactionSplit,
} from './models';
import { categoryForFolder, folderForCategory, NEEDS_FOLDER, retainUntil, sha256 } from './filing';
import { clearActive, isIdle, markActive, readLastActive } from './activity';
import { isLocked } from './periods';
import { effectiveCategories, isRequiredCategory, sortCategories } from './categories';

/**
 * App-wide state for the signed-in owner's books. Pages read the signals;
 * every write goes through the backend first and then updates the signal.
 */
@Injectable({ providedIn: 'root' })
export class BooksStore {
  readonly backend = inject(BACKEND);

  readonly user = signal<AuthUser | null>(null);
  /** Two-factor state; needsCode means the sign-in is not finished until the code is entered. */
  readonly mfa = signal<MfaState>({ enrolled: false, needsCode: false, factorId: null });
  /** Set when a recovery code just turned the authenticator off, so Settings can say so. */
  readonly mfaTurnedOffByRecovery = signal(false);
  readonly loaded = signal(false);
  readonly error = signal<string | null>(null);

  readonly profile = signal<Profile | null>(null);
  readonly business = signal<Business | null>(null);
  /** Owner or assistant for the open business. */
  readonly role = computed(() => roleIn(this.user()?.id, this.business()));
  readonly isOwner = computed(() => this.role() === 'owner');
  /** Who has access, and invitations not yet accepted (owner only sees invitations). */
  readonly members = signal<BusinessMember[]>([]);
  readonly invites = signal<BusinessInvite[]>([]);
  /** Invitations addressed to the signed-in person while they have no books open. */
  readonly myInvites = signal<PendingInvite[]>([]);
  readonly accounts = signal<Account[]>([]);
  /** Category rows as stored: shared system ones and the business's own. */
  readonly categoryRows = signal<Category[]>([]);
  /** The business's choices for system categories. */
  readonly categoryPrefs = signal<CategoryPreference[]>([]);
  readonly homeOfficePlans = signal<HomeOfficePlan[]>([]);
  readonly fixedAssets = signal<FixedAsset[]>([]);
  readonly expectedIncome = signal<ExpectedIncome[]>([]);
  /** Categories with the business's choices applied (names, on or off). */
  readonly categories = computed(() =>
    effectiveCategories(this.categoryRows(), this.categoryPrefs()),
  );
  /** Catalogue and recommended categories this business removed, in case it wants them back. */
  readonly removedCategories = computed(() => {
    const gone = new Set(
      this.categoryPrefs()
        .filter((p) => p.removed)
        .map((p) => p.category_id),
    );
    return sortCategories(this.categoryRows().filter((c) => gone.has(c.id)));
  });
  readonly transactions = signal<Transaction[]>([]);
  /** Lines of split transactions. */
  readonly splits = signal<TransactionSplit[]>([]);
  readonly rules = signal<CategorizationRule[]>([]);
  readonly files = signal<FileRecord[]>([]);
  readonly fileLinks = signal<TransactionFile[]>([]);
  readonly trips = signal<MileageLog[]>([]);
  readonly connections = signal<BankConnection[]>([]);
  /** Claude switch and monthly cap for this business; null until saved once. */
  readonly aiSettings = signal<AiSettings | null>(null);
  /** Connections the owner approved for claude.ai. */
  readonly mcpTokens = signal<McpToken[]>([]);
  /** The claude.ai connector can be offered: the build knows the worker address. */
  readonly mcpConfigured = !!environment.aiApiUrl && this.backend.mode === 'supabase';
  readonly mcpUrl = environment.aiApiUrl ? `${environment.aiApiUrl}/mcp` : '';
  /** Where the TRTS hub reads the books (read-only, with a token made in Settings). */
  readonly hubApiUrl = environment.aiApiUrl ? `${environment.aiApiUrl}/api/v1` : '';
  /** Claude help is only offered when the build knows the AI worker and the owner turned it on. */
  readonly aiAvailable = computed(
    () => !this.isDemo && !!environment.aiApiUrl && !!this.aiSettings()?.ai_enabled,
  );
  /** Plaid bank feed: the build knows the worker address (the Plaid keys live in the worker). */
  readonly bankFeedConfigured = this.backend.mode === 'supabase' && !!environment.aiApiUrl;
  /** The AI worker is part of this build, so Settings can show the switch (off by default). */
  readonly aiConfigured = !!environment.aiApiUrl && this.backend.mode === 'supabase';
  /** Statements matched against accounts, including undone ones. */
  readonly reconciliations = signal<Reconciliation[]>([]);
  /** Every time the books were closed (and reopened), oldest first. */
  readonly closes = signal<PeriodClose[]>([]);
  /** Tax figures from the tax_parameters table. */
  readonly taxParameters = signal<TaxParameter[]>([]);

  readonly isDemo = this.backend.mode === 'demo';
  /** A visitor trying sample books in this tab (see guest.ts). */
  readonly isGuest = this.isDemo && isGuest();
  /** Set when the session was ended for inactivity, so Login can say why. */
  readonly signedOutIdle = signal(false);
  readonly setupDone = computed(() => !!this.business()?.setup_completed_at);
  /** Transactions that are not deleted, newest first (includes ones still pending approval). */
  private readonly live = computed(() =>
    this.transactions()
      .filter((t) => !t.deleted_at && !t.excluded_at)
      .sort(
        (a, b) => b.txn_date.localeCompare(a.txn_date) || b.created_at.localeCompare(a.created_at),
      ),
  );
  /** Transactions hidden with Exclude (not deleted), newest first. They stay out of every total. */
  readonly excludedTxns = computed(() =>
    this.transactions()
      .filter((t) => !t.deleted_at && !!t.excluded_at)
      .sort((a, b) => b.txn_date.localeCompare(a.txn_date)),
  );
  /**
   * The books: everything live except transactions still pending approval (those the claude.ai
   * connector proposed). Reports, totals and the tax estimate all read this.
   */
  readonly ledger = computed(() => this.live().filter((t) => t.status !== 'pending'));
  readonly reviewQueue = computed(() =>
    this.live().filter((t) => t.review_status === 'needs_review'),
  );
  /** Transactions dated on or before this day are locked; null when nothing is closed. */
  readonly closedThrough = computed(() => this.business()?.books_closed_through ?? null);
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
    sortCategories(this.categories().filter((c) => c.is_active)),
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
      let user = await this.backend.currentUser();
      // Back after the idle limit, for example with the browser closed: sign in again.
      if (user && !this.isDemo && isIdle(readLastActive())) {
        await this.backend.signOut();
        clearActive();
        this.signedOutIdle.set(true);
        user = null;
      }
      this.user.set(user);
      if (!user) return;
      if (!this.isDemo) markActive();
      // With an authenticator set up, the password alone opens nothing (the database
      // agrees); stop here until the code has been entered.
      const mfa = await this.backend.mfaState();
      this.mfa.set(mfa);
      if (mfa.needsCode) return;
      const [businesses, categories, taxParameters] = await Promise.all([
        this.backend.select('businesses'),
        this.backend.select('categories'),
        this.backend.select('tax_parameters'),
      ]);
      if (!taxParameters.length) throw new Error('Tax figures are missing from the database');
      this.taxParameters.set(taxParameters);
      const business = pickBusiness(user.id, businesses);
      this.business.set(business);
      // An assistant reads the owner's tax profile, so load the owner's, not their own.
      const profiles = await this.backend.select('profiles', { id: business?.owner_id ?? user.id });
      this.profile.set(profiles[0] ?? null);
      this.categoryRows.set(categories);
      // Someone invited to a business lands on the invitation, not the setup wizard.
      if (!business?.setup_completed_at && !this.isDemo)
        this.myInvites.set(await this.backend.pendingInvites());
      if (business) await this.loadBusinessData(business.id);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.loaded.set(true);
    }
  }

  /** Loads the tables that belong to one business. Feature areas add their tables here. */
  protected async loadBusinessData(businessId: string): Promise<void> {
    const [
      accounts,
      transactions,
      splits,
      rules,
      files,
      fileLinks,
      trips,
      connections,
      prefs,
      homePlans,
      assets,
      expected,
      closes,
      recs,
    ] = await Promise.all([
      this.backend.select('accounts', { business_id: businessId }),
      this.backend.select('transactions', { business_id: businessId }),
      this.backend.select('transaction_splits'),
      this.backend.select('categorization_rules', { business_id: businessId }),
      this.backend.select('files', { business_id: businessId }),
      this.backend.select('transaction_files'),
      this.backend.select('mileage_logs', { business_id: businessId }),
      this.backend.select('bank_connections', { business_id: businessId }),
      this.backend.select('category_preferences', { business_id: businessId }),
      this.backend.select('home_office_plans', { business_id: businessId }),
      this.backend.select('fixed_assets', { business_id: businessId }),
      this.backend.select('expected_income', { business_id: businessId }),
      this.backend.select('period_closes', { business_id: businessId }),
      this.backend.select('reconciliations', { business_id: businessId }),
    ]);
    this.reconciliations.set(recs.sort((a, b) => a.created_at.localeCompare(b.created_at)));
    this.closes.set(closes.sort((a, b) => a.closed_at.localeCompare(b.closed_at)));
    this.categoryPrefs.set(prefs);
    this.homeOfficePlans.set(homePlans);
    this.expectedIncome.set(
      expected.sort((a, b) => (a.expected_date ?? '9999').localeCompare(b.expected_date ?? '9999')),
    );
    this.fixedAssets.set(
      assets.sort((a, b) => a.placed_in_service.localeCompare(b.placed_in_service)),
    );
    if (!this.isDemo) {
      this.members.set(await this.backend.select('business_members', { business_id: businessId }));
      this.invites.set(
        this.isOwner()
          ? (await this.backend.select('business_invites', { business_id: businessId })).filter(
              (i) => !i.accepted_at,
            )
          : [],
      );
    }
    this.trips.set(trips);
    this.connections.set(connections);
    this.accounts.set(accounts);
    this.transactions.set(transactions);
    const txnIds = new Set(transactions.map((t) => t.id));
    this.splits.set(splits.filter((l) => txnIds.has(l.transaction_id)));
    this.rules.set(rules);
    this.files.set(files);
    const ids = new Set(files.map((f) => f.id));
    this.fileLinks.set(fileLinks.filter((l) => ids.has(l.file_id)));
    // Optional feature: a database without the AI table yet must not break loading.
    this.mcpTokens.set(
      await this.backend
        .select('mcp_tokens', { business_id: businessId })
        .catch(() => [] as McpToken[]),
    );
    this.aiSettings.set(
      await this.backend
        .select('ai_settings', { business_id: businessId })
        .then((rows) => rows[0] ?? null)
        .catch(() => null),
    );
  }

  async signIn(email: string, password: string): Promise<void> {
    await this.backend.signIn(email, password);
    markActive();
    this.signedOutIdle.set(false);
    await this.reload();
  }

  async signOut(): Promise<void> {
    await this.backend.signOut();
    clearActive();
    this.user.set(null);
    this.mfa.set({ enrolled: false, needsCode: false, factorId: null });
    this.profile.set(null);
    this.business.set(null);
    this.members.set([]);
    this.invites.set([]);
    this.myInvites.set([]);
    this.categoryRows.set([]);
    this.categoryPrefs.set([]);
    this.homeOfficePlans.set([]);
    this.fixedAssets.set([]);
    this.expectedIncome.set([]);
    this.accounts.set([]);
    this.transactions.set([]);
    this.splits.set([]);
    this.rules.set([]);
    this.files.set([]);
    this.fileLinks.set([]);
    this.trips.set([]);
    this.connections.set([]);
    this.aiSettings.set(null);
    this.mcpTokens.set([]);
    this.reconciliations.set([]);
    this.closes.set([]);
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
    // Accepting is the owner's approval of something Claude proposed through the connector.
    if (t.status === 'pending') patch.status = 'posted';
    if (cat && t.business_use_pct === 100 && cat.default_business_use_pct !== 100)
      patch.business_use_pct = cat.default_business_use_pct;
    return this.updateTransaction(t.id, patch);
  }

  /** The split lines of a transaction, in the order they were saved. */
  splitsFor(transactionId: string): TransactionSplit[] {
    return this.splits().filter((l) => l.transaction_id === transactionId);
  }

  /**
   * Saves the split lines of a transaction in one step (an empty list removes the split).
   * The backend checks that the lines add up to the transaction to the cent.
   */
  async saveSplits(transactionId: string, lines: SplitLine[]): Promise<void> {
    await this.backend.setSplits(transactionId, lines);
    const [txn] = await this.backend.select('transactions', { id: transactionId });
    const fresh = await this.backend.select('transaction_splits', {
      transaction_id: transactionId,
    });
    this.transactions.update((list) => list.map((x) => (x.id === transactionId ? txn : x)));
    this.splits.update((list) => [
      ...list.filter((l) => l.transaction_id !== transactionId),
      ...fresh,
    ]);
  }

  /** Hides a transaction from lists, totals and reports; Restore brings it back. */
  excludeTransaction(id: string): Promise<Transaction> {
    return this.updateTransaction(id, { excluded_at: new Date().toISOString() });
  }

  /**
   * Marks or unmarks a transaction, and every other likely one (same account, same amount, same
   * merchant when it is known), as a regular charge or deposit. Returns every row it changed.
   */
  async setRecurring(
    id: string,
    isRecurring: boolean,
    opts: { acceptSeries?: boolean } = {},
  ): Promise<Transaction[]> {
    const t = await this.updateTransaction(id, { is_recurring: isRecurring });
    const key = normalize(t.payee_name) || normalize(t.description_raw);
    // The rest of the series follows. A closed month can't change, so those rows are left as they are.
    const series = this.transactions().filter(
      (x) =>
        x.id !== id &&
        !x.deleted_at &&
        x.account_id === t.account_id &&
        x.amount === t.amount &&
        (!key || (normalize(x.payee_name) || normalize(x.description_raw)) === key),
    );
    const done: Transaction[] = [t];
    for (const x of series) {
      try {
        let cur = x;
        if (!!x.is_recurring !== isRecurring) {
          cur = await this.updateTransaction(x.id, { is_recurring: isRecurring });
        }
        done.push(cur);
      } catch {
        // closed or reconciled: skip
      }
    }
    // Accept the ones still waiting in Review that already have a category or a suggestion.
    if (isRecurring && opts.acceptSeries) {
      for (const x of done) {
        if (x.review_status !== 'needs_review') continue;
        if (!x.category_id && !x.suggested_category_id) continue;
        try {
          await this.accept(x);
        } catch {
          // closed or reconciled: leave it in Review
        }
      }
    }
    return done;
  }

  /** Marks charges as paid personally (owed back until reimbursed), or clears that. */
  async setOwnerPaid(ids: string[], ownerPaid: boolean): Promise<void> {
    for (const id of ids) {
      await this.updateTransaction(id, {
        owner_paid: ownerPaid,
        ...(ownerPaid ? {} : { reimbursed_by: null }),
      });
    }
  }

  /** Records that a repayment transaction paid back these personally paid charges. */
  async linkReimbursement(repaymentId: string, expenseIds: string[]): Promise<void> {
    for (const id of expenseIds) {
      await this.updateTransaction(id, { owner_paid: true, reimbursed_by: repaymentId });
    }
  }

  /** Undoes a reimbursement link: the charge is owed again. */
  unlinkReimbursement(expenseId: string): Promise<Transaction> {
    return this.updateTransaction(expenseId, { reimbursed_by: null });
  }

  /** Personally paid charges the business has not repaid yet. */
  readonly owed = computed(() =>
    this.ledger().filter((t) => t.owner_paid && !t.reimbursed_by && t.amount < 0),
  );

  /** Puts a filed transaction back in the review queue. */
  sendToReview(id: string): Promise<Transaction> {
    return this.updateTransaction(id, { review_status: 'needs_review' });
  }

  /** Transactions that were deleted, newest first. They can be restored or erased for good. */
  readonly deletedTxns = computed(() =>
    this.transactions()
      .filter((t) => !!t.deleted_at)
      .sort((a, b) => b.txn_date.localeCompare(a.txn_date)),
  );

  restoreDeleted(id: string): Promise<Transaction> {
    return this.updateTransaction(id, { deleted_at: null });
  }

  async deleteForever(id: string): Promise<void> {
    await this.backend.deleteTransactionForever(id);
    this.transactions.update((list) => list.filter((t) => t.id !== id));
    this.splits.update((list) => list.filter((l) => l.transaction_id !== id));
  }

  /** Owner only: erases money data and accounts, then reloads everything from the database. */
  async resetData(confirmation: string): Promise<void> {
    const biz = this.business();
    if (!biz || !this.isOwner()) throw new Error('Only the owner can reset data');
    await this.backend.resetBusinessData(biz.id, confirmation);
    await this.reload();
  }

  /** Owner only: folds a CSV or manual account into a bank-feed account, then reloads. */
  async mergeAccounts(
    fromId: string,
    intoId: string,
  ): Promise<{ moved: number; duplicates_removed: number }> {
    if (!this.isOwner()) throw new Error('Only the owner can merge accounts');
    const r = await this.backend.mergeAccounts(fromId, intoId);
    await this.reload();
    return r;
  }

  /** Owner only: deletes an account, keeping its transactions (moved to "No account (to sort)") or erasing them. */
  async deleteAccount(id: string, transactions: 'keep' | 'delete'): Promise<number> {
    if (!this.isOwner()) throw new Error('Only the owner can delete an account');
    const r = await this.backend.deleteAccount(id, transactions);
    await this.reload();
    return r.transactions;
  }

  restoreTransaction(id: string): Promise<Transaction> {
    return this.updateTransaction(id, { excluded_at: null });
  }

  /** Transactions are kept for the retention period, so "delete" only hides them. */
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

  // ------------------------------------------------------------ reconciliation

  /** Reconciles the ticked transactions against a statement, then refreshes what changed. */
  async reconcile(
    accountId: string,
    statementDate: string,
    endingBalance: number,
    transactionIds: string[],
  ): Promise<void> {
    await this.backend.reconcileAccount(accountId, statementDate, endingBalance, transactionIds);
    await this.refreshReconciliation(accountId);
  }

  /** Undoes the latest reconciliation of its account. */
  async undoReconciliation(r: Reconciliation): Promise<void> {
    await this.backend.undoReconciliation(r.id);
    await this.refreshReconciliation(r.account_id);
  }

  private async refreshReconciliation(accountId: string): Promise<void> {
    const b = this.requireBusiness();
    const [txns, recs, [account]] = await Promise.all([
      this.backend.select('transactions', { account_id: accountId }),
      this.backend.select('reconciliations', { business_id: b.id }),
      this.backend.select('accounts', { id: accountId }),
    ]);
    const byId = new Map(txns.map((t) => [t.id, t]));
    this.transactions.update((list) => list.map((t) => byId.get(t.id) ?? t));
    this.reconciliations.set(recs.sort((a, c) => a.created_at.localeCompare(c.created_at)));
    this.accounts.update((list) => list.map((x) => (x.id === accountId ? account : x)));
  }

  // ------------------------------------------------------------ closed periods

  /** True when the transaction is in a month that has been closed. */
  isLocked(t: Pick<Transaction, 'txn_date'>): boolean {
    return isLocked(t.txn_date, this.closedThrough());
  }

  /** Closes the books through a month end, then refreshes the lock date and history. */
  async closePeriod(through: string): Promise<void> {
    const b = this.requireBusiness();
    await this.backend.closePeriod(b.id, through);
    await this.refreshPeriods(b.id);
  }

  /** Reopens the latest closed month; the reason is kept with the close record. */
  async reopenPeriod(reason: string): Promise<void> {
    const b = this.requireBusiness();
    await this.backend.reopenPeriod(b.id, reason);
    await this.refreshPeriods(b.id);
  }

  private async refreshPeriods(businessId: string): Promise<void> {
    const [[business], closes] = await Promise.all([
      this.backend.select('businesses', { id: businessId }),
      this.backend.select('period_closes', { business_id: businessId }),
    ]);
    this.business.set(business);
    this.closes.set(closes.sort((a, b) => a.closed_at.localeCompare(b.closed_at)));
  }

  // ------------------------------------------------------------ files

  /** The stored file with the same contents, if this exact file was filed before. */
  async findDuplicate(blob: Blob): Promise<{ hash: string; existing: FileRecord | null }> {
    const hash = await sha256(blob);
    return { hash, existing: this.files().find((f) => f.sha256 === hash) ?? null };
  }

  /**
   * Stores a file in its folder and links it to a transaction when given.
   * The storage path never changes; renames and moves only touch the row.
   */
  async saveFile(
    blob: Blob,
    meta: {
      file_name: string;
      original_name: string;
      folder_path: string;
      kind: FileRecord['kind'];
      vendor_name: string | null;
      amount: number | null;
      doc_date: string | null;
      transaction_id?: string | null;
      hash?: string;
    },
  ): Promise<FileRecord> {
    const b = this.requireBusiness();
    const hash = meta.hash ?? (await sha256(blob));
    const path = `${b.id}/${crypto.randomUUID()}/${meta.file_name.replace(/[^\w.-]+/g, '_')}`;
    await this.backend.uploadFile(path, blob);
    const now = new Date().toISOString();
    const [file] = await this.backend.insert('files', [
      {
        business_id: b.id,
        storage_path: path,
        file_name: meta.file_name,
        original_name: meta.original_name,
        folder_path: meta.folder_path,
        status: 'filed',
        mime_type: blob.type || null,
        size_bytes: blob.size,
        sha256: hash,
        kind: meta.kind,
        category_id: categoryForFolder(meta.folder_path, this.categories()),
        vendor_name: meta.vendor_name,
        amount: meta.amount,
        doc_date: meta.doc_date,
        filed_by: 'user',
        filed_at: now,
        retain_until: retainUntil(meta.doc_date ?? now.slice(0, 10)),
      },
    ]);
    this.files.update((list) => [...list, file]);
    if (meta.transaction_id) await this.linkFile(meta.transaction_id, file.id);
    return file;
  }

  async updateFile(id: string, patch: Partial<FileRecord>): Promise<FileRecord> {
    if (patch.folder_path)
      patch = { ...patch, category_id: categoryForFolder(patch.folder_path, this.categories()) };
    const f = await this.backend.update('files', id, patch);
    this.files.update((list) => list.map((x) => (x.id === id ? f : x)));
    return f;
  }

  /** Removes a file uploaded by mistake, with its links and stored contents. */
  async deleteFile(f: FileRecord): Promise<void> {
    await this.backend.remove('transaction_files', { file_id: f.id });
    await this.backend.remove('files', { id: f.id });
    await this.backend.removeFile(f.storage_path).catch(() => undefined);
    this.fileLinks.update((l) => l.filter((x) => x.file_id !== f.id));
    this.files.update((list) => list.filter((x) => x.id !== f.id));
  }

  /**
   * Removes the stored copy of a file after the owner downloaded it. The record and its
   * transaction link stay, marked archived, so the transaction still counts as having a document.
   * The row is marked first: if removing the copy fails, the file is only left taking up space.
   */
  async archiveFile(f: FileRecord): Promise<void> {
    if (f.archived_at) return;
    const row = await this.backend.update('files', f.id, { archived_at: new Date().toISOString() });
    this.files.update((list) => list.map((x) => (x.id === f.id ? row : x)));
    await this.backend.removeFile(f.storage_path);
  }

  async linkFile(transactionId: string, fileId: string): Promise<void> {
    if (this.fileLinks().some((l) => l.transaction_id === transactionId && l.file_id === fileId))
      return;
    const [link] = await this.backend.insert('transaction_files', [
      { transaction_id: transactionId, file_id: fileId, match_method: 'manual' },
    ]);
    this.fileLinks.update((l) => [...l, link]);
  }

  async unlinkFile(transactionId: string, fileId: string): Promise<void> {
    await this.backend.remove('transaction_files', {
      transaction_id: transactionId,
      file_id: fileId,
    });
    this.fileLinks.update((l) =>
      l.filter((x) => !(x.transaction_id === transactionId && x.file_id === fileId)),
    );
  }

  filesFor(transactionId: string): FileRecord[] {
    const ids = new Set(
      this.fileLinks()
        .filter((l) => l.transaction_id === transactionId)
        .map((l) => l.file_id),
    );
    return this.files().filter((f) => ids.has(f.id));
  }

  transactionFor(fileId: string): Transaction | undefined {
    const link = this.fileLinks().find((l) => l.file_id === fileId);
    return link ? this.transactions().find((t) => t.id === link.transaction_id) : undefined;
  }

  // ------------------------------------------------------------ mileage

  async addTrip(input: Partial<MileageLog>): Promise<MileageLog> {
    const b = this.requireBusiness();
    const [trip] = await this.backend.insert('mileage_logs', [{ ...input, business_id: b.id }]);
    this.trips.update((l) => [...l, trip]);
    return trip;
  }

  async deleteTrip(id: string): Promise<void> {
    await this.backend.remove('mileage_logs', { id });
    this.trips.update((l) => l.filter((t) => t.id !== id));
  }

  async updateProfile(patch: Partial<Profile>): Promise<void> {
    const user = this.user();
    // The tax profile belongs to the owner; an assistant can read it but not change it.
    if (!user || !this.profile() || !this.isOwner()) return;
    this.profile.set(await this.backend.update('profiles', user.id, patch));
  }

  async updateBusiness(patch: Partial<Business>): Promise<void> {
    const b = this.requireBusiness();
    this.business.set(await this.backend.update('businesses', b.id, patch));
  }

  // ------------------------------------------------------------ Claude help

  private aiClient(): AiClient {
    return new AiClient(environment.aiApiUrl, this.backend);
  }

  /** Waiting transactions that rules and past matches could not sort. */
  readonly aiCandidates = computed(() =>
    this.reviewQueue().filter(
      (t) => !t.category_id && !t.suggested_category_id && !t.ai_category_id,
    ),
  );

  /**
   * Asks Claude about waiting transactions that have no suggestion yet. Claude's answer is
   * saved beside the transaction as a suggestion only; the owner still accepts each one.
   */
  async askClaude(
    list: Transaction[] = this.aiCandidates(),
  ): Promise<{ suggested: number; unsure: number; spentCents: number; capCents: number }> {
    const b = this.requireBusiness();
    let suggested = 0;
    let unsure = 0;
    let usage = { spent_cents: 0, cap_cents: 0 };
    for (const ids of chunk(
      list.map((t) => t.id),
      20,
    )) {
      const reply = await this.aiClient().categorize(b.id, ids);
      usage = reply.usage;
      unsure += reply.skipped.length;
      for (const s of reply.suggestions) {
        await this.updateTransaction(s.transaction_id, {
          ai_category_id: s.category_id,
          ai_confidence: s.confidence,
          ai_reason: s.reason,
        });
        suggested++;
      }
    }
    return { suggested, unsure, spentCents: usage.spent_cents, capCents: usage.cap_cents };
  }

  /** Claude reads a receipt, invoice or statement into draft rows. Nothing is saved yet. */
  readDocument(file: File) {
    return this.aiClient().readDocument(this.requireBusiness().id, file);
  }

  /**
   * Adds the rows the owner checked as waiting transactions (never filed), then stores the
   * document and links it to them. Rules and past matches still suggest a category.
   */
  async addFromDocument(
    file: File,
    kind: 'receipt' | 'statement',
    accountId: string,
    rows: { txn_date: string; payee_name: string; description_raw: string; amount: number }[],
    vendor: string | null,
  ): Promise<Transaction[]> {
    const created = await this.addTransactions(
      rows.map((r) => ({
        account_id: accountId,
        txn_date: r.txn_date,
        amount: r.amount,
        payee_name: r.payee_name,
        description_raw: r.description_raw,
        source: 'upload' as const,
        review_status: 'needs_review' as const,
      })),
    );
    const { hash, existing } = await this.findDuplicate(file);
    // A document that is already filed is linked, not stored twice.
    const stored =
      existing ??
      (await this.saveFile(file, {
        file_name: file.name,
        original_name: file.name,
        folder_path: NEEDS_FOLDER,
        kind,
        vendor_name: vendor,
        amount: kind === 'receipt' && rows.length === 1 ? Math.abs(rows[0].amount) : null,
        doc_date: rows[0]?.txn_date ?? null,
        hash,
      }));
    for (const t of created) await this.linkFile(t.id, stored.id);
    return created;
  }

  /** The owner said no to Claude's suggestion. It goes away and the transaction keeps waiting. */
  rejectAi(t: Transaction): Promise<Transaction> {
    return this.updateTransaction(t.id, {
      ai_category_id: null,
      ai_confidence: null,
      ai_reason: null,
    });
  }

  async saveAiSettings(input: { ai_enabled: boolean; monthly_cap_cents: number }): Promise<void> {
    const b = this.requireBusiness();
    const patch = { ...input, updated_at: new Date().toISOString() };
    const current = this.aiSettings();
    const saved = current
      ? await this.backend.update('ai_settings', current.id, patch)
      : (await this.backend.insert('ai_settings', [{ business_id: b.id, ...patch }]))[0];
    this.aiSettings.set(saved);
  }

  /** Asks the worker to finish a claude.ai sign-in. Returns the address to send the browser to. */
  approveConnector(
    request: string,
    businessId: string,
    scope: 'read' | 'read_write',
    deny = false,
  ) {
    return this.aiClient().approveConnector({ request, business_id: businessId, scope, deny });
  }

  async revokeConnector(id: string): Promise<void> {
    const t = await this.backend.update('mcp_tokens', id, { revoked_at: new Date().toISOString() });
    this.mcpTokens.update((l) => l.map((x) => (x.id === id ? t : x)));
  }

  /** Makes a read-only token for the TRTS hub and reloads the connection list. */
  async createHubToken(name: string): Promise<{ token: string; expires_at: string }> {
    const out = await this.aiClient().createHubToken(this.requireBusiness().id, name);
    await this.reload();
    return out;
  }

  aiUsage() {
    return this.aiClient().usage(this.requireBusiness().id);
  }

  // ------------------------------------------------------------ bank connections

  /** A one-time token for Plaid's sign-in window; pass a connection to sign in to it again. */
  async bankLinkToken(c?: BankConnection, historyDays?: number): Promise<string> {
    const b = this.requireBusiness();
    return (await this.aiClient().bankLinkToken(b.id, c?.id, historyDays)).link_token;
  }

  /** Saves a finished Plaid sign-in, then loads what the first sync brought in. */
  async connectBank(
    e: Enrollment,
    historyDays?: number,
  ): Promise<{ inserted: number; error?: string }> {
    const b = this.requireBusiness();
    const r = await this.aiClient().bankEnroll(b.id, e, historyDays);
    await this.reload();
    await this.suggestForNew();
    return { inserted: r.sync.inserted, error: r.sync.error };
  }

  async syncBank(
    c: BankConnection,
  ): Promise<{ inserted: number; error?: string; recent?: boolean }> {
    const r = await this.aiClient().bankSync(c.id);
    if ('skipped' in r) return { inserted: 0, recent: true };
    await this.reload();
    await this.suggestForNew();
    return { inserted: r.inserted, error: r.error };
  }

  async disconnectBank(c: BankConnection): Promise<void> {
    await this.aiClient().bankDisconnect(c.id);
    await this.reload();
  }

  /**
   * Runs rules and past matches on waiting transactions that have never been looked at, such as
   * rows the bank feed added in the background. Existing suggestions are left alone.
   */
  async suggestForNew(): Promise<number> {
    const history = this.ledger().filter((t) => t.review_status === 'reviewed');
    let changed = 0;
    for (const t of this.reviewQueue()) {
      if (t.suggestion_source || t.suggested_category_id || t.ai_category_id) continue;
      const s = suggest(t, this.rules(), history);
      if (!s) continue;
      await this.updateTransaction(t.id, {
        suggested_category_id: s.category_id,
        suggestion_source: s.source,
        ai_reason: s.reason,
        rule_id: s.rule_id,
      });
      changed++;
    }
    return changed;
  }

  async addConnection(input: Partial<BankConnection>): Promise<BankConnection> {
    const b = this.requireBusiness();
    const [c] = await this.backend.insert('bank_connections', [{ ...input, business_id: b.id }]);
    this.connections.update((l) => [...l, c]);
    return c;
  }

  async updateConnection(id: string, patch: Partial<BankConnection>): Promise<BankConnection> {
    const c = await this.backend.update('bank_connections', id, patch);
    this.connections.update((l) => l.map((x) => (x.id === id ? c : x)));
    return c;
  }

  /** Accounts fed by a connection. */
  accountsFor(connectionId: string): Account[] {
    return this.accounts().filter((a) => a.bank_connection_id === connectionId);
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

  // ------------------------------------------------------------ categories

  /** How many transactions, rules and files point at a category. */
  categoryUsage(id: string): { transactions: number; rules: number; files: number } {
    return {
      transactions:
        this.transactions().filter((t) => t.category_id === id || t.suggested_category_id === id)
          .length + this.splits().filter((l) => l.category_id === id).length,
      rules: this.rules().filter((r) => r.set_category_id === id).length,
      files: this.files().filter((f) => f.category_id === id).length,
    };
  }

  /** Turns a category on or off for this business. */
  async setCategoryEnabled(c: Category, enabled: boolean): Promise<void> {
    if (!enabled && isRequiredCategory(c)) throw new Error(`${c.name} is always on`);
    if (c.is_system) await this.savePreference(c, { enabled });
    else await this.updateOwnCategory(c.id, { is_active: enabled });
  }

  /**
   * Changes a category. For a system category only the name and the default
   * business-use share are this business's to change; a blank name goes back to
   * the standard one. Files in the category's folder move with a new name.
   */
  async updateCategory(
    c: Category,
    patch: Partial<
      Pick<Category, 'name' | 'default_business_use_pct' | 'deductible_pct' | 'notes' | 'subgroup'>
    >,
  ): Promise<void> {
    const oldFolder = this.folderName(c);
    if (c.is_system) {
      const base = this.categoryRows().find((r) => r.id === c.id)!;
      const name = patch.name?.trim();
      const pct = patch.default_business_use_pct;
      await this.savePreference(c, {
        ...(patch.name !== undefined ? { name: name && name !== base.name ? name : null } : {}),
        ...(pct !== undefined
          ? { default_business_use_pct: pct === base.default_business_use_pct ? null : pct }
          : {}),
      });
    } else {
      await this.updateOwnCategory(c.id, {
        ...patch,
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      });
    }
    const now = this.categoryById().get(c.id)!;
    if (oldFolder && now.name !== c.name) await this.moveFolder(oldFolder, this.folderName(now)!);
  }

  /** Adds the business's own category under a system category, with its tax line. */
  async addCategory(input: {
    name: string;
    parent_id: string;
    deductible_pct: number;
    default_business_use_pct: number;
    notes: string | null;
    subgroup?: Category['subgroup'];
  }): Promise<Category> {
    const b = this.requireBusiness();
    const parent = this.categoryRows().find((c) => c.id === input.parent_id);
    if (!parent) throw new Error('Choose where the category reports');
    const [row] = await this.backend.insert('categories', [
      {
        business_id: b.id,
        parent_id: parent.id,
        name: input.name.trim(),
        kind: parent.kind,
        schedule_c_line: parent.schedule_c_line,
        form_1120s_line: parent.form_1120s_line,
        deductible_pct: input.deductible_pct,
        default_business_use_pct: input.default_business_use_pct,
        notes: input.notes?.trim() || null,
        subgroup: input.subgroup ?? null,
        is_system: false,
        is_active: true,
        sort_order: parent.sort_order,
      },
    ]);
    this.categoryRows.update((l) => [...l, row]);
    return row;
  }

  /**
   * Deletes the business's own category. One that is in use needs a category of the same kind to
   * move its transactions, rules and receipts to; then everything reloads.
   */
  async deleteCategory(c: Category, moveTo: string | null = null): Promise<void> {
    if (c.is_system && isRequiredCategory(c)) throw new Error(`${c.name} is always on`);
    if (!this.isOwner()) throw new Error('Only the owner can delete categories');
    const u = this.categoryUsage(c.id);
    const used = !!(u.transactions || u.rules || u.files);
    if (used && !moveTo)
      throw new Error(`${c.name} is in use. Choose a category to move its items to`);
    if (c.is_system) {
      await this.backend.removeCategory(this.requireBusiness().id, c.id, used ? moveTo : null);
      await this.reload();
      return;
    }
    await this.backend.deleteCategory(c.id, used ? moveTo : null);
    if (used) await this.reload();
    else this.categoryRows.update((l) => l.filter((x) => x.id !== c.id));
  }

  /** Brings back a catalogue or recommended category that was removed (it comes back turned off). */
  async restoreCategory(c: Category): Promise<void> {
    await this.savePreference(c, { removed: false });
  }

  private async savePreference(
    c: Category,
    patch: Partial<
      Pick<CategoryPreference, 'enabled' | 'name' | 'default_business_use_pct' | 'removed'>
    >,
  ): Promise<void> {
    const b = this.requireBusiness();
    const existing = this.categoryPrefs().find((p) => p.category_id === c.id);
    if (existing) {
      const p = await this.backend.update('category_preferences', existing.id, patch);
      this.categoryPrefs.update((l) => l.map((x) => (x.id === p.id ? p : x)));
    } else {
      const [p] = await this.backend.insert('category_preferences', [
        { business_id: b.id, category_id: c.id, enabled: c.is_active, ...patch },
      ]);
      this.categoryPrefs.update((l) => [...l, p]);
    }
  }

  /** The saved home office settings for a year, if any. */
  homeOfficePlan(year: number): HomeOfficePlan | null {
    return this.homeOfficePlans().find((p) => p.year === year) ?? null;
  }

  /** Saves the home office settings and expected costs for a year (creates the row the first time). */
  async saveHomeOfficePlan(
    year: number,
    patch: Partial<Pick<HomeOfficePlan, 'method' | 'office_sqft' | 'home_sqft' | 'months'>>,
  ): Promise<void> {
    const b = this.requireBusiness();
    const existing = this.homeOfficePlan(year);
    if (existing) {
      const p = await this.backend.update('home_office_plans', existing.id, patch);
      this.homeOfficePlans.update((l) => l.map((x) => (x.id === p.id ? p : x)));
    } else {
      const [p] = await this.backend.insert('home_office_plans', [
        { business_id: b.id, year, ...patch },
      ]);
      this.homeOfficePlans.update((l) => [...l, p]);
    }
  }

  /** Adds a fixed asset. Optionally links the purchase so it is not also deducted as an expense. */
  async addFixedAsset(
    asset: Pick<FixedAsset, 'name' | 'date_acquired' | 'cost' | 'placed_in_service'> &
      Partial<Pick<FixedAsset, 'fmv_at_service' | 'business_use_pct' | 'method' | 'notes'>>,
    transactionId?: string,
  ): Promise<FixedAsset> {
    const b = this.requireBusiness();
    const [a] = await this.backend.insert('fixed_assets', [{ business_id: b.id, ...asset }]);
    this.fixedAssets.update((l) =>
      [...l, a].sort((x, y) => x.placed_in_service.localeCompare(y.placed_in_service)),
    );
    if (transactionId) await this.updateTransaction(transactionId, { fixed_asset_id: a.id });
    return a;
  }

  async updateFixedAsset(
    id: string,
    patch: Partial<
      Pick<
        FixedAsset,
        | 'name'
        | 'date_acquired'
        | 'cost'
        | 'placed_in_service'
        | 'fmv_at_service'
        | 'business_use_pct'
        | 'method'
        | 'notes'
      >
    >,
  ): Promise<void> {
    const a = await this.backend.update('fixed_assets', id, patch);
    this.fixedAssets.update((l) => l.map((x) => (x.id === id ? a : x)));
  }

  /** Removes an asset. Purchases linked to it go back to being normal expenses. */
  async deleteFixedAsset(id: string): Promise<void> {
    for (const t of this.transactions().filter((x) => x.fixed_asset_id === id)) {
      await this.updateTransaction(t.id, { fixed_asset_id: null });
    }
    await this.backend.remove('fixed_assets', { id });
    this.fixedAssets.update((l) => l.filter((x) => x.id !== id));
  }

  async addExpectedIncome(
    row: Pick<ExpectedIncome, 'payer' | 'amount'> &
      Partial<Pick<ExpectedIncome, 'description' | 'expected_date' | 'notes'>>,
  ): Promise<void> {
    const b = this.requireBusiness();
    const [r] = await this.backend.insert('expected_income', [{ business_id: b.id, ...row }]);
    this.expectedIncome.update((l) =>
      [...l, r].sort((x, y) =>
        (x.expected_date ?? '9999').localeCompare(y.expected_date ?? '9999'),
      ),
    );
  }

  async updateExpectedIncome(
    id: string,
    patch: Partial<
      Pick<
        ExpectedIncome,
        'payer' | 'description' | 'amount' | 'expected_date' | 'status' | 'notes'
      >
    >,
  ): Promise<void> {
    const r = await this.backend.update('expected_income', id, patch);
    this.expectedIncome.update((l) => l.map((x) => (x.id === id ? r : x)));
  }

  async deleteExpectedIncome(id: string): Promise<void> {
    await this.backend.remove('expected_income', { id });
    this.expectedIncome.update((l) => l.filter((x) => x.id !== id));
  }

  private async updateOwnCategory(id: string, patch: Partial<Category>): Promise<void> {
    const row = await this.backend.update('categories', id, patch);
    this.categoryRows.update((l) => l.map((x) => (x.id === id ? row : x)));
  }

  /** The category's own file folder, if it has one. */
  private folderName(c: Category): string | null {
    const f = folderForCategory(c);
    return f.startsWith('Income/') || f.startsWith('Expenses/') ? f : null;
  }

  private async moveFolder(from: string, to: string): Promise<void> {
    const moving = this.files().filter(
      (f) => f.folder_path === from || f.folder_path.startsWith(from + '/'),
    );
    for (const f of moving)
      await this.updateFile(f.id, { folder_path: to + f.folder_path.slice(from.length) });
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

  // ------------------------------------------------------------ people with access

  /** Owner only: invites an email address to be an assistant. No email is sent. */
  async invitePerson(email: string): Promise<void> {
    const b = this.requireBusiness();
    const user = this.user();
    if (!user || !this.isOwner()) throw new Error('Only the owner can invite people');
    const [row] = await this.backend.insert('business_invites', [
      { business_id: b.id, email, role: 'assistant', invited_by: user.id },
    ]);
    this.invites.update((l) => [...l, row]);
  }

  async cancelInvite(id: string): Promise<void> {
    await this.backend.remove('business_invites', { id });
    this.invites.update((l) => l.filter((i) => i.id !== id));
  }

  /** The owner removes an assistant, or an assistant leaves. Their access ends at once. */
  async removeMember(id: string): Promise<void> {
    await this.backend.remove('business_members', { id });
    this.members.update((l) => l.filter((m) => m.id !== id));
  }

  /** Joins the business an invitation is for, then opens it. */
  async acceptInvite(id: string): Promise<void> {
    await this.backend.acceptInvite(id);
    await this.reload();
  }
}
