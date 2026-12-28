import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { money, money0, shortDate } from '../../core/format';
import { ExpectedIncome } from '../../core/models';
import { TaxPlan } from '../../core/tax-plan';
import { Toast } from '../../shared/toast.service';

/**
 * Income that is agreed but not paid yet. It never changes the books; it only shows what the tax
 * estimate would be if all of it arrives. When a payment lands, import it as usual and mark the
 * entry received.
 */
@Component({
  selector: 'app-pending-income-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="panel">
    <div class="panel-h">
      <h2>Pending income</h2>
      <span class="pill neutral">Not counted until paid</span>
    </div>
    <p class="sub" style="margin-top: 0">
      Money a client has agreed to pay but has not paid yet. It is not income in your books until it
      arrives, so profit and your quarterly payments stay based on what you have received. When a
      payment arrives, import it as usual and mark the entry received.
    </p>
    @if (plan().pendingIncome().length) {
      <div class="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>From</th>
              <th>For</th>
              <th>Expected</th>
              <th class="amt">Amount</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            @for (e of plan().pendingIncome(); track e.id) {
              <tr>
                <td>{{ e.payer }}</td>
                <td>{{ e.description }}</td>
                <td>
                  {{ e.expected_date ? shortDate(e.expected_date) : 'No date' }}
                  @if (overdue(e)) {
                    <span class="pill warn">Overdue</span>
                  }
                </td>
                <td class="amt num">{{ money(e.amount) }}</td>
                <td class="amt">
                  <button
                    class="btn ghost sm"
                    type="button"
                    [attr.aria-label]="'Mark ' + e.payer + ' received'"
                    (click)="received(e)"
                  >
                    Mark received
                  </button>
                  <button
                    class="btn ghost sm"
                    type="button"
                    [attr.aria-label]="'Remove ' + e.payer"
                    (click)="remove(e)"
                  >
                    {{ confirming() === e.id ? 'Sure?' : 'Remove' }}
                  </button>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <dl class="kv" style="margin-top: 10px">
        <dt>Pending</dt>
        <dd data-testid="pi-total">{{ money(plan().pendingTotal()) }}</dd>
        <dt>Projected {{ year() }} federal tax now</dt>
        <dd data-testid="pi-now">{{ money0(plan().estimate().federalTotal) }}</dd>
        <dt>If all of it arrives this year</dt>
        <dd data-testid="pi-after">{{ money0(plan().estimateIfPending().federalTotal) }}</dd>
        <dt>Extra tax to set aside</dt>
        <dd data-testid="pi-extra">
          {{ money0(plan().estimateIfPending().federalTotal - plan().estimate().federalTotal) }}
        </dd>
      </dl>
    } @else {
      <p class="sub">Nothing pending for {{ year() }}.</p>
    }

    <h3 style="margin: 14px 0 6px">Add pending income</h3>
    <div class="map-grid">
      <div class="field">
        <label for="piPayer">From</label>
        <input id="piPayer" [(ngModel)]="payer" placeholder="Client or payer" />
      </div>
      <div class="field">
        <label for="piDesc">For</label>
        <input id="piDesc" [(ngModel)]="description" placeholder="Module 2" />
      </div>
      <div class="field">
        <label for="piAmt">Amount</label>
        <input id="piAmt" type="number" min="0" step="0.01" [(ngModel)]="amount" />
      </div>
      <div class="field">
        <label for="piDate">Expected date (optional)</label>
        <input id="piDate" type="date" [(ngModel)]="date" />
      </div>
    </div>
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="row" style="justify-content: flex-end">
      <button class="btn primary" type="button" (click)="add()">Add pending income</button>
    </div>
    <p class="sub" style="font-size: 12px; margin-top: 8px">
      Entries expected in a later year are not included. The "if it arrives" figure is an estimate
      for your CPA to review, not tax advice.
    </p>
  </div>`,
})
export class PendingIncomePanel {
  readonly plan = input.required<TaxPlan>();
  readonly year = input.required<number>();
  private readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly money0 = money0;
  protected readonly shortDate = shortDate;
  protected payer = '';
  protected description = '';
  protected amount: number | null = null;
  protected date = '';
  protected readonly error = signal('');
  protected readonly confirming = signal<string | null>(null);

  protected overdue(e: ExpectedIncome): boolean {
    return !!e.expected_date && e.expected_date < new Date().toISOString().slice(0, 10);
  }

  protected async add(): Promise<void> {
    const amount = Number(this.amount);
    if (!this.payer.trim()) return this.error.set('Enter who will pay.');
    if (!(amount > 0)) return this.error.set('Enter an amount greater than zero.');
    this.error.set('');
    try {
      await this.store.addExpectedIncome({
        payer: this.payer.trim(),
        description: this.description.trim() || null,
        amount,
        expected_date: this.date || null,
      });
      this.payer = '';
      this.description = '';
      this.amount = null;
      this.date = '';
      this.toast.show('Pending income added');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save');
    }
  }

  protected async received(e: ExpectedIncome): Promise<void> {
    try {
      await this.store.updateExpectedIncome(e.id, { status: 'received' });
      this.toast.show('Marked received. Import the deposit to count it as income.');
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not save');
    }
  }

  protected async remove(e: ExpectedIncome): Promise<void> {
    if (this.confirming() !== e.id) {
      this.confirming.set(e.id);
      return;
    }
    this.confirming.set(null);
    try {
      await this.store.deleteExpectedIncome(e.id);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not remove');
    }
  }
}
