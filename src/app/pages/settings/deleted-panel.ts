import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { BooksStore } from '../../core/books.store';
import { money, shortDate } from '../../core/format';
import { Toast } from '../../shared/toast.service';

/** Settings → Deleted transactions: bring one back, or erase it for good (owner only). */
@Component({
  selector: 'app-deleted-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <h2>Deleted transactions</h2>
    </div>
    <p class="sub" style="margin:0 0 12px">
      Deleting a transaction only hides it, because books are kept for 7 years. Restore puts it
      back. Delete forever erases it and cannot be undone.
    </p>
    @if (store.deletedTxns().length) {
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Payee</th>
              <th class="hide-sm">Account</th>
              <th class="amt">Amount</th>
              <th><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (t of store.deletedTxns(); track t.id) {
              <tr>
                <td class="num">{{ shortDate(t.txn_date) }}</td>
                <td class="desc">
                  {{ t.payee_name || t.description_raw }}<small>{{ t.description_raw }}</small>
                </td>
                <td class="hide-sm">{{ store.accountLabel(t.account_id) }}</td>
                <td class="num amt">{{ money(t.amount, true) }}</td>
                <td>
                  <div class="row" style="gap: 6px; justify-content: flex-end">
                    <button
                      class="btn sm"
                      type="button"
                      [disabled]="store.isLocked(t)"
                      (click)="restore(t.id)"
                    >
                      Restore
                    </button>
                    @if (store.isOwner()) {
                      <button
                        class="btn sm"
                        type="button"
                        style="color: var(--expense)"
                        [disabled]="store.isLocked(t) || t.status === 'reconciled'"
                        [attr.title]="
                          store.isLocked(t)
                            ? 'This month is closed. Reopen it to erase this.'
                            : t.status === 'reconciled'
                              ? 'Reconciled. Undo the reconciliation first.'
                              : 'Erase it for good. This cannot be undone.'
                        "
                        (click)="erase(t.id)"
                      >
                        Delete forever
                      </button>
                    }
                  </div>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @else {
      <p class="empty">Nothing deleted.</p>
    }`,
})
export class DeletedPanel {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly shortDate = shortDate;

  protected async restore(id: string): Promise<void> {
    try {
      await this.store.restoreDeleted(id);
      this.toast.show('Restored. It is back in Transactions.');
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Could not restore it');
    }
  }

  protected async erase(id: string): Promise<void> {
    const t = this.store.transactions().find((x) => x.id === id);
    const name = t?.payee_name || t?.description_raw || 'this transaction';
    if (!confirm(`Delete ${name} forever? This cannot be undone.`)) return;
    try {
      await this.store.deleteForever(id);
      this.toast.show('Deleted forever');
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Could not delete it');
    }
  }
}
