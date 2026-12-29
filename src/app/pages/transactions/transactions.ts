import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { categoryGroup } from '../../core/categories';
import { downloadCsv } from '../../core/csv-export';
import { money, today } from '../../core/format';
import { postings } from '../../core/splits';
import { Icon } from '../../layout/icon';
import { PageHead } from '../../layout/page-head';
import { CategorySelect } from '../../shared/category-select';
import { ReimburseDialog } from '../../shared/reimburse-dialog';
import { ReimbursementImportDialog } from '../../shared/reimbursement-import-dialog';
import { AddTxnDialog } from '../../shared/add-txn-dialog';
import { ImportDialog } from '../../shared/import-dialog';
import { TxnDrawer } from '../../shared/txn-drawer';
import { TxnTable } from '../../shared/txn-table';
import { loadSampleData } from '../../data/sample-data';
import { Toast } from '../../shared/toast.service';

/** Transactions page: an Income and Expenses switch (route data "kind"), filters, export, delete and the detail drawer. */
@Component({
  selector: 'app-transactions',
  imports: [
    FormsModule,
    RouterLink,
    PageHead,
    TxnTable,
    TxnDrawer,
    AddTxnDialog,
    ImportDialog,
    CategorySelect,
    ReimburseDialog,
    ReimbursementImportDialog,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transactions.html',
})
export class Transactions {
  readonly kind = input<'income' | 'expense' | 'transfer' | 'recurring'>('expense');
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly q = signal('');
  protected readonly categoryFilter = signal('all');
  protected readonly accountFilter = signal('all');
  /** "?reimbursed=owed" opens the list on everything still owed, from any year. */
  readonly reimbursed = input<string>();
  protected readonly yearFilter = linkedSignal(() =>
    this.reimbursed() === 'owed' ? 'all' : String(new Date().getFullYear()),
  );
  protected readonly open = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly importing = signal(false);
  protected readonly showExcluded = signal(false);
  protected readonly reimbFilter = linkedSignal<'all' | 'owed' | 'paid'>(() =>
    this.reimbursed() === 'owed' ? 'owed' : 'all',
  );
  protected readonly linking = signal<string | null>(null);
  protected readonly importingReimb = signal(false);

  protected readonly title = computed(() =>
    this.kind() === 'income'
      ? 'Income'
      : this.kind() === 'transfer'
        ? 'Transfers'
        : this.kind() === 'recurring'
          ? 'Recurring'
          : 'Expenses',
  );
  /** The dialog opens on the current tab's type (Recurring opens on Expense); it can be changed there. */
  protected readonly addKind = computed<'income' | 'expense' | 'transfer'>(() => {
    const k = this.kind();
    return k === 'recurring' ? 'expense' : k;
  });

  /** True when the transaction's category is one that only moves money around. */
  private isTransfer(categoryId: string | null): boolean {
    const c = this.store.categoryById().get(categoryId ?? '');
    return !!c && categoryGroup(c) === 'transfer';
  }

  protected async exclude(id: string): Promise<void> {
    await this.store.excludeTransaction(id);
    this.toast.show('Excluded. Turn on "Show excluded" to restore it.');
  }

  protected async setRecurring(e: { id: string; value: boolean }): Promise<void> {
    await this.store.setRecurring(e.id, e.value);
    this.toast.show(e.value ? 'Marked as recurring' : 'No longer recurring');
  }

  protected async setOwnerPaid(e: { id: string; value: boolean }): Promise<void> {
    await this.store.setOwnerPaid([e.id], e.value);
  }

  protected async unreimburse(id: string): Promise<void> {
    await this.store.unlinkReimbursement(id);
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
        (this.kind() === 'recurring'
          ? !!t.is_recurring
          : this.kind() === 'transfer'
            ? this.isTransfer(t.category_id)
            : (this.kind() === 'income' ? t.amount > 0 : t.amount < 0) &&
              !this.isTransfer(t.category_id)) &&
        (this.reimbFilter() === 'all' ||
          (this.reimbFilter() === 'owed'
            ? !!t.owner_paid && !t.reimbursed_by
            : !!t.owner_paid && !!t.reimbursed_by)) &&
        (this.yearFilter() === 'all' || t.txn_date.startsWith(this.yearFilter())) &&
        (this.categoryFilter() === 'all' ||
          (t.is_split ? inSplit.has(t.id) : t.category_id === this.categoryFilter())) &&
        (this.accountFilter() === 'all' || t.account_id === this.accountFilter()) &&
        (!q || `${t.payee_name} ${t.description_raw} ${t.memo ?? ''}`.toLowerCase().includes(q)),
    );
  });
  protected readonly subtitle = computed(() => {
    const r = this.rows();
    if (this.kind() === 'recurring') {
      const moneyIn = r.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0);
      const moneyOut = r.filter((t) => t.amount < 0).reduce((s, t) => s - t.amount, 0);
      return `${r.length} recurring transaction${r.length === 1 ? '' : 's'} · money in ${money(moneyIn)} · money out ${money(moneyOut)} · also counted in Income and Expenses`;
    }
    if (this.kind() === 'transfer') {
      const moneyIn = r.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0);
      const moneyOut = r.filter((t) => t.amount < 0).reduce((s, t) => s - t.amount, 0);
      return `${r.length} transaction${r.length === 1 ? '' : 's'} · money in ${money(moneyIn)} · money out ${money(moneyOut)} · not part of profit`;
    }
    // Tax payments and charity are listed but are not income or expenses.
    const pl = postings(r, this.store.splits()).filter(
      (p) => this.store.categoryById().get(p.category_id ?? '')?.kind !== 'non_pl',
    );
    const label = this.kind() === 'income' ? 'business income' : 'business expenses';
    return `${r.length} transaction${r.length === 1 ? '' : 's'} · ${label} ${money(Math.abs(pl.reduce((s, p) => s + p.amount, 0)))}`;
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
        'Notes',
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
