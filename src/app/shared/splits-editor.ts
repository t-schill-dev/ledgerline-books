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
import { money } from '../core/format';
import { Transaction } from '../core/models';
import { leftToAssign, parseCents, SplitLine, splitProblem } from '../core/splits';
import { CategorySelect } from './category-select';
import { Toast } from './toast.service';

interface Row {
  key: number;
  category: string | null;
  amount: string;
  use: number;
  memo: string;
}

/**
 * Divides one transaction across categories. Amounts are typed as positive money and take
 * the direction of the transaction. Save stays off until the lines add up to the cent.
 */
@Component({
  selector: 'app-splits-editor',
  imports: [FormsModule, CategorySelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="field">
      <span class="lbl-sm">Split across categories</span>
      <p class="sub" style="margin:0;font-size:13px">
        Share {{ money(total()) }} between two or more categories. The lines must add up to the
        exact amount.
      </p>
    </div>
    @for (r of rows(); track r.key; let i = $index) {
      <fieldset class="plain split-line" [disabled]="locked()">
        <legend class="lbl-sm">Line {{ i + 1 }}</legend>
        <app-category-select
          [selectId]="'sCat' + r.key"
          [label]="'Category for line ' + (i + 1)"
          [preferKind]="txn().amount > 0 ? 'income' : 'expense'"
          [value]="r.category"
          (valueChange)="patch(r.key, { category: $event })"
        />
        <div class="row" style="flex-wrap:nowrap;gap:8px">
          <input
            class="num"
            inputmode="decimal"
            style="flex:1;min-width:0"
            [attr.aria-label]="'Amount for line ' + (i + 1)"
            placeholder="0.00"
            [ngModel]="r.amount"
            (ngModelChange)="patch(r.key, { amount: $event })"
          />
          <button class="btn sm" type="button" (click)="useRest(r.key)">Use the rest</button>
        </div>
        @if (txn().amount < 0) {
          <select
            [attr.aria-label]="'Business use for line ' + (i + 1)"
            [ngModel]="r.use"
            (ngModelChange)="patch(r.key, { use: +$event })"
          >
            @for (u of [100, 75, 50, 25, 0]; track u) {
              <option [ngValue]="u">{{ u }}% business</option>
            }
          </select>
        }
        <input
          [attr.aria-label]="'Memo for line ' + (i + 1)"
          placeholder="Note (optional)"
          [ngModel]="r.memo"
          (ngModelChange)="patch(r.key, { memo: $event })"
        />
        @if (rows().length > 2) {
          <button
            class="btn ghost sm"
            type="button"
            style="justify-self:start"
            (click)="remove(r.key)"
          >
            Remove line {{ i + 1 }}
          </button>
        }
      </fieldset>
    }
    <button
      class="btn sm"
      type="button"
      style="justify-self:start"
      [disabled]="locked()"
      (click)="add()"
    >
      Add a line
    </button>
    <div
      class="split-left"
      [class.ok]="balanced()"
      [class.off]="!balanced()"
      role="status"
      aria-live="polite"
    >
      @if (balanced()) {
        Lines add up. Nothing left to assign.
      } @else if (rest() > 0) {
        {{ money(rest() / 100) }} left to assign
      } @else {
        {{ money(-rest() / 100) }} too much
      }
    </div>
    @if (error()) {
      <div class="err" role="alert">{{ error() }}</div>
    }
    <div class="row">
      <button
        class="btn primary"
        type="button"
        [disabled]="busy() || locked() || !!problem()"
        (click)="save()"
      >
        Save split
      </button>
      <button class="btn" type="button" (click)="closed.emit()">Cancel</button>
      @if (txn().is_split) {
        <button
          class="btn"
          type="button"
          style="margin-left:auto;color:var(--expense)"
          [disabled]="busy() || locked()"
          (click)="unsplit()"
        >
          Remove split
        </button>
      }
    </div>`,
  styles: `
    :host {
      display: grid;
      gap: 12px;
    }
    .split-line {
      gap: 8px;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 12px;
    }
    .split-left {
      border-radius: 8px;
      padding: 8px 12px;
      font-size: 13px;
      font-weight: 600;
    }
    .split-left.ok {
      background: var(--income-soft);
      color: var(--income);
    }
    .split-left.off {
      background: var(--warn-soft);
      color: var(--warn);
    }
  `,
})
export class SplitsEditor implements OnInit {
  readonly txn = input.required<Transaction>();
  /** Emitted after Save, Remove split or Cancel. */
  readonly closed = output<void>();
  private readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  /** The transaction is in a month that has been closed, so it cannot change. */
  protected readonly locked = computed(() => {
    const closed = this.store.business()?.books_closed_through;
    return !!closed && this.txn().txn_date <= closed;
  });
  protected readonly money = money;
  protected readonly rows = signal<Row[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private nextKey = 1;

  /** Size of the transaction as a positive number. */
  protected readonly total = computed(() => Math.abs(this.txn().amount));
  private readonly sign = computed(() => (this.txn().amount < 0 ? -1 : 1));

  /** The rows as lines the backend takes; a row with an unreadable amount is flagged by problem(). */
  private readonly lines = computed(() =>
    this.rows().map((r) => {
      const c = parseCents(r.amount);
      return {
        valid: c !== null,
        line: {
          category_id: r.category,
          amount: ((c ?? 0) / 100) * this.sign(),
          business_use_pct: this.txn().amount < 0 ? r.use : 100,
          memo: r.memo.trim() || null,
        } as SplitLine,
      };
    }),
  );
  protected readonly left = computed(() =>
    leftToAssign(
      this.txn().amount,
      this.lines().map((l) => l.line),
    ),
  );
  /** Cents still to assign, as a positive number; negative when the lines add up to too much. */
  protected readonly rest = computed(() => this.left() * this.sign());
  protected readonly balanced = computed(() => this.left() === 0 && this.rows().length >= 2);
  protected readonly problem = computed(() =>
    this.lines().some((l) => !l.valid)
      ? 'Type each amount as dollars and cents, like 12.50'
      : splitProblem(
          this.txn().amount,
          this.lines().map((l) => l.line),
        ),
  );

  ngOnInit(): void {
    const t = this.txn();
    const saved = this.store.splitsFor(t.id);
    if (saved.length) {
      this.rows.set(
        saved.map((l) =>
          this.row(l.category_id, Math.abs(l.amount).toFixed(2), l.business_use_pct, l.memo ?? ''),
        ),
      );
      return;
    }
    const cat = t.category_id ?? t.suggested_category_id;
    this.rows.set([
      this.row(cat, this.total().toFixed(2), t.business_use_pct, ''),
      this.row(null, '', t.business_use_pct, ''),
    ]);
  }

  private row(category: string | null, amount: string, use: number, memo: string): Row {
    return { key: this.nextKey++, category, amount, use, memo };
  }

  protected patch(key: number, change: Partial<Row>): void {
    this.rows.update((l) => l.map((r) => (r.key === key ? { ...r, ...change } : r)));
    this.error.set('');
  }

  protected add(): void {
    this.rows.update((l) => [...l, this.row(null, '', this.txn().business_use_pct, '')]);
  }

  protected remove(key: number): void {
    this.rows.update((l) => l.filter((r) => r.key !== key));
  }

  /** Puts whatever is not yet assigned on this line. */
  protected useRest(key: number): void {
    const row = this.rows().find((r) => r.key === key);
    if (!row) return;
    const own = parseCents(row.amount) ?? 0;
    const rest = Math.max(0, (this.rest() + own) / 100);
    this.patch(key, { amount: rest.toFixed(2) });
  }

  protected async save(): Promise<void> {
    const problem = this.problem();
    if (problem) return this.error.set(problem);
    this.busy.set(true);
    try {
      await this.store.saveSplits(
        this.txn().id,
        this.lines().map((l) => l.line),
      );
      this.toast.show('Split saved');
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save the split');
    } finally {
      this.busy.set(false);
    }
  }

  protected async unsplit(): Promise<void> {
    this.busy.set(true);
    try {
      await this.store.saveSplits(this.txn().id, []);
      this.toast.show('Split removed');
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not remove the split');
    } finally {
      this.busy.set(false);
    }
  }
}
