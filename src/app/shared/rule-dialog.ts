import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../core/books.store';
import { ruleMatches } from '../core/categorize';
import { money, shortDate } from '../core/format';
import { CategorizationRule, Transaction } from '../core/models';
import { CategorySelect } from './category-select';
import { Modal } from './modal';
import { Toast } from './toast.service';

/**
 * Create or edit a categorization rule. Opened from a transaction, the rule is
 * prefilled from it, and the transaction stays in Review until the owner accepts it.
 */
@Component({
  selector: 'app-rule-dialog',
  imports: [FormsModule, Modal, CategorySelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal
    [title]="rule() ? 'Edit rule' : 'Create a rule'"
    [sub]="subtitle()"
    (closed)="closed.emit()"
  >
    <div class="map-grid">
      <div class="field">
        <label for="rField">When</label>
        <select id="rField" [(ngModel)]="field">
          <option value="payee">Payee contains</option>
          <option value="description">Bank description contains</option>
        </select>
      </div>
      <div class="field">
        <label for="rText">Text</label
        ><input id="rText" [(ngModel)]="text" (ngModelChange)="draft.set($event)" />
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <label for="rAcct">Account</label>
        <select id="rAcct" [(ngModel)]="accountId">
          <option [ngValue]="null">Any account</option>
          @for (a of store.accounts(); track a.id) {
            <option [ngValue]="a.id">{{ a.name }}</option>
          }
        </select>
      </div>
    </div>
    <div class="field">
      <label for="rCat">Then set category</label>
      <app-category-select selectId="rCat" [(value)]="categoryId" />
    </div>
    <label class="row" style="font-size:13px"
      ><input type="checkbox" [(ngModel)]="autoAccept" /> File matching transactions automatically,
      without review</label
    >
    @if (txn()) {
      <div class="callout">
        This transaction stays in your Review queue until you accept it. The rule only changes its
        suggested category{{
          others()
            ? ', and the suggestion on ' +
              others() +
              ' other waiting transaction' +
              (others() > 1 ? 's' : '')
            : ''
        }}.
      </div>
    }
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="row" style="justify-content:space-between">
      @if (rule()) {
        <button class="btn" type="button" style="color:var(--expense)" (click)="remove()">
          Delete rule
        </button>
      } @else {
        <span></span>
      }
      <div class="row">
        <button class="btn" type="button" (click)="closed.emit()">Cancel</button>
        <button class="btn primary" type="button" [disabled]="busy()" (click)="save()">
          Save rule
        </button>
      </div>
    </div>
  </app-modal>`,
})
export class RuleDialog implements OnInit {
  readonly rule = input<CategorizationRule | null>(null);
  readonly txn = input<Transaction | null>(null);
  /** Category to start with when opened from a transaction (its current pick). */
  readonly startCategory = input<string | null>(null);
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly draft = signal('');

  protected field: 'payee' | 'description' = 'payee';
  protected text = '';
  protected accountId: string | null = null;
  protected categoryId: string | null = null;
  protected autoAccept = false;

  protected readonly subtitle = computed(() => {
    const t = this.txn();
    return t
      ? `From ${t.payee_name || t.description_raw} · ${money(t.amount, true)} on ${shortDate(t.txn_date)}. Future transactions that match are categorized for you.`
      : 'Rules run before anything else, so matching transactions get this category as their suggestion.';
  });

  protected readonly others = computed(() => {
    const t = this.txn();
    const v = this.draft();
    if (!t || !v) return 0;
    const probe = {
      match_field: this.field,
      match_operator: 'contains',
      match_value: v,
      account_id: this.accountId,
    } as CategorizationRule;
    return this.store.reviewQueue().filter((x) => x.id !== t.id && ruleMatches(probe, x)).length;
  });

  ngOnInit(): void {
    const r = this.rule();
    const t = this.txn();
    if (r) {
      this.field = r.match_field === 'description' ? 'description' : 'payee';
      this.text = r.match_value;
      this.accountId = r.account_id;
      this.categoryId = r.set_category_id;
      this.autoAccept = r.auto_accept;
    } else if (t) {
      this.field = t.payee_name ? 'payee' : 'description';
      this.text = t.payee_name || t.description_raw || '';
      this.categoryId = this.startCategory() ?? t.category_id ?? t.suggested_category_id;
    }
    this.draft.set(this.text);
  }

  protected async save(): Promise<void> {
    const text = this.text.trim();
    if (!text) return this.error.set('Enter the text to match, for example the payee name.');
    if (!this.categoryId) return this.error.set('Choose the category to set.');
    this.busy.set(true);
    try {
      const { updated } = await this.store.saveRule(
        {
          match_field: this.field,
          match_operator: 'contains',
          match_value: text,
          account_id: this.accountId,
          set_category_id: this.categoryId,
          auto_accept: this.autoAccept,
        },
        this.rule()?.id,
      );
      this.toast.show(
        this.txn()
          ? 'Rule saved. The transaction is still waiting for your review.'
          : `Rule saved: "${text}" → ${this.store.categoryName(this.categoryId)}${updated ? ` · updated ${updated} in Review` : ''}`,
      );
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(): Promise<void> {
    const r = this.rule();
    if (!r) return;
    await this.store.deleteRule(r.id);
    this.toast.show(`Rule deleted: ${r.match_value}`);
    this.closed.emit();
  }
}
