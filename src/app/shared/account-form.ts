import { ChangeDetectionStrategy, Component, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Account, AccountType } from '../core/models';

export const ACCOUNT_TYPES: { value: AccountType; label: string }[] = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'credit_card', label: 'Credit card' },
  { value: 'payment_processor', label: 'Payment processor (Stripe, PayPal, Square)' },
  { value: 'cash', label: 'Cash' },
  { value: 'loan', label: 'Loan' },
];

export function accountTypeLabel(t: AccountType): string {
  return ACCOUNT_TYPES.find((x) => x.value === t)?.label.split(' (')[0] ?? t;
}

/** Fields for adding or editing a bank, card or cash account. */
@Component({
  selector: 'app-account-form',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<form class="grid" style="gap:12px" (ngSubmit)="submit()" #f="ngForm">
    <div class="map-grid">
      <div class="field">
        <label for="aName">Account name</label>
        <input
          id="aName"
          name="name"
          required
          placeholder="Business Checking"
          [(ngModel)]="model.name"
        />
      </div>
      <div class="field">
        <label for="aType">Type</label>
        <select id="aType" name="type" [(ngModel)]="model.type">
          @for (t of types; track t.value) {
            <option [value]="t.value">{{ t.label }}</option>
          }
        </select>
      </div>
      <div class="field">
        <label for="aInst">Bank or provider</label>
        <input
          id="aInst"
          name="institution_name"
          placeholder="First Coast Bank"
          [(ngModel)]="model.institution_name"
        />
      </div>
      <div class="field">
        <label for="aMask">Last 4 digits</label>
        <input
          id="aMask"
          name="mask_last4"
          inputmode="numeric"
          pattern="[0-9]{4}"
          maxlength="4"
          placeholder="4821"
          [(ngModel)]="model.mask_last4"
        />
      </div>
      <div class="field">
        <label for="aBal">Opening balance</label>
        <input
          id="aBal"
          name="opening_balance"
          type="number"
          step="0.01"
          [(ngModel)]="model.opening_balance"
        />
      </div>
      <div class="field">
        <label for="aDate">Balance as of</label>
        <input
          id="aDate"
          name="opening_balance_date"
          type="date"
          [(ngModel)]="model.opening_balance_date"
        />
      </div>
    </div>
    <p class="sub" style="font-size:12px">
      Only the last 4 digits are stored, never the full account number. For a credit card, enter
      what you owe as a negative number.
    </p>
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="row" style="justify-content:flex-end">
      <button class="btn" type="button" (click)="cancelled.emit()">Cancel</button>
      <button class="btn primary" type="submit" [disabled]="f.invalid">{{ submitLabel() }}</button>
    </div>
  </form>`,
})
export class AccountForm implements OnInit {
  readonly account = input<Partial<Account> | null>(null);
  readonly submitLabel = input('Save account');
  readonly saved = output<Partial<Account>>();
  readonly cancelled = output<void>();
  protected readonly types = ACCOUNT_TYPES;
  protected readonly error = signal('');
  protected model: Partial<Account> = {};

  ngOnInit(): void {
    this.model = {
      name: '',
      type: 'checking',
      institution_name: '',
      mask_last4: '',
      opening_balance: 0,
      opening_balance_date: `${new Date().getFullYear()}-01-01`,
      ...(this.account() ?? {}),
    };
  }

  protected submit(): void {
    const m = this.model;
    if (!m.name?.trim()) return this.error.set('Give the account a name.');
    this.saved.emit({
      name: m.name.trim(),
      type: m.type,
      institution_name: m.institution_name?.trim() || null,
      mask_last4: m.mask_last4?.trim() || null,
      opening_balance: Number(m.opening_balance) || 0,
      opening_balance_date: m.opening_balance_date || null,
    });
  }
}
