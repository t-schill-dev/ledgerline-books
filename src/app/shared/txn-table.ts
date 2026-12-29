import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { BooksStore } from '../core/books.store';
import { money, shortDate } from '../core/format';
import { Transaction } from '../core/models';
import { Icon } from '../layout/icon';

type SortKey = 'date' | 'payee' | 'category' | 'account' | 'amount';

@Component({
  selector: 'app-txn-table',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:click)': 'menuFor.set(null)',
    '(window:scroll)': 'menuFor.set(null)',
    '(window:resize)': 'menuFor.set(null)',
  },
  template: `@if (rows().length) {
      <div class="tbl-wrap">
        <table>
          <thead>
            <tr>
              @if (selectable()) {
                <th class="sel-col">
                  <input
                    type="checkbox"
                    aria-label="Select all transactions in this list"
                    [checked]="allSelected()"
                    (change)="toggledAll.emit($any($event.target).checked)"
                  />
                </th>
              }
              @for (c of columns; track c.key) {
                <th
                  [class]="c.cls"
                  [attr.aria-sort]="
                    sortKey() === c.key && sortDir()
                      ? sortDir() === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : null
                  "
                >
                  <button class="sort-btn" type="button" (click)="sortBy(c.key)">
                    {{ c.label }}
                    <app-icon
                      [name]="
                        sortKey() === c.key && sortDir()
                          ? sortDir() === 'asc'
                            ? 'sort-asc'
                            : 'sort-desc'
                          : 'sort'
                      "
                    />
                  </button>
                </th>
              }
              @if (deletable()) {
                <th><span class="sr-only">More actions</span></th>
              }
            </tr>
          </thead>
          <tbody>
            @for (t of sorted(); track t.id) {
              <tr
                class="click"
                tabindex="0"
                (click)="opened.emit(t.id)"
                (keydown.enter)="opened.emit(t.id)"
              >
                @if (selectable()) {
                  <td class="sel-col" (click)="$event.stopPropagation()">
                    <input
                      type="checkbox"
                      [attr.aria-label]="'Select ' + (t.payee_name || t.description_raw)"
                      [checked]="selected().has(t.id)"
                      (change)="toggled.emit(t.id)"
                      (keydown.enter)="$event.stopPropagation()"
                    />
                  </td>
                }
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
                  {{ t.payee_name || t.description_raw }}
                  @if (t.is_recurring) {
                    <span class="pill info" role="img" aria-label="Recurring" title="Recurring"
                      ><app-icon name="repeat"
                    /></span>
                  }
                  @if (t.owner_paid) {
                    @if (t.reimbursed_by) {
                      <span class="pill ok"><app-icon name="check" />Reimbursed</span>
                    } @else {
                      <span class="pill warn"><app-icon name="clock" />Not reimbursed</span>
                    }
                  }
                  @if (t.memo) {
                    <span
                      class="note-flag"
                      role="img"
                      [attr.aria-label]="'Has notes: ' + t.memo"
                      [attr.title]="t.memo"
                      ><app-icon name="note"
                    /></span>
                  }
                  <small>{{ t.description_raw }}</small>
                </td>
                <td class="hide-sm">
                  @if (t.review_status === 'needs_review') {
                    <span class="pill warn"><app-icon name="alert" />Needs review</span>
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
                  <td class="row-menu-cell">
                    <button
                      class="btn ghost sm"
                      type="button"
                      aria-haspopup="menu"
                      [attr.aria-expanded]="menuFor() === t.id"
                      [attr.aria-label]="'More actions for ' + (t.payee_name || t.description_raw)"
                      (click)="$event.stopPropagation(); toggle(t.id, $event)"
                      (keydown.enter)="$event.stopPropagation()"
                      (keydown.escape)="menuFor.set(null)"
                    >
                      …
                    </button>
                    @if (menuFor() === t.id) {
                      <div
                        class="row-menu"
                        role="menu"
                        [style.top.px]="menuPos().top"
                        [style.bottom.px]="menuPos().bottom"
                        [style.right.px]="menuPos().right"
                      >
                        @if (excludedView()) {
                          <button
                            class="btn ghost sm"
                            type="button"
                            role="menuitem"
                            (click)="
                              $event.stopPropagation(); menuFor.set(null); restored.emit(t.id)
                            "
                          >
                            Restore
                          </button>
                        } @else {
                          @if (t.review_status === 'reviewed') {
                            <button
                              class="btn ghost sm"
                              type="button"
                              role="menuitem"
                              [disabled]="store.isLocked(t)"
                              title="Put it back in the Review queue"
                              (click)="
                                $event.stopPropagation(); menuFor.set(null); sentToReview.emit(t.id)
                              "
                            >
                              Send to review
                            </button>
                          }
                          <button
                            class="btn ghost sm"
                            type="button"
                            role="menuitem"
                            title="A regular charge or deposit, such as a subscription or rent"
                            (click)="
                              $event.stopPropagation();
                              menuFor.set(null);
                              recurringChanged.emit({ id: t.id, value: !t.is_recurring })
                            "
                          >
                            {{ t.is_recurring ? 'Not recurring' : 'Mark as recurring' }}
                          </button>
                          @if (t.amount < 0) {
                            <button
                              class="btn ghost sm"
                              type="button"
                              role="menuitem"
                              title="Paid from a personal account or card; the business owes it back"
                              (click)="
                                $event.stopPropagation();
                                menuFor.set(null);
                                ownerPaidChanged.emit({ id: t.id, value: !t.owner_paid })
                              "
                            >
                              {{ t.owner_paid ? 'Not paid personally' : 'Mark as paid personally' }}
                            </button>
                          }
                          @if (t.owner_paid && t.reimbursed_by) {
                            <button
                              class="btn ghost sm"
                              type="button"
                              role="menuitem"
                              (click)="
                                $event.stopPropagation(); menuFor.set(null); unreimbursed.emit(t.id)
                              "
                            >
                              Mark as not reimbursed
                            </button>
                          }
                          @if (t.amount < 0 && !t.owner_paid) {
                            <button
                              class="btn ghost sm"
                              type="button"
                              role="menuitem"
                              title="This transaction repaid personally paid expenses"
                              (click)="
                                $event.stopPropagation();
                                menuFor.set(null);
                                linkRepayment.emit(t.id)
                              "
                            >
                              Link reimbursed expenses
                            </button>
                          }
                          <button
                            class="btn ghost sm"
                            type="button"
                            role="menuitem"
                            [disabled]="store.isLocked(t) || t.status === 'reconciled'"
                            [attr.title]="
                              store.isLocked(t)
                                ? 'This month is closed. Reopen it to exclude this.'
                                : t.status === 'reconciled'
                                  ? 'Reconciled. Undo the reconciliation to exclude this.'
                                  : 'Hide it from lists and totals. You can restore it later.'
                            "
                            (click)="
                              $event.stopPropagation(); menuFor.set(null); excluded.emit(t.id)
                            "
                          >
                            Exclude
                          </button>
                        }
                        <button
                          class="btn ghost sm"
                          type="button"
                          role="menuitem"
                          style="color:var(--expense)"
                          [disabled]="store.isLocked(t) || t.status === 'reconciled'"
                          [attr.title]="
                            store.isLocked(t)
                              ? 'This month is closed. Reopen it to delete this.'
                              : t.status === 'reconciled'
                                ? 'Reconciled. Undo the reconciliation to delete this.'
                                : null
                          "
                          (click)="$event.stopPropagation(); menuFor.set(null); deleted.emit(t.id)"
                        >
                          Delete
                        </button>
                      </div>
                    }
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
  /** Shows a "…" menu on each row (Exclude or Delete, or Restore); the page does the deleting. */
  readonly deletable = input(false);
  readonly deleted = output<string>();
  /** Checkboxes on the left for bulk edit; the page owns the selection. */
  readonly selectable = input(false);
  readonly selected = input<ReadonlySet<string>>(new Set());
  readonly toggled = output<string>();
  readonly toggledAll = output<boolean>();
  readonly excluded = output<string>();
  readonly sentToReview = output<string>();
  readonly restored = output<string>();
  readonly recurringChanged = output<{ id: string; value: boolean }>();
  readonly ownerPaidChanged = output<{ id: string; value: boolean }>();
  readonly unreimbursed = output<string>();
  /** Opens the dialog that links personally paid expenses to this repayment. */
  readonly linkRepayment = output<string>();
  /** True when the list shows excluded transactions (menu offers Restore instead of Exclude). */
  readonly excludedView = input(false);
  protected readonly store = inject(BooksStore);
  protected readonly menuFor = signal<string | null>(null);
  protected readonly columns: { key: SortKey; label: string; cls: string }[] = [
    { key: 'date', label: 'Date', cls: '' },
    { key: 'payee', label: 'Payee', cls: '' },
    { key: 'category', label: 'Category', cls: 'hide-sm' },
    { key: 'account', label: 'Account', cls: 'hide-sm' },
    { key: 'amount', label: 'Amount', cls: 'amt' },
  ];
  protected readonly sortKey = signal<SortKey>('date');
  protected readonly sortDir = signal<'asc' | 'desc' | null>(null);
  protected readonly sorted = computed(() => {
    const dir = this.sortDir();
    const rows = this.rows();
    if (!dir) return rows;
    const key = this.sortKey();
    const val = (t: Transaction): string | number => {
      switch (key) {
        case 'date':
          return t.txn_date;
        case 'payee':
          return (t.payee_name || t.description_raw || '').toLowerCase();
        case 'category':
          return t.is_split ? 'split' : this.store.categoryName(t.category_id).toLowerCase();
        case 'account':
          return this.store.accountLabel(t.account_id).toLowerCase();
        default:
          return t.amount;
      }
    };
    const sign = dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sign;
    });
  });
  protected readonly allSelected = computed(
    () => this.rows().length > 0 && this.rows().every((t) => this.selected().has(t.id)),
  );
  /** Click a heading: ascending, then descending, then back to the default order. */
  protected sortBy(key: SortKey): void {
    if (this.sortKey() !== key || !this.sortDir()) {
      this.sortKey.set(key);
      this.sortDir.set('asc');
    } else if (this.sortDir() === 'asc') this.sortDir.set('desc');
    else this.sortDir.set(null);
  }
  /**
   * The menu is placed against the window, so the table's scroll box cannot cut it off. Near the
   * bottom of the screen it opens upwards.
   */
  protected readonly menuPos = signal<{ top: number | null; bottom: number | null; right: number }>(
    {
      top: 0,
      bottom: null,
      right: 0,
    },
  );

  protected toggle(id: string, e: Event): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const up = window.innerHeight - r.bottom < 280 && r.top > window.innerHeight - r.bottom;
    this.menuPos.set({
      top: up ? null : r.bottom,
      bottom: up ? window.innerHeight - r.top : null,
      right: document.documentElement.clientWidth - r.right,
    });
    this.menuFor.update((m) => (m === id ? null : id));
  }
  protected readonly money = money;
  protected readonly shortDate = shortDate;
}
