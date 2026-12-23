import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../core/books.store';
import { CategoryGroup, categoryGroup } from '../core/categories';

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
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<select
    [id]="selectId()"
    [attr.aria-label]="label()"
    [ngModel]="value()"
    (ngModelChange)="value.set($event)"
  >
    @if (!value()) {
      <option [ngValue]="null">Choose a category</option>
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
  </select>`,
  styles: ':host{display:contents}',
})
export class CategorySelect {
  readonly value = model<string | null>(null);
  readonly selectId = input<string | null>(null);
  readonly label = input('Category');
  /** Put income or expense categories first for the sign of the amount. */
  readonly preferKind = input<'income' | 'expense' | 'transfer' | null>(null);
  private readonly store = inject(BooksStore);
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
    return order
      .map((g) => ({ ...g, items: cats.filter((c) => categoryGroup(c) === g.kind) }))
      .filter((g) => g.items.length);
  });
}
