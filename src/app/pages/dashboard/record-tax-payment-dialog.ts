import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { today } from '../../core/format';
import { Modal } from '../../shared/modal';
import { Toast } from '../../shared/toast.service';

/** Records an estimated tax payment you made, filed as reviewed under "Estimated tax payment". */
@Component({
  selector: 'app-record-tax-payment-dialog',
  imports: [FormsModule, Modal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal [title]="'Record payment, ' + label()" (closed)="closed.emit()">
    <p class="sub" style="margin: 0 0 10px">
      Adds the payment to your books as an "Estimated tax payment", so the quarter counts as paid.
      If the payment is already in your bank feed, file that one in Review instead so it is not
      counted twice.
    </p>
    <div class="map-grid">
      <div class="field">
        <label for="pDate">Date paid</label><input id="pDate" type="date" [(ngModel)]="date" />
      </div>
      <div class="field">
        <label for="pAmt">Amount</label
        ><input id="pAmt" type="number" min="0" step="0.01" [(ngModel)]="amount" />
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <label for="pKind">Paid to</label>
        <select id="pKind" [(ngModel)]="kind">
          <option value="federal">Federal (IRS)</option>
          <option value="state">State</option>
        </select>
        @if (kind === 'state') {
          <span class="sub" style="font-size:13px">
            State payments are recorded but not counted toward the federal safe harbor.
          </span>
        }
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <label for="pAcct">Paid from</label>
        <select id="pAcct" [(ngModel)]="accountId">
          @for (a of store.accounts(); track a.id) {
            <option [ngValue]="a.id">{{ a.name }}</option>
          }
        </select>
      </div>
      <div class="field">
        <label for="pMemo">Note</label
        ><input id="pMemo" [(ngModel)]="memo" placeholder="Federal or state, confirmation number" />
      </div>
    </div>
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="row" style="justify-content:flex-end">
      <button class="btn" type="button" (click)="closed.emit()">Cancel</button>
      <button class="btn primary" type="button" [disabled]="busy()" (click)="save()">
        Record payment
      </button>
    </div>
  </app-modal>`,
})
export class RecordTaxPaymentDialog implements OnInit {
  /** "Q4 2026", for the title and the payee. */
  readonly label = input.required<string>();
  /** Amount to start with: what is left for the quarter. */
  readonly suggested = input(0);
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected date = today();
  protected amount: number | null = null;
  protected accountId: string | null = null;
  protected memo = '';
  protected kind: 'federal' | 'state' = 'federal';

  ngOnInit(): void {
    this.accountId = this.store.accounts().find((a) => a.is_active)?.id ?? null;
    this.amount = this.suggested() > 0 ? Math.round(this.suggested() * 100) / 100 : null;
  }

  protected async save(): Promise<void> {
    const amt = Number(this.amount);
    if (!amt || amt <= 0) return this.error.set('Enter an amount greater than zero.');
    if (!this.accountId) return this.error.set('Add an account first.');
    const cat = this.store.categoryByCode().get('estimated_tax');
    if (!cat) return this.error.set('The Estimated tax payment category is missing.');
    this.busy.set(true);
    try {
      await this.store.addTransactions([
        {
          txn_date: this.date,
          amount: -amt,
          account_id: this.accountId,
          payee_name: `Estimated ${this.kind} tax ${this.label()}`,
          description_raw: `Estimated ${this.kind} tax ${this.label()}`,
          tax_payment_kind: this.kind,
          category_id: cat.id,
          memo: this.memo.trim() || null,
          source: 'manual',
          review_status: 'reviewed',
        },
      ]);
      this.toast.show('Payment recorded');
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not record the payment');
    } finally {
      this.busy.set(false);
    }
  }
}
