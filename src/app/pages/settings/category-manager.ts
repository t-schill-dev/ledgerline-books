import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import {
  CategorySource,
  categorySource,
  isRequiredCategory,
  sortCategories,
} from '../../core/categories';
import { Category, CategoryKind } from '../../core/models';
import { Toast } from '../../shared/toast.service';
import { CategoryDialog } from './category-dialog';

type Show = 'on' | 'catalogue' | 'custom' | 'all';

const KINDS: { kind: CategoryKind; label: string }[] = [
  { kind: 'income', label: 'Income' },
  { kind: 'cogs', label: 'Cost of goods sold' },
  { kind: 'expense', label: 'Expenses' },
  { kind: 'non_pl', label: 'Not part of profit' },
];

const SOURCE: Record<CategorySource, [string, string]> = {
  recommended: ['Recommended', 'neutral'],
  catalogue: ['Catalogue', 'info'],
  custom: ['Custom', 'ok'],
};

/**
 * Settings → Categories: turn categories on or off, pick more from the catalogue,
 * rename them and add your own.
 */
@Component({
  selector: 'app-category-manager',
  imports: [FormsModule, CategoryDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <div>
        <h2>Categories</h2>
        <p class="sub" style="margin:2px 0 0">
          {{ onCount() }} turned on. Turn on more from the catalogue, or add your own under any tax
          line.
        </p>
      </div>
      <button class="btn primary sm" type="button" (click)="editing.set('new')">
        Add a category
      </button>
    </div>
    <div class="filters" style="margin-bottom:12px">
      <select aria-label="Show" [ngModel]="show()" (ngModelChange)="show.set($event)">
        <option value="all">All categories</option>
        <option value="on">Turned on</option>
        <option value="catalogue">Catalogue</option>
        <option value="custom">My categories</option>
      </select>
      <input
        type="search"
        aria-label="Search categories"
        placeholder="Search"
        [ngModel]="query()"
        (ngModelChange)="query.set($event)"
      />
    </div>
    @for (g of groups(); track g.kind) {
      <h3 class="cat-group">{{ g.label }}</h3>
      <div class="tbl-wrap">
        <table class="cat-table">
          <thead>
            <tr>
              <th style="width:44px"><span class="sr-only">On</span></th>
              <th>Category</th>
              <th class="hide-sm">Tax line</th>
              <th class="amt hide-sm">Deductible</th>
              <th class="amt hide-sm">Business use</th>
              <th class="amt"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (c of g.items; track c.id) {
              <tr [class.off]="!c.is_active">
                <td>
                  <input
                    type="checkbox"
                    [attr.aria-label]="(c.is_active ? 'Turn off ' : 'Turn on ') + c.name"
                    [checked]="c.is_active"
                    [disabled]="busy() === c.id || required(c)"
                    [title]="required(c) ? 'The app files into this one, so it stays on' : ''"
                    (change)="toggle(c, $any($event.target))"
                  />
                </td>
                <td>
                  <div [class.sub-cat]="!!c.parent_id">
                    {{ c.name }}
                    <span class="pill" [class]="'pill ' + source(c)[1]">{{ source(c)[0] }}</span>
                  </div>
                  @if (c.notes) {
                    <div class="sub" style="font-size:12px">{{ c.notes }}</div>
                  }
                </td>
                <td class="num hide-sm">{{ c.schedule_c_line || '–' }}</td>
                <td class="amt num hide-sm">{{ c.deductible_pct }}%</td>
                <td class="amt num hide-sm">{{ c.default_business_use_pct }}%</td>
                <td class="amt">
                  <button class="btn sm" type="button" (click)="editing.set(c)">Edit</button>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @empty {
      <div class="empty">No categories match.</div>
    }
    @if (editing()) {
      <app-category-dialog [category]="editCategory()" (closed)="editing.set(null)" />
    }`,
  styles: `
    .cat-group {
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
      margin: 16px 0 6px;
    }
    tr.off td:not(:first-child):not(:last-child) {
      color: var(--muted);
    }
    .sub-cat {
      padding-left: 18px;
      position: relative;
    }
    .sub-cat::before {
      content: '↳';
      position: absolute;
      left: 2px;
      color: var(--muted);
    }
    .pill {
      margin-left: 6px;
      font-size: 11px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
  `,
})
export class CategoryManager {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly show = signal<Show>('all');
  protected readonly query = signal('');
  protected readonly busy = signal<string | null>(null);
  protected readonly editing = signal<Category | 'new' | null>(null);
  protected readonly required = isRequiredCategory;

  protected readonly onCount = computed(
    () => this.store.categories().filter((c) => c.is_active).length,
  );

  protected readonly groups = computed(() => {
    const show = this.show();
    const q = this.query().trim().toLowerCase();
    const list = sortCategories(this.store.categories()).filter((c) => {
      if (c.code === 'uncategorized') return false;
      if (show === 'on' && !c.is_active) return false;
      if (show === 'catalogue' && categorySource(c) !== 'catalogue') return false;
      if (show === 'custom' && categorySource(c) !== 'custom') return false;
      return !q || c.name.toLowerCase().includes(q) || (c.notes ?? '').toLowerCase().includes(q);
    });
    return KINDS.map((k) => ({ ...k, items: list.filter((c) => c.kind === k.kind) })).filter(
      (g) => g.items.length,
    );
  });

  protected source(c: Category): [string, string] {
    return SOURCE[categorySource(c)];
  }

  protected editCategory(): Category | null {
    const e = this.editing();
    return e === 'new' ? null : e;
  }

  protected async toggle(c: Category, box: HTMLInputElement): Promise<void> {
    const on = box.checked;
    this.busy.set(c.id);
    try {
      await this.store.setCategoryEnabled(c, on);
      this.toast.show(on ? `${c.name} turned on` : `${c.name} turned off`);
    } catch (e) {
      box.checked = !on;
      this.toast.show(e instanceof Error ? e.message : 'Could not change the category');
    } finally {
      this.busy.set(null);
    }
  }
}
