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
import { money, today } from '../core/format';
import { CategorySelect } from './category-select';
import { Modal } from './modal';
import { Toast } from './toast.service';

/** Adds one income, expense or transfer by hand; it is filed as reviewed. */
@Component({
  selector: 'app-add-txn-dialog',
  imports: [FormsModule, Modal, CategorySelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal [title]="'Add transaction'" (closed)="closed.emit()">
    <div class="field">
      <label for="tType">Type</label>
      <select id="tType" [ngModel]="type()" (ngModelChange)="setType($event)">
        <option value="expense">Expense</option>
        <option value="income">Income</option>
        <option value="transfer">Transfer</option>
      </select>
    </div>
    <div class="map-grid">
      <div class="field">
        <label for="tDate">Date</label><input id="tDate" type="date" [(ngModel)]="date" />
      </div>
      <div class="field">
        <label for="tAmt">Amount</label
        ><input
          id="tAmt"
          type="number"
          step="0.01"
          placeholder="0.00"
          [(ngModel)]="amount"
          aria-describedby="tAmtHint"
          (blur)="applySign()"
        />
        <small id="tAmtHint" style="color: var(--muted)">{{ savedAs() }}</small>
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <label for="tAcct">Account</label>
        <select id="tAcct" [(ngModel)]="accountId">
          @for (a of store.accounts(); track a.id) {
            <option [ngValue]="a.id">
              {{ a.name }}{{ a.mask_last4 ? ' ••' + a.mask_last4 : '' }}
            </option>
          }
        </select>
      </div>
      <div class="field">
        <label for="tPayee">{{
          type() === 'income' ? 'Customer' : type() === 'transfer' ? 'Name or note' : 'Payee'
        }}</label
        ><input id="tPayee" [(ngModel)]="payee" />
      </div>
      @if (type() === 'transfer') {
        <div class="field">
          <label for="tDir">Direction</label>
          <select id="tDir" [ngModel]="moneyIn" (ngModelChange)="moneyIn = $event; applySign()">
            <option [ngValue]="false">Money out of this account</option>
            <option [ngValue]="true">Money into this account</option>
          </select>
        </div>
      }
    </div>
    <div class="field">
      <label for="tCat">Category</label
      ><app-category-select selectId="tCat" [preferKind]="type()" [(value)]="categoryId" />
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
  /** The type picked in the dialog; starts from the kind passed in. */
  protected readonly type = signal<'income' | 'expense' | 'transfer'>('expense');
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

  /** A message when the chosen category cannot go with the type (and so the sign), else ''. */
  private categoryMismatch(): string {
    const cat = this.categoryId ? this.store.categoryById().get(this.categoryId) : null;
    if (!cat) return '';
    const t = this.type();
    if (t === 'income' && cat.kind !== 'income')
      return `"${cat.name}" is not an income category. Pick an income category, or change the type to ${cat.kind === 'non_pl' ? 'Transfer' : 'Expense'}.`;
    if (t === 'expense' && cat.kind !== 'expense' && cat.kind !== 'cogs')
      return `"${cat.name}" is not an expense category. Pick an expense category, or change the type to ${cat.kind === 'income' ? 'Income' : 'Transfer'}.`;
    if (t === 'transfer' && cat.kind !== 'non_pl')
      return `"${cat.name}" is not a transfer category. Pick a transfer category, or change the type to ${cat.kind === 'income' ? 'Income' : 'Expense'}.`;
    return '';
  }

  /** Show the typed amount with the sign it will be saved with (expense and money out are negative). */
  protected applySign(): void {
    const n = Math.abs(Number(this.amount));
    if (!n) return;
    const out = this.type() === 'expense' || (this.type() === 'transfer' && !this.moneyIn);
    this.amount = out ? -n : n;
  }

  /** What will be stored for the typed amount: the type decides the sign, not the typing. */
  protected savedAs(): string {
    const amt = Math.abs(Number(this.amount));
    const out = this.type() === 'expense' || (this.type() === 'transfer' && !this.moneyIn);
    if (!amt)
      return out
        ? 'Type the amount without a sign. It is saved as money out.'
        : 'Type the amount without a sign. It is saved as money in.';
    return `Saved as ${money(out ? -amt : amt, true)} (${out ? 'money out' : 'money in'})`;
  }

  protected setType(t: 'income' | 'expense' | 'transfer'): void {
    this.type.set(t);
    this.applySign();
    this.categoryId = this.defaultCategory();
  }

  private defaultCategory(): string | null {
    const code =
      this.type() === 'income' ? 'revenue' : this.type() === 'transfer' ? 'transfer' : 'supplies';
    return this.store.categoryByCode().get(code)?.id ?? null;
  }

  ngOnInit(): void {
    this.type.set(this.kind());
    this.accountId = this.store.accounts().find((a) => a.is_active)?.id ?? null;
    this.categoryId = this.defaultCategory();
  }

  protected async save(): Promise<void> {
    const amt = Math.abs(Number(this.amount));
    if (!amt) return this.error.set('Enter an amount greater than zero.');
    if (!this.accountId) return this.error.set('Add an account first.');
    const mismatch = this.categoryMismatch();
    if (mismatch) return this.error.set(mismatch);
    if (!this.payee.trim())
      return this.error.set(
        this.type() === 'transfer'
          ? 'Enter a name or note.'
          : `Enter the ${this.type() === 'income' ? 'customer' : 'payee'}.`,
      );
    await this.store.addTransactions([
      {
        txn_date: this.date,
        amount:
          this.type() === 'income' || (this.type() === 'transfer' && this.moneyIn) ? amt : -amt,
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
      `${this.type() === 'income' ? 'Income' : this.type() === 'transfer' ? 'Transfer' : 'Expense'} added`,
    );
    this.closed.emit();
  }
}
