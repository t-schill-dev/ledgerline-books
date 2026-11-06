import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { longDate, money } from '../../core/format';
import { Account } from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { AccountForm, accountTypeLabel } from '../../shared/account-form';
import { ImportDialog } from '../../shared/import-dialog';
import { Modal } from '../../shared/modal';
import { Toast } from '../../shared/toast.service';
import { TxnDrawer } from '../../shared/txn-drawer';
import { TxnTable } from '../../shared/txn-table';

@Component({
  selector: 'app-account-detail',
  imports: [RouterLink, PageHead, AccountForm, Modal, TxnTable, TxnDrawer, ImportDialog],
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
      a.source === 'upload' ? 'CSV import' : 'Bank feed',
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
}
