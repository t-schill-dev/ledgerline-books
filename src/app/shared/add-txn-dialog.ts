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
import { BooksStore } from '../core/books.store';
import { today } from '../core/format';
import { CategorySelect } from './category-select';
import { Modal } from './modal';
import { Toast } from './toast.service';

/** Adds one income, expense or transfer by hand; it is filed as reviewed. */
@Component({
  selector: 'app-add-txn-dialog',
  imports: [FormsModule, Modal, CategorySelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal
    [title]="
      kind() === 'income' ? 'Add income' : kind() === 'transfer' ? 'Add transfer' : 'Add expense'
    "
    (closed)="closed.emit()"
  >
    <div class="map-grid">
      <div class="field">
        <label for="tDate">Date</label><input id="tDate" type="date" [(ngModel)]="date" />
      </div>
      <div class="field">
        <label for="tAmt">Amount</label
        ><input
          id="tAmt"
          type="number"
          min="0"
          step="0.01"
          placeholder="0.00"
          [(ngModel)]="amount"
        />
      </div>
      <div class="field">
        <label for="tAcct">Account</label>
        <select id="tAcct" [(ngModel)]="accountId">
          @for (a of store.accounts(); track a.id) {
            <option [ngValue]="a.id">{{ a.name }}</option>
          }
        </select>
      </div>
      <div class="field">
        <label for="tPayee">{{
          kind() === 'income' ? 'Customer' : kind() === 'transfer' ? 'Name or note' : 'Payee'
        }}</label
        ><input id="tPayee" [(ngModel)]="payee" />
      </div>
      @if (kind() === 'transfer') {
        <div class="field">
          <label for="tDir">Direction</label>
          <select id="tDir" [(ngModel)]="moneyIn">
            <option [ngValue]="false">Money out of this account</option>
            <option [ngValue]="true">Money into this account</option>
          </select>
        </div>
      }
    </div>
    <div class="field">
      <label for="tCat">Category</label
      ><app-category-select selectId="tCat" [preferKind]="kind()" [(value)]="categoryId" />
    </div>
    <div class="field"><label for="tMemo">Memo</label><input id="tMemo" [(ngModel)]="memo" /></div>
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="row" style="justify-content:flex-end">
      <button class="btn" type="button" (click)="closed.emit()">Cancel</button>
      <button class="btn primary" type="button" (click)="save()">Save</button>
    </div>
  </app-modal>`,
})
export class AddTxnDialog implements OnInit {
  readonly kind = input<'income' | 'expense' | 'transfer'>('expense');
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly error = signal('');
  protected date = today();
  protected amount: number | null = null;
  protected accountId: string | null = null;
  protected payee = '';
  protected categoryId: string | null = null;
  protected memo = '';
  /** Transfers only: which way the money moves. */
  protected moneyIn = false;

  ngOnInit(): void {
    this.accountId = this.store.accounts().find((a) => a.is_active)?.id ?? null;
    this.categoryId =
      this.store
        .categoryByCode()
        .get(
          this.kind() === 'income'
            ? 'revenue'
            : this.kind() === 'transfer'
              ? 'transfer'
              : 'supplies',
        )?.id ?? null;
  }

  protected async save(): Promise<void> {
    const amt = Number(this.amount);
    if (!amt || amt <= 0) return this.error.set('Enter an amount greater than zero.');
    if (!this.accountId) return this.error.set('Add an account first.');
    if (!this.payee.trim())
      return this.error.set(
        this.kind() === 'transfer'
          ? 'Enter a name or note.'
          : `Enter the ${this.kind() === 'income' ? 'customer' : 'payee'}.`,
      );
    await this.store.addTransactions([
      {
        txn_date: this.date,
        amount:
          this.kind() === 'income' || (this.kind() === 'transfer' && this.moneyIn) ? amt : -amt,
        account_id: this.accountId,
        payee_name: this.payee.trim(),
        description_raw: this.payee.trim(),
        category_id: this.categoryId,
        memo: this.memo.trim() || null,
        source: 'manual',
        review_status: 'reviewed',
      },
    ]);
    this.toast.show(
      `${this.kind() === 'income' ? 'Income' : this.kind() === 'transfer' ? 'Transfer' : 'Expense'} added`,
    );
    this.closed.emit();
  }
}
