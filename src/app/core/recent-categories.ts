import { computed, inject, Injectable, signal } from '@angular/core';
import { BooksStore } from './books.store';

export const MAX_RECENT_CATEGORIES = 5;

/** Puts a category first in the list, drops repeats, and keeps the newest few. */
export function pushRecent(
  list: readonly string[],
  id: string,
  max = MAX_RECENT_CATEGORIES,
): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}

/**
 * The categories the owner picked most recently while working through Review, newest first.
 * Kept on this device per business, so each browser has its own short list.
 */
@Injectable({ providedIn: 'root' })
export class RecentCategories {
  private readonly store = inject(BooksStore);
  private readonly key = computed(
    () => `ledgerline.recent-categories.${this.store.business()?.id ?? 'none'}`,
  );
  private readonly edits = signal<{ key: string; ids: string[] } | null>(null);

  /** Newest first, at most five. */
  readonly ids = computed<string[]>(() => {
    const e = this.edits();
    return e && e.key === this.key() ? e.ids : this.load();
  });

  add(id: string): void {
    const ids = pushRecent(this.ids(), id);
    this.edits.set({ key: this.key(), ids });
    try {
      this.storage().setItem(this.key(), JSON.stringify(ids));
    } catch {
      // Storage can be blocked; the list still works for this visit.
    }
  }

  private storage(): Storage {
    return this.store.isDemo ? sessionStorage : localStorage;
  }

  private load(): string[] {
    try {
      const raw = this.storage().getItem(this.key());
      const v = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(v)
        ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT_CATEGORIES)
        : [];
    } catch {
      return [];
    }
  }
}
