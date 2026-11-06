import { computed, inject, Injectable, signal } from '@angular/core';
import { AuthUser, BACKEND } from './backend';
import { Account, Business, Category, Profile } from './models';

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

  categoryName(id: string | null): string {
    return (id && this.categoryById().get(id)?.name) || 'Uncategorized';
  }

  accountLabel(id: string): string {
    const a = this.accounts().find((x) => x.id === id);
    return a ? a.name + (a.mask_last4 ? ' ••' + a.mask_last4 : '') : 'Unknown account';
  }
}
