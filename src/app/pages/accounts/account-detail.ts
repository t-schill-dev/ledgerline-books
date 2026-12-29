import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { longDate, money } from '../../core/format';
import { Account } from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { AccountForm, accountTypeLabel } from '../../shared/account-form';
import { ImportDialog } from '../../shared/import-dialog';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Modal } from '../../shared/modal';
import { Toast } from '../../shared/toast.service';
import { TxnDrawer } from '../../shared/txn-drawer';
import { Icon } from '../../layout/icon';
import { TxnTable } from '../../shared/txn-table';

@Component({
  selector: 'app-account-detail',
  imports: [
    RouterLink,
    FormsModule,
    PageHead,
    AccountForm,
    Modal,
    TxnTable,
    TxnDrawer,
    ImportDialog,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './account-detail.html',
})
export class AccountDetail {
  /** Route parameter :id. */
  readonly id = input.required<string>();
  protected readonly importing = signal(false);
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly account = computed(() =>
    this.store.accounts().find((a) => a.id === this.id()),
  );
  protected readonly editing = signal(false);
  protected readonly deleting = signal(false);
  protected readonly deleteMode = signal<'keep' | 'delete'>('keep');
  protected readonly deleteSure = signal(false);
  protected readonly deleteError = signal('');
  protected readonly deleteBusy = signal(false);
  protected readonly merging = signal(false);
  protected readonly mergeInto = signal<string | null>(null);
  protected readonly mergeError = signal('');
  protected readonly mergeBusy = signal(false);
  private readonly router = inject(Router);
  /** Bank-feed accounts this one could be merged into. Only a CSV or manual account can be. */
  protected readonly mergeTargets = computed(() => {
    const a = this.account();
    if (!this.store.isOwner() || !a || a.bank_connection_id) return [];
    return this.store.accounts().filter((x) => x.id !== a.id && !!x.bank_connection_id);
  });
  protected readonly open = signal<string | null>(null);
  protected readonly rows = computed(() =>
    this.store.ledger().filter((t) => t.account_id === this.id()),
  );
  protected readonly money = money;
  protected readonly longDate = longDate;
  protected readonly typeLabel = accountTypeLabel;

  protected readonly subtitle = computed(() => {
    const a = this.account();
    if (!a) return '';
    return [
      a.institution_name,
      accountTypeLabel(a.type),
      a.source === 'upload' ? 'CSV import' : a.source === 'manual' ? 'Manual' : 'Bank feed',
    ]
      .filter(Boolean)
      .join(' · ');
  });

  protected async save(patch: Partial<Account>): Promise<void> {
    await this.store.updateAccount(this.id(), patch);
    this.editing.set(false);
    this.toast.show('Account saved');
  }

  protected async toggleActive(a: Account): Promise<void> {
    await this.store.updateAccount(a.id, { is_active: !a.is_active });
    this.toast.show(a.is_active ? `${a.name} marked as closed` : `${a.name} reopened`);
  }

  protected openDelete(): void {
    this.deleteMode.set('keep');
    this.deleteSure.set(false);
    this.deleteError.set('');
    this.deleting.set(true);
  }

  protected async remove(a: Account): Promise<void> {
    this.deleteBusy.set(true);
    this.deleteError.set('');
    try {
      const mode = this.deleteMode();
      const n = await this.store.deleteAccount(a.id, mode);
      this.deleting.set(false);
      this.toast.show(
        n === 0
          ? `${a.name} deleted`
          : mode === 'keep'
            ? `${a.name} deleted. ${n} transactions moved to "No account (to sort)"`
            : `${a.name} deleted with its ${n} transactions`,
      );
      await this.router.navigate(['/accounts']);
    } catch (e) {
      this.deleteError.set(e instanceof Error ? e.message : 'Could not delete the account');
    } finally {
      this.deleteBusy.set(false);
    }
  }

  protected async merge(a: Account): Promise<void> {
    const into = this.mergeInto();
    if (!into) return this.mergeError.set('Choose the bank account to merge into.');
    this.mergeBusy.set(true);
    this.mergeError.set('');
    try {
      const r = await this.store.mergeAccounts(a.id, into);
      this.merging.set(false);
      this.toast.show(
        r.duplicates_removed
          ? `Merged. ${r.duplicates_removed} duplicate${r.duplicates_removed > 1 ? 's' : ''} removed`
          : 'Merged',
      );
      await this.router.navigate(['/accounts', into]);
    } catch (e) {
      this.mergeError.set(e instanceof Error ? e.message : 'Could not merge the accounts');
    } finally {
      this.mergeBusy.set(false);
    }
  }
}
