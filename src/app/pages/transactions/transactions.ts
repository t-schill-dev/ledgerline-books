import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { downloadCsv } from '../../core/csv-export';
import { money, today } from '../../core/format';
import { postings } from '../../core/splits';
import { PageHead } from '../../layout/page-head';
import { AddTxnDialog } from '../../shared/add-txn-dialog';
import { ImportDialog } from '../../shared/import-dialog';
import { TxnDrawer } from '../../shared/txn-drawer';
import { TxnTable } from '../../shared/txn-table';
import { loadSampleData } from '../../data/sample-data';
import { Toast } from '../../shared/toast.service';

/** Transactions page: an Income and Expenses switch (route data "kind"), filters, export, delete and the detail drawer. */
@Component({
  selector: 'app-transactions',
  imports: [FormsModule, RouterLink, PageHead, TxnTable, TxnDrawer, AddTxnDialog, ImportDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transactions.html',
})
export class Transactions {
  readonly kind = input<'income' | 'expense' | 'transfer'>('expense');
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly q = signal('');
  protected readonly categoryFilter = signal('all');
  protected readonly accountFilter = signal('all');
  protected readonly yearFilter = signal(String(new Date().getFullYear()));
  protected readonly open = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly importing = signal(false);
  protected readonly showExcluded = signal(false);

  protected readonly title = computed(() =>
    this.kind() === 'income' ? 'Income' : this.kind() === 'transfer' ? 'Transfers' : 'Expenses',
  );
  /** Add dialog kind; transfers come from imports and Review, so that tab has no Add button. */
  protected readonly addKind = computed<'income' | 'expense'>(() =>
    this.kind() === 'income' ? 'income' : 'expense',
  );

  protected async exclude(id: string): Promise<void> {
    await this.store.excludeTransaction(id);
    this.toast.show('Excluded. Turn on "Show excluded" to restore it.');
  }

  protected async sendToReview(id: string): Promise<void> {
    await this.store.sendToReview(id);
    this.toast.show('Sent to Review');
  }

  protected async restore(id: string): Promise<void> {
    await this.store.restoreTransaction(id);
    this.toast.show('Restored');
  }

  protected async remove(id: string): Promise<void> {
    const t = this.store.ledger().find((x) => x.id === id);
    const name = t?.payee_name || t?.description_raw || 'this transaction';
    if (!confirm(`Delete ${name}? You can't undo this from the list.`)) return;
    await this.store.deleteTransaction(id);
    this.toast.show('Transaction deleted');
  }
  protected readonly years = computed(() =>
    [...new Set(this.store.ledger().map((t) => t.txn_date.slice(0, 4)))].sort().reverse(),
  );
  protected readonly categories = computed(() =>
    this.store
      .activeCategories()
      .filter((c) =>
        this.kind() === 'transfer'
          ? c.kind === 'non_pl'
          : this.kind() === 'income'
            ? c.kind === 'income'
            : c.kind === 'expense' || c.kind === 'cogs',
      ),
  );
  /** Ids of split transactions that have a line in the chosen category. */
  private readonly splitMatches = computed(() => {
    const cat = this.categoryFilter();
    return new Set(
      this.store
        .splits()
        .filter((l) => l.category_id === cat)
        .map((l) => l.transaction_id),
    );
  });
  protected readonly rows = computed(() => {
    const q = this.q().toLowerCase();
    const inSplit = this.splitMatches();
    return (this.showExcluded() ? this.store.excludedTxns() : this.store.ledger()).filter(
      (t) =>
        this.inTab(t) &&
        (this.yearFilter() === 'all' || t.txn_date.startsWith(this.yearFilter())) &&
        (this.categoryFilter() === 'all' ||
          (t.is_split ? inSplit.has(t.id) : t.category_id === this.categoryFilter())) &&
        (this.accountFilter() === 'all' || t.account_id === this.accountFilter()) &&
        (!q || `${t.payee_name} ${t.description_raw} ${t.memo ?? ''}`.toLowerCase().includes(q)),
    );
  });
  /** Transfers, owner draws and tax payments (not part of profit) get their own tab, in or out. */
  private inTab(t: { amount: number; category_id: string | null }): boolean {
    const notPl = this.store.categoryById().get(t.category_id ?? '')?.kind === 'non_pl';
    if (this.kind() === 'transfer') return notPl;
    if (notPl) return false;
    return this.kind() === 'income' ? t.amount > 0 : t.amount < 0;
  }
  protected readonly subtitle = computed(() => {
    const r = this.rows();
    // Transfers, owner draws and tax payments are listed but are not income or expenses.
    const pl = postings(r, this.store.splits()).filter(
      (p) => this.store.categoryById().get(p.category_id ?? '')?.kind !== 'non_pl',
    );
    const count = `${r.length} transaction${r.length === 1 ? '' : 's'}`;
    if (this.kind() === 'transfer') return `${count} · not part of profit`;
    const label = this.kind() === 'income' ? 'business income' : 'business expenses';
    return `${count} · ${label} ${money(Math.abs(pl.reduce((s, p) => s + p.amount, 0)))}`;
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
        'Split',
      ],
      postings(this.rows(), this.store.splits()).map((p) => {
        const t = p.txn;
        const c = this.store.categoryById().get(p.category_id ?? '');
        return [
          t.txn_date,
          t.payee_name,
          t.description_raw,
          c?.name ?? '',
          c?.schedule_c_line ?? '',
          this.store.accountLabel(t.account_id),
          p.amount,
          p.business_use_pct,
          p.memo,
          t.review_status === 'reviewed' ? 'Reviewed' : 'Needs review',
          t.is_split ? 'Split line' : '',
        ];
      }),
    );
  }

  protected async loadSample(): Promise<void> {
    const n = await loadSampleData(this.store);
    this.toast.show(`Added ${n} sample transactions`);
  }
}
