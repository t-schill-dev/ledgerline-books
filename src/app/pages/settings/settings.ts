import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { BooksStore } from '../../core/books.store';
import { describeRule } from '../../core/categorize';
import { shortDate } from '../../core/format';
import { CategorizationRule } from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { RuleDialog } from '../../shared/rule-dialog';

@Component({
  selector: 'app-settings',
  imports: [PageHead, RuleDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings.html',
})
export class Settings {
  protected readonly store = inject(BooksStore);
  protected readonly describe = describeRule;
  protected readonly shortDate = shortDate;
  protected readonly editing = signal<CategorizationRule | 'new' | null>(null);
  protected readonly rules = computed(() =>
    [...this.store.rules()].sort((a, b) => b.created_at.localeCompare(a.created_at)),
  );
  protected readonly plCategories = computed(() =>
    this.store.activeCategories().filter((c) => c.kind !== 'non_pl'),
  );

  protected accountName(id: string | null): string {
    return id ? (this.store.accounts().find((a) => a.id === id)?.name ?? '') : '';
  }

  protected editRule(): CategorizationRule | null {
    const e = this.editing();
    return e === 'new' ? null : e;
  }
}
