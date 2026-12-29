import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  model,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../core/books.store';
import {
  CategoryGroup,
  categoryGroup,
  EXPENSE_SUBGROUPS,
  expenseSubgroup,
} from '../core/categories';
import { RecentCategories } from '../core/recent-categories';
import { CategorySearchDialog } from './category-search-dialog';
import { Icon } from '../layout/icon';

const GROUPS: { kind: CategoryGroup; label: string }[] = [
  { kind: 'income', label: 'Income' },
  { kind: 'expense', label: 'Expenses' },
  { kind: 'cogs', label: 'Cost of goods sold' },
  { kind: 'transfer', label: 'Transfer' },
  { kind: 'non_pl', label: 'Not part of profit' },
];

/** Category picker grouped by kind, showing each Schedule C line. */
@Component({
  selector: 'app-category-select',
  imports: [FormsModule, CategorySearchDialog, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (showRecent()) {
      <div class="cat-chips" role="group" [attr.aria-label]="label()">
        @for (c of chipItems(); track c.id) {
          <button
            type="button"
            class="cat-chip"
            [class.on]="c.id === value()"
            [attr.aria-pressed]="c.id === value()"
            (click)="choose(c.id)"
          >
            {{ c.name }}
          </button>
        }
        <button type="button" class="cat-chip search" (click)="open.set(true)">
          <app-icon name="search" />
          {{ chipItems().length ? 'Other' : 'Choose a category' }}
        </button>
      </div>
      @if (open()) {
        <app-category-search-dialog
          [groups]="groups()"
          [recent]="recentItems()"
          [value]="value()"
          [forText]="label()"
          [amountKind]="amountKind()"
          (chosen)="open.set(false); choose($event)"
          (closed)="open.set(false)"
        />
      }
    } @else {
      <select
        [id]="selectId()"
        [attr.aria-label]="label()"
        [ngModel]="value()"
        (ngModelChange)="choose($event)"
      >
        @if (allOption()) {
          <option [ngValue]="null">{{ allOption() }}</option>
        } @else if (!value()) {
          <option [ngValue]="null">Choose a category</option>
        }
        @if (recentItems().length) {
          <optgroup label="Recent">
            @for (c of recentItems(); track c.id) {
              <option [ngValue]="c.id">{{ c.name }}</option>
            }
          </optgroup>
        }
        @for (g of groups(); track g.kind) {
          <optgroup [label]="g.label">
            @for (c of g.items; track c.id) {
              <option [ngValue]="c.id">
                {{ c.name
                }}{{
                  c.schedule_c_line && g.kind !== 'non_pl' && g.kind !== 'transfer'
                    ? ' · line ' + c.schedule_c_line
                    : ''
                }}
              </option>
            }
          </optgroup>
        }
      </select>
    }`,
  styles: ':host{display:contents}',
})
export class CategorySelect {
  readonly value = model<string | null>(null);
  readonly selectId = input<string | null>(null);
  readonly label = input('Category');
  /** Put income or expense categories first for the sign of the amount. */
  readonly preferKind = input<'income' | 'expense' | 'transfer' | null>(null);
  /** Filter use: a first option for "no category chosen", such as "All categories". */
  readonly allOption = input('');
  /** Review only: list the last five categories picked there in a "Recent" group on top. */
  readonly showRecent = input(false);
  protected readonly open = signal(false);
  protected readonly amountKind = computed(() => {
    const k = this.preferKind();
    return k === 'income' || k === 'expense' ? k : null;
  });
  private readonly store = inject(BooksStore);
  private readonly recent = inject(RecentCategories);

  protected choose(id: string | null): void {
    this.value.set(id);
    if (this.showRecent() && id) this.recent.add(id);
  }

  protected readonly recentItems = computed(() => {
    if (!this.showRecent()) return [];
    const byId = new Map(this.store.activeCategories().map((c) => [c.id, c]));
    return this.recent
      .ids()
      .map((id) => byId.get(id))
      .filter((c) => !!c);
  });

  /** Chips: the pick on this row, then the recent ones. */
  protected readonly chipItems = computed(() => {
    const recent = this.recentItems();
    const cur = this.value();
    const sel =
      cur && !recent.some((c) => c.id === cur)
        ? this.store.categories().find((c) => c.id === cur)
        : null;
    return sel ? [sel, ...recent] : recent;
  });

  protected readonly groups = computed(() => {
    // A category that was turned off still shows for the item that already uses it.
    const current = this.value();
    const cats = this.store.activeCategories().concat(
      this.store
        .categories()
        .filter((c) => c.id === current && !c.is_active)
        .map((c) => ({ ...c, name: `${c.name} (turned off)` })),
    );
    const [income, expense, cogs, transfer, other] = GROUPS;
    const prefer = this.preferKind();
    const order =
      prefer === 'income'
        ? GROUPS
        : prefer === 'transfer'
          ? [transfer, other, income, expense, cogs]
          : [expense, income, cogs, transfer, other];
    const all = this.store.categories();
    return order
      .flatMap((g) =>
        g.kind === 'expense'
          ? EXPENSE_SUBGROUPS.map((sub) => ({
              kind: `expense:${sub.id}`,
              label: `Expenses: ${sub.label}`,
              items: cats.filter(
                (c) => categoryGroup(c) === 'expense' && expenseSubgroup(c, all) === sub.id,
              ),
            }))
          : [{ ...g, items: cats.filter((c) => categoryGroup(c) === g.kind) }],
      )
      .filter((g) => g.items.length);
  });
}
