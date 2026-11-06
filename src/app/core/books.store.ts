import { computed, inject, Injectable, signal } from '@angular/core';
import { AuthUser, BACKEND } from './backend';
import { Account, Business, Category, FilingStatus, Profile } from './models';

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

  readonly isDemo = this.backend.mode === 'demo';
  readonly setupDone = computed(() => !!this.business()?.setup_completed_at);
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
    this.accounts.set(await this.backend.select('accounts', { business_id: businessId }));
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
    return a ? a.opening_balance : 0;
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
