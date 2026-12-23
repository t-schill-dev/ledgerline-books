import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import {
  CategoryGroup,
  categoryGroup,
  CategorySource,
  categorySource,
  isRequiredCategory,
  sortCategories,
} from '../../core/categories';
import { Category } from '../../core/models';
import { Toast } from '../../shared/toast.service';
import { CategoryDialog } from './category-dialog';

type Show = 'on' | 'off' | 'catalogue' | 'custom' | 'all';

const KINDS: { kind: CategoryGroup; label: string }[] = [
  { kind: 'income', label: 'Income' },
  { kind: 'cogs', label: 'Cost of goods sold' },
  { kind: 'expense', label: 'Expenses' },
  { kind: 'transfer', label: 'Transfer' },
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
        <option value="off">Turned off</option>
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
    @if (store.removedCategories().length) {
      <details style="margin:0 0 12px">
        <summary>Removed ({{ store.removedCategories().length }})</summary>
        @for (c of store.removedCategories(); track c.id) {
          <div class="row" style="justify-content:space-between;padding:4px 0">
            <span>{{ c.name }}</span>
            <button class="btn sm" type="button" (click)="restore(c)">Restore</button>
          </div>
        }
      </details>
    }
    @for (g of groups(); track g.kind) {
      <button
        type="button"
        class="cat-group"
        [attr.aria-expanded]="g.open"
        [attr.aria-controls]="'cat-' + g.kind"
        (click)="flip(g.kind)"
      >
        <span class="chev" [class.open]="g.open" aria-hidden="true">›</span>
        <span class="cat-label">{{ g.label }}</span>
        <span class="cat-count">{{ g.on }} of {{ g.total }} turned on</span>
      </button>
      @if (g.open) {
        <div class="tbl-wrap" [id]="'cat-' + g.kind">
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
                    <div>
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
                    <button
                      class="btn sm"
                      type="button"
                      (click)="deleting.set(false); editing.set(c)"
                    >
                      Edit
                    </button>
                    @if (!required(c)) {
                      <button
                        class="btn sm"
                        type="button"
                        style="color:var(--expense)"
                        (click)="deleting.set(true); editing.set(c)"
                      >
                        Delete
                      </button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    } @empty {
      <div class="empty">No categories match.</div>
    }
    @if (editing()) {
      <app-category-dialog
        [category]="editCategory()"
        [startDelete]="deleting()"
        (closed)="editing.set(null)"
      />
    }`,
  styles: `
    .cat-group {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      margin-top: 8px;
      padding: 10px 12px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--surface-2);
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .cat-group:hover {
      border-color: var(--accent);
    }
    .cat-label {
      font-size: 13px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .cat-count {
      margin-left: auto;
      font-size: 12px;
      color: var(--muted);
    }
    .chev {
      display: inline-block;
      width: 12px;
      font-size: 18px;
      line-height: 1;
      color: var(--muted);
      transition: transform 0.15s;
    }
    .chev.open {
      transform: rotate(90deg);
    }
    .tbl-wrap {
      margin-top: 6px;
    }
    tr.off td:not(:first-child):not(:last-child) {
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
  protected readonly deleting = signal(false);
  protected readonly required = isRequiredCategory;

  /** Groups the owner opened; all start closed. */
  private readonly opened = signal<ReadonlySet<CategoryGroup>>(new Set());

  protected flip(kind: CategoryGroup): void {
    this.opened.update((s) => {
      const next = new Set(s);
      if (!next.delete(kind)) next.add(kind);
      return next;
    });
  }

  protected readonly onCount = computed(
    () => this.store.categories().filter((c) => c.is_active && c.code !== 'uncategorized').length,
  );

  protected readonly groups = computed(() => {
    const show = this.show();
    const q = this.query().trim().toLowerCase();
    const list = sortCategories(this.store.categories()).filter((c) => {
      if (c.code === 'uncategorized') return false;
      if (show === 'on' && !c.is_active) return false;
      if (show === 'off' && c.is_active) return false;
      if (show === 'catalogue' && categorySource(c) !== 'catalogue') return false;
      if (show === 'custom' && categorySource(c) !== 'custom') return false;
      return !q || c.name.toLowerCase().includes(q) || (c.notes ?? '').toLowerCase().includes(q);
    });
    // A search opens every group so matches aren't hidden.
    const opened = this.opened();
    const all = this.store.categories().filter((c) => c.code !== 'uncategorized');
    return KINDS.map((k) => {
      const ofKind = all.filter((c) => categoryGroup(c) === k.kind);
      return {
        ...k,
        items: list.filter((c) => categoryGroup(c) === k.kind),
        open: !!q || opened.has(k.kind),
        on: ofKind.filter((c) => c.is_active).length,
        total: ofKind.length,
      };
    }).filter((g) => g.items.length);
  });

  protected source(c: Category): [string, string] {
    return SOURCE[categorySource(c)];
  }

  protected editCategory(): Category | null {
    const e = this.editing();
    return e === 'new' ? null : e;
  }

  protected async restore(c: Category): Promise<void> {
    try {
      await this.store.restoreCategory(c);
      this.toast.show(`${c.name} restored, turned off`);
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Could not restore the category');
    }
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
