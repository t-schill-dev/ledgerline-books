import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../core/books.store';
import { longDate, money } from '../core/format';
import { CategorySelect } from './category-select';
import { RuleDialog } from './rule-dialog';
import { Toast } from './toast.service';

/** Side panel with one transaction's details; changes save as you make them. */
@Component({
  selector: 'app-txn-drawer',
  imports: [FormsModule, CategorySelect, RuleDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closeIfTop()' },
  template: `@if (txn(); as t) {
    <div class="drawer-bg" (click)="closed.emit()"></div>
    <aside class="drawer" role="dialog" aria-label="Transaction detail">
      <div class="row" style="justify-content:space-between">
        <span class="pill" [class.warn]="waiting()" [class.ok]="!waiting()">{{
          waiting() ? 'Needs review' : 'Reviewed'
        }}</span>
        <button class="btn sm" type="button" (click)="closed.emit()">Close</button>
      </div>
      <div>
        <div class="desc" style="font-size:18px">{{ t.payee_name || t.description_raw }}</div>
        <div class="amt-big" [class.pos]="t.amount > 0">{{ money(t.amount, true) }}</div>
        <div class="sub num" style="font-size:12px">{{ t.description_raw }}</div>
      </div>
      <dl class="kv">
        <dt>Date</dt>
        <dd>{{ longDate(t.txn_date) }}</dd>
        <dt>Account</dt>
        <dd style="font-family:var(--f-body)">{{ store.accountLabel(t.account_id) }}</dd>
        <dt>Source</dt>
        <dd style="font-family:var(--f-body)">{{ sourceLabel() }}</dd>
        <dt>Tax line</dt>
        <dd style="font-family:var(--f-body)">{{ taxLine() }}</dd>
        @if (deductible() !== null) {
          <dt>Deductible amount</dt>
          <dd>{{ money(deductible()!) }}</dd>
        }
      </dl>
      <div class="field">
        <label for="dCat">Category</label>
        <app-category-select
          selectId="dCat"
          [preferKind]="t.amount > 0 ? 'income' : 'expense'"
          [value]="currentCategory()"
          (valueChange)="setCategory($event)"
        />
      </div>
      @if (t.amount < 0) {
        <div class="field">
          <label for="dUse">Business use</label>
          <select
            id="dUse"
            [ngModel]="t.business_use_pct"
            (ngModelChange)="save({ business_use_pct: +$event })"
          >
            @for (u of [100, 75, 50, 25]; track u) {
              <option [ngValue]="u">{{ u }}%</option>
            }
          </select>
        </div>
      }
      <div class="field">
        <label for="dMemo">Memo</label>
        <input
          id="dMemo"
          [ngModel]="t.memo"
          (change)="save({ memo: $any($event.target).value || null })"
          [placeholder]="isMeal() ? 'Who attended and the business purpose' : 'Add a note'"
        />
      </div>
      @if (t.ai_reason) {
        <div class="ai-line">
          <span class="ai-dot">R</span><span>{{ t.ai_reason }}</span>
        </div>
      }
      <div class="row">
        @if (waiting()) {
          <button class="btn primary" type="button" (click)="accept()">
            Accept {{ store.categoryName(currentCategory()) }}
          </button>
        }
        <button class="btn" type="button" (click)="ruleOpen.set(true)">Make rule</button>
        <button
          class="btn"
          type="button"
          style="margin-left:auto;color:var(--expense)"
          (click)="remove()"
        >
          Delete
        </button>
      </div>
    </aside>
    @if (ruleOpen()) {
      <app-rule-dialog
        [txn]="t"
        [startCategory]="currentCategory()"
        (closed)="ruleOpen.set(false)"
      />
    }
  }`,
})
export class TxnDrawer {
  readonly txnId = input.required<string>();
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly longDate = longDate;
  protected readonly ruleOpen = signal(false);

  protected readonly txn = computed(() =>
    this.store.transactions().find((t) => t.id === this.txnId()),
  );
  protected readonly waiting = computed(() => this.txn()?.review_status === 'needs_review');
  protected readonly currentCategory = computed(() => {
    const t = this.txn();
    return t ? (t.category_id ?? t.suggested_category_id) : null;
  });
  protected readonly category = computed(() =>
    this.store.categoryById().get(this.currentCategory() ?? ''),
  );
  protected readonly isMeal = computed(() => this.category()?.code === 'meals');
  protected readonly taxLine = computed(() => {
    const c = this.category();
    if (!c) return 'Not categorized';
    if (c.kind === 'non_pl') return 'Not part of profit';
    return /^\d/.test(c.schedule_c_line ?? '')
      ? `Schedule C line ${c.schedule_c_line}`
      : (c.schedule_c_line ?? '');
  });
  protected readonly deductible = computed(() => {
    const t = this.txn();
    const c = this.category();
    if (!t || !c || c.kind !== 'expense' || t.amount >= 0) return null;
    return (-t.amount * c.deductible_pct * t.business_use_pct) / 10000;
  });
  protected readonly sourceLabel = computed(() => {
    const s = this.txn()?.source;
    return {
      bank_feed: 'Bank feed',
      upload: 'CSV import',
      manual: 'Added by hand',
      mcp: 'Added from claude.ai',
    }[s ?? 'manual'];
  });

  protected closeIfTop(): void {
    if (!this.ruleOpen()) this.closed.emit();
  }

  protected async save(patch: Parameters<BooksStore['updateTransaction']>[1]): Promise<void> {
    await this.store.updateTransaction(this.txnId(), patch);
  }

  protected async setCategory(id: string | null): Promise<void> {
    const t = this.txn();
    if (!t || !id) return;
    // While waiting, the pick becomes the suggestion; once reviewed it is the category.
    await this.save(
      t.review_status === 'needs_review'
        ? { suggested_category_id: id, ai_reason: 'Chosen by you.' }
        : { category_id: id },
    );
    this.toast.show(`Category set to ${this.store.categoryName(id)}`);
  }

  protected async accept(): Promise<void> {
    const t = this.txn();
    if (!t) return;
    await this.store.accept(t, this.currentCategory());
    this.toast.show(`Filed as ${this.store.categoryName(this.currentCategory())}`);
  }

  protected async remove(): Promise<void> {
    await this.store.deleteTransaction(this.txnId());
    this.toast.show('Transaction deleted');
    this.closed.emit();
  }
}
