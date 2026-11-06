import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { BooksStore } from '../../core/books.store';
import { money, shortDate } from '../../core/format';
import { Transaction } from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { CategorySelect } from '../../shared/category-select';
import { RuleDialog } from '../../shared/rule-dialog';
import { Toast } from '../../shared/toast.service';
import { TxnDrawer } from '../../shared/txn-drawer';

/** New transactions with their suggested category, waiting for the owner to accept. */
@Component({
  selector: 'app-review',
  imports: [PageHead, CategorySelect, RuleDialog, TxnDrawer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './review.html',
})
export class Review {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly shortDate = shortDate;
  /** Category picks made on this page before accepting, by transaction id. */
  protected readonly picks = signal<Record<string, string | null>>({});
  protected readonly ruleFor = signal<Transaction | null>(null);
  protected readonly open = signal<string | null>(null);
  protected readonly items = this.store.reviewQueue;
  protected readonly count = computed(() => this.items().length);

  protected pick(t: Transaction): string | null {
    return this.picks()[t.id] ?? t.suggested_category_id;
  }

  protected setPick(t: Transaction, id: string | null): void {
    this.picks.update((p) => ({ ...p, [t.id]: id }));
  }

  protected sourceLabel(t: Transaction): string {
    if (this.picks()[t.id]) return 'Chosen by you';
    return t.suggestion_source === 'rule'
      ? 'From your rule'
      : t.suggestion_source === 'past_match'
        ? 'From past transactions'
        : 'No suggestion yet';
  }

  protected async accept(t: Transaction): Promise<void> {
    const id = this.pick(t);
    if (!id) return this.toast.show('Choose a category first');
    await this.store.accept(t, id);
    this.toast.show(`Filed as ${this.store.categoryName(id)}`);
  }

  protected async acceptAll(): Promise<void> {
    const ready = this.items().filter((t) => this.pick(t));
    for (const t of ready) await this.store.accept(t, this.pick(t));
    const left = this.count();
    this.toast.show(`Accepted ${ready.length}${left ? ` · ${left} still need a category` : ''}`);
  }
}
