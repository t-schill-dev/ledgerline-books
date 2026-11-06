import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { downloadCsv } from '../../core/csv-export';
import { money, today } from '../../core/format';
import { PageHead } from '../../layout/page-head';
import { AddTxnDialog } from '../../shared/add-txn-dialog';
import { ImportDialog } from '../../shared/import-dialog';
import { TxnDrawer } from '../../shared/txn-drawer';
import { TxnTable } from '../../shared/txn-table';
import { loadSampleData } from '../../data/sample-data';
import { Toast } from '../../shared/toast.service';

/** Income or Expenses list (route data "kind"), with filters, export and the detail drawer. */
@Component({
  selector: 'app-transactions',
  imports: [FormsModule, PageHead, TxnTable, TxnDrawer, AddTxnDialog, ImportDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transactions.html',
})
export class Transactions {
  readonly kind = input<'income' | 'expense'>('expense');
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly q = signal('');
  protected readonly categoryFilter = signal('all');
  protected readonly accountFilter = signal('all');
  protected readonly yearFilter = signal(String(new Date().getFullYear()));
  protected readonly open = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly importing = signal(false);

  protected readonly title = computed(() => (this.kind() === 'income' ? 'Income' : 'Expenses'));
  protected readonly years = computed(() =>
    [...new Set(this.store.ledger().map((t) => t.txn_date.slice(0, 4)))].sort().reverse(),
  );
  protected readonly categories = computed(() =>
    this.store
      .activeCategories()
      .filter(
        (c) =>
          c.kind === 'non_pl' ||
          (this.kind() === 'income'
            ? c.kind === 'income'
            : c.kind === 'expense' || c.kind === 'cogs'),
      ),
  );
  protected readonly rows = computed(() => {
    const q = this.q().toLowerCase();
    return this.store
      .ledger()
      .filter(
        (t) =>
          (this.kind() === 'income' ? t.amount > 0 : t.amount < 0) &&
          (this.yearFilter() === 'all' || t.txn_date.startsWith(this.yearFilter())) &&
          (this.categoryFilter() === 'all' || t.category_id === this.categoryFilter()) &&
          (this.accountFilter() === 'all' || t.account_id === this.accountFilter()) &&
          (!q || `${t.payee_name} ${t.description_raw} ${t.memo ?? ''}`.toLowerCase().includes(q)),
      );
  });
  protected readonly subtitle = computed(() => {
    const r = this.rows();
    // Transfers, owner draws and tax payments are listed but are not income or expenses.
    const pl = r.filter(
      (t) => this.store.categoryById().get(t.category_id ?? '')?.kind !== 'non_pl',
    );
    const label = this.kind() === 'income' ? 'business income' : 'business expenses';
    return `${r.length} transaction${r.length === 1 ? '' : 's'} · ${label} ${money(Math.abs(pl.reduce((s, t) => s + t.amount, 0)))}`;
  });

  protected export(): void {
    downloadCsv(
      `${this.title().toLowerCase()}-${today()}.csv`,
      [
        'Date',
        'Payee',
        'Description',
        'Category',
        'Tax line',
        'Account',
        'Amount',
        'Business use %',
        'Memo',
        'Status',
      ],
      this.rows().map((t) => {
        const c = this.store.categoryById().get(t.category_id ?? '');
        return [
          t.txn_date,
          t.payee_name,
          t.description_raw,
          c?.name ?? '',
          c?.schedule_c_line ?? '',
          this.store.accountLabel(t.account_id),
          t.amount,
          t.business_use_pct,
          t.memo,
          t.review_status === 'reviewed' ? 'Reviewed' : 'Needs review',
        ];
      }),
    );
  }

  protected async loadSample(): Promise<void> {
    const n = await loadSampleData(this.store);
    this.toast.show(`Added ${n} sample transactions`);
  }
}
