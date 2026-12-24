import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Icon } from '../../layout/icon';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { longDate, money, shortDate, today } from '../../core/format';
import {
  latestReconciliation,
  openTransactions,
  parseBalance,
  reconcileProblem,
  summarize,
} from '../../core/reconcile';
import { Reconciliation } from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { Toast } from '../../shared/toast.service';

/**
 * Match one account against a bank statement: enter the statement date and ending balance,
 * tick what has cleared, and mark it reconciled when the difference is zero.
 */
@Component({
  selector: 'app-reconcile',
  imports: [FormsModule, Icon, RouterLink, PageHead],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div>
      <a class="btn ghost sm" [routerLink]="['/accounts', id()]"
        ><app-icon class="lead" name="back" />Back to the account</a
      >
    </div>
    @if (account(); as a) {
      <app-page-head
        [title]="'Reconcile ' + a.name"
        sub="Check your books against the bank statement, one statement at a time."
      />
      <div class="panel">
        <div class="panel-h"><h2>Your statement</h2></div>
        <div class="grid g-3" style="gap:12px;max-width:640px">
          <div class="field">
            <label for="rcDate">Statement end date</label>
            <input
              id="rcDate"
              type="date"
              [max]="todayIso"
              [ngModel]="date()"
              (ngModelChange)="setDate($event)"
            />
          </div>
          <div class="field">
            <label for="rcEnd">Ending balance</label>
            <input
              id="rcEnd"
              class="num"
              inputmode="decimal"
              placeholder="0.00"
              autocomplete="off"
              [ngModel]="ending()"
              (ngModelChange)="ending.set($event)"
            />
          </div>
        </div>
        <p class="sub" style="margin:8px 0 0;font-size:12px">
          Use the balance printed on the statement. For a credit card or loan, type what you owe as
          a negative number, like -250.00.
          @if (last(); as l) {
            This account is reconciled through {{ longDate(l.statement_date) }}.
          } @else {
            Your starting balance is {{ money(a.opening_balance) }}.
          }
        </p>
      </div>

      <div class="panel">
        <div class="panel-h">
          <h2>Tick what appears on the statement</h2>
          <div class="row">
            <button
              class="btn sm"
              type="button"
              (click)="tickAll()"
              [disabled]="!selectable().length"
            >
              Tick all
            </button>
            <button
              class="btn sm"
              type="button"
              (click)="ticked.set(empty)"
              [disabled]="!ticked().size"
            >
              Clear ticks
            </button>
          </div>
        </div>
        @if (rows().length) {
          <div class="tbl-wrap">
            <table>
              <thead>
                <tr>
                  <th style="width:40px"><span class="sr-only">Cleared</span></th>
                  <th>Date</th>
                  <th>Payee</th>
                  <th class="amt">Amount</th>
                </tr>
              </thead>
              <tbody>
                @for (t of rows(); track t.id) {
                  <tr>
                    <td>
                      <input
                        type="checkbox"
                        [id]="'rc' + t.id"
                        [disabled]="isLocked(t)"
                        [checked]="ticked().has(t.id)"
                        [attr.aria-label]="'Cleared: ' + (t.payee_name || t.description_raw)"
                        (change)="toggle(t.id)"
                      />
                    </td>
                    <td class="num">{{ shortDate(t.txn_date) }}</td>
                    <td class="desc">
                      {{ t.payee_name || t.description_raw }}
                      @if (isLocked(t)) {
                        <small>Closed month. Reopen it in Settings to reconcile this one.</small>
                      }
                    </td>
                    <td class="amt num" [class.pos]="t.amount > 0">{{ money(t.amount, true) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <div class="empty">Nothing is waiting to be reconciled up to this date.</div>
        }
      </div>

      <div class="panel" role="status" aria-live="polite">
        <dl class="kv">
          <dt>Statement ending balance</dt>
          <dd>{{ endingCents() === null ? '—' : money(endingCents()! / 100) }}</dd>
          <dt>Cleared balance in your books</dt>
          <dd>{{ money(summary().clearedCents / 100) }}</dd>
          <dt>Difference</dt>
          <dd>
            <b [style.color]="zero() ? 'var(--income)' : 'var(--warn)'">{{
              endingCents() === null ? '—' : money(summary().differenceCents / 100)
            }}</b>
          </dd>
        </dl>
        @if (problem(); as p) {
          <p class="sub" style="margin:8px 0 0">{{ p }}</p>
        } @else {
          <p class="sub" style="margin:8px 0 0;color:var(--income)">
            It matches. {{ ticked().size }} transaction{{ ticked().size === 1 ? '' : 's' }} will be
            marked reconciled.
          </p>
        }
        @if (error()) {
          <div class="err" role="alert" style="margin-top:8px">{{ error() }}</div>
        }
        <div style="margin-top:12px">
          <button
            class="btn primary"
            type="button"
            [disabled]="busy() || !!problem()"
            (click)="finish()"
          >
            Mark reconciled
          </button>
        </div>
      </div>

      @if (history().length) {
        <div class="panel">
          <div class="panel-h"><h2>Past reconciliations</h2></div>
          <div class="tbl-wrap">
            <table>
              <thead>
                <tr>
                  <th>Statement date</th>
                  <th class="amt">Ending balance</th>
                  <th class="amt">Cleared</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                @for (r of history(); track r.id) {
                  <tr>
                    <td>{{ longDate(r.statement_date) }}</td>
                    <td class="amt num">{{ money(r.statement_ending_balance) }}</td>
                    <td class="amt num">{{ r.cleared_count }}</td>
                    <td class="amt">
                      @if (r.undone_at) {
                        <span class="pill neutral">Undone</span>
                      } @else if (r.id === last()?.id) {
                        @if (confirmUndo() === r.id) {
                          <button
                            class="btn sm"
                            type="button"
                            [disabled]="busy()"
                            (click)="undo(r)"
                          >
                            Yes, undo it
                          </button>
                          <button
                            class="btn ghost sm"
                            type="button"
                            (click)="confirmUndo.set(null)"
                          >
                            Keep it
                          </button>
                        } @else {
                          <button class="btn sm" type="button" (click)="confirmUndo.set(r.id)">
                            Undo
                          </button>
                        }
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="sub" style="margin:8px 0 0;font-size:12px">
            Only the latest one can be undone. Undoing it makes its transactions editable again.
          </p>
        </div>
      }
    } @else {
      <div class="panel empty">This account doesn't exist.</div>
    }`,
})
export class Reconcile {
  /** Route parameter :id. */
  readonly id = input.required<string>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly longDate = longDate;
  protected readonly shortDate = shortDate;
  protected readonly todayIso = today();
  protected readonly empty: ReadonlySet<string> = new Set();

  protected readonly account = computed(() =>
    this.store.accounts().find((a) => a.id === this.id()),
  );
  protected readonly last = computed(() =>
    latestReconciliation(this.store.reconciliations(), this.id()),
  );
  protected readonly history = computed(() =>
    this.store
      .reconciliations()
      .filter((r) => r.account_id === this.id())
      .reverse(),
  );

  protected readonly date = signal(today());
  protected readonly ending = signal('');
  protected readonly ticked = signal<ReadonlySet<string>>(new Set());
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly confirmUndo = signal<string | null>(null);

  protected readonly rows = computed(() =>
    openTransactions(this.store.ledger(), this.id(), this.date()),
  );
  protected isLocked(t: { txn_date: string }): boolean {
    return this.store.isLocked(t);
  }
  protected readonly selectable = computed(() => this.rows().filter((t) => !this.isLocked(t)));
  protected readonly endingCents = computed(() => parseBalance(this.ending()));
  protected readonly summary = computed(() => {
    const a = this.account();
    return a
      ? summarize(
          a,
          this.store.ledger().filter((t) => t.account_id === a.id),
          this.ticked(),
          this.endingCents() ?? 0,
        )
      : { clearedCents: 0, differenceCents: 0 };
  });
  protected readonly zero = computed(
    () => this.endingCents() !== null && this.summary().differenceCents === 0,
  );
  protected readonly problem = computed(() =>
    reconcileProblem({
      statementDate: this.date(),
      endingCents: this.endingCents(),
      differenceCents: this.summary().differenceCents,
      lastStatementDate: this.last()?.statement_date ?? null,
      today: this.todayIso,
    }),
  );

  protected setDate(d: string): void {
    this.date.set(d);
    // Ticks that fall after a new, earlier date no longer apply.
    const ok = new Set(openTransactions(this.store.ledger(), this.id(), d).map((t) => t.id));
    this.ticked.update((s) => new Set([...s].filter((id) => ok.has(id))));
    this.error.set('');
  }

  protected toggle(txnId: string): void {
    this.ticked.update((s) => {
      const n = new Set(s);
      if (!n.delete(txnId)) n.add(txnId);
      return n;
    });
    this.error.set('');
  }

  protected tickAll(): void {
    this.ticked.set(new Set(this.selectable().map((t) => t.id)));
  }

  protected async finish(): Promise<void> {
    const cents = this.endingCents();
    if (cents === null || this.problem()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.reconcile(this.id(), this.date(), cents / 100, [...this.ticked()]);
      this.toast.show(`Reconciled through ${longDate(this.date())}`);
      this.ticked.set(new Set());
      this.ending.set('');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not reconcile');
    } finally {
      this.busy.set(false);
    }
  }

  protected async undo(rec: Reconciliation): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.undoReconciliation(rec);
      this.toast.show('Reconciliation undone');
      this.confirmUndo.set(null);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not undo');
    } finally {
      this.busy.set(false);
    }
  }
}
