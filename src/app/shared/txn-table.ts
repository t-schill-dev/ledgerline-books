import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { BooksStore } from '../core/books.store';
import { money, shortDate } from '../core/format';
import { Transaction } from '../core/models';
import { Icon } from '../layout/icon';

@Component({
  selector: 'app-txn-table',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (rows().length) {
      <div class="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Payee</th>
              <th class="hide-sm">Category</th>
              <th class="hide-sm">Account</th>
              <th class="amt">Amount</th>
              @if (deletable()) {
                <th><span class="sr-only">Delete</span></th>
              }
            </tr>
          </thead>
          <tbody>
            @for (t of rows(); track t.id) {
              <tr
                class="click"
                tabindex="0"
                (click)="opened.emit(t.id)"
                (keydown.enter)="opened.emit(t.id)"
              >
                <td class="num">
                  {{ shortDate(t.txn_date) }}
                  @if (t.status === 'reconciled') {
                    <span class="pill ok" title="Matched to a bank statement">Reconciled</span>
                  }
                  @if (store.isLocked(t)) {
                    <span
                      class="lock"
                      role="img"
                      aria-label="Locked: this month is closed"
                      title="This month is closed, so this transaction is locked"
                      ><app-icon name="lock"
                    /></span>
                  }
                </td>
                <td class="desc">
                  {{ t.payee_name || t.description_raw }}<small>{{ t.description_raw }}</small>
                </td>
                <td class="hide-sm">
                  @if (t.review_status === 'needs_review') {
                    <span class="pill warn">Needs review</span>
                  } @else if (t.is_split) {
                    <span class="pill info"
                      >Split · {{ store.splitsFor(t.id).length }} categories</span
                    >
                  } @else {
                    {{ store.categoryName(t.category_id) }}
                    @if (t.business_use_pct < 100) {
                      <span class="pill neutral">{{ t.business_use_pct }}% business</span>
                    }
                  }
                </td>
                <td class="hide-sm">{{ store.accountLabel(t.account_id) }}</td>
                <td class="amt num" [class.pos]="t.amount > 0">{{ money(t.amount, true) }}</td>
                @if (deletable()) {
                  <td>
                    <button
                      class="btn ghost sm"
                      type="button"
                      style="color:var(--expense)"
                      [disabled]="store.isLocked(t) || t.status === 'reconciled'"
                      [attr.title]="
                        store.isLocked(t)
                          ? 'This month is closed. Reopen it to delete this.'
                          : t.status === 'reconciled'
                            ? 'Reconciled. Undo the reconciliation to delete this.'
                            : null
                      "
                      [attr.aria-label]="'Delete ' + (t.payee_name || t.description_raw)"
                      (click)="$event.stopPropagation(); deleted.emit(t.id)"
                      (keydown.enter)="$event.stopPropagation()"
                    >
                      Delete
                    </button>
                  </td>
                }
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @else {
      <div class="empty">{{ emptyText() }}</div>
    }`,
})
export class TxnTable {
  readonly rows = input.required<Transaction[]>();
  readonly emptyText = input('No transactions match these filters.');
  readonly opened = output<string>();
  /** Shows a Delete button on each row; the page does the deleting. */
  readonly deletable = input(false);
  readonly deleted = output<string>();
  protected readonly store = inject(BooksStore);
  protected readonly money = money;
  protected readonly shortDate = shortDate;
}
