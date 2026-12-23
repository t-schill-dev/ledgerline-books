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
import { BooksStore } from '../../core/books.store';
import {
  categoryNameProblem,
  EXPENSE_SUBGROUPS,
  ExpenseSubgroup,
  parentChoices,
  isRequiredCategory,
  sortCategories,
} from '../../core/categories';
import { Category } from '../../core/models';
import { Modal } from '../../shared/modal';
import { Toast } from '../../shared/toast.service';

const KIND_LABEL: Record<Category['kind'], string> = {
  income: 'Income',
  cogs: 'Cost of goods sold',
  expense: 'Expense',
  non_pl: 'Not part of profit',
};

/**
 * Add a custom category, or edit one. A standard category keeps its tax line and
 * deductible share; only its name and default business-use share change.
 */
@Component({
  selector: 'app-category-dialog',
  imports: [FormsModule, Modal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal [title]="title()" [sub]="subtitle()" (closed)="closed.emit()">
    <div class="field">
      <label for="cName">Name</label>
      <input
        id="cName"
        [ngModel]="name()"
        (ngModelChange)="name.set($event); error.set('')"
        [placeholder]="base()?.name ?? 'For example: Drone parts'"
        autocomplete="off"
      />
    </div>
    @if (!category()) {
      <div class="field">
        <label for="cParent">Reports under</label>
        <select id="cParent" [ngModel]="parentId()" (ngModelChange)="pickParent($event)">
          <option [ngValue]="null">Choose a tax line</option>
          @for (p of parents(); track p.id) {
            <option [ngValue]="p.id">
              {{ p.name }}{{ p.schedule_c_line ? ' · ' + lineLabel(p) : '' }}
            </option>
          }
        </select>
      </div>
    }
    @if (custom() && isExpense()) {
      <div class="field">
        <label for="cGroup">Show in dropdowns under</label>
        <select id="cGroup" [ngModel]="subgroup()" (ngModelChange)="subgroup.set($event)">
          <option [ngValue]="null">Same group as the category it reports under</option>
          @for (g of subgroups; track g.id) {
            <option [ngValue]="g.id">{{ g.label }}</option>
          }
        </select>
      </div>
    }
    @if (taxLine()) {
      <div class="callout">{{ taxLine() }}</div>
    }
    <div class="g-2e grid" style="gap:12px">
      <div class="field">
        <label for="cDed">Deductible share (%)</label>
        <input
          id="cDed"
          type="number"
          min="0"
          max="100"
          [disabled]="!custom()"
          [ngModel]="deductible()"
          (ngModelChange)="deductible.set($event)"
        />
      </div>
      <div class="field">
        <label for="cUse">Default business use (%)</label>
        <input
          id="cUse"
          type="number"
          min="0"
          max="100"
          [ngModel]="businessUse()"
          (ngModelChange)="businessUse.set($event)"
        />
      </div>
    </div>
    @if (custom()) {
      <div class="field">
        <label for="cNotes">Notes</label>
        <input
          id="cNotes"
          [ngModel]="notes()"
          (ngModelChange)="notes.set($event)"
          placeholder="Optional: what goes here"
        />
      </div>
    } @else if (base()?.notes) {
      <p class="sub" style="margin:0">{{ base()?.notes }}</p>
    }
    @if (usage()) {
      <p class="sub" style="margin:0">{{ usage() }}</p>
    }
    @if (confirming() && !moving()) {
      <p class="err" style="margin:0">
        {{ category()?.is_system ? 'Remove' : 'Delete' }} “{{ category()?.name }}”? Nothing uses
        it.{{ category()?.is_system ? ' You can bring it back from the Removed list.' : '' }}
      </p>
    }
    @if (moving()) {
      <div class="field">
        <label for="cMove">Move everything that uses it to</label>
        <select id="cMove" [ngModel]="moveTo()" (ngModelChange)="moveTo.set($event)">
          <option [ngValue]="null">Choose a {{ kindLabel() }} category</option>
          @for (m of moveTargets(); track m.id) {
            <option [ngValue]="m.id">{{ m.name }}</option>
          }
        </select>
      </div>
    }
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="row" style="justify-content:space-between">
      @if (canDelete()) {
        <button
          class="btn"
          type="button"
          style="color:var(--expense)"
          [disabled]="busy()"
          (click)="remove()"
        >
          {{ moving() ? 'Delete and move' : confirming() ? 'Yes, delete' : 'Delete' }}
        </button>
      } @else if (category() && renamed()) {
        <button class="btn ghost" type="button" (click)="name.set(base()!.name)">
          Use the standard name
        </button>
      } @else {
        <span></span>
      }
      <div class="row">
        <button class="btn" type="button" (click)="closed.emit()">Cancel</button>
        <button class="btn primary" type="button" [disabled]="busy()" (click)="save()">
          {{ category() ? 'Save' : 'Add category' }}
        </button>
      </div>
    </div>
  </app-modal>`,
})
export class CategoryDialog implements OnInit {
  /** The category to edit; null adds a new one. */
  readonly category = input<Category | null>(null);
  /** Open straight into the delete step. */
  readonly startDelete = input(false);
  readonly closed = output<void>();
  private readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);

  protected readonly name = signal('');
  protected readonly parentId = signal<string | null>(null);
  protected readonly deductible = signal<number | null>(100);
  protected readonly businessUse = signal<number | null>(100);
  protected readonly notes = signal('');
  protected readonly moving = signal(false);
  /** The owner pressed Delete and has not yet confirmed. */
  protected readonly confirming = signal(false);
  protected readonly moveTo = signal<string | null>(null);
  protected readonly subgroup = signal<ExpenseSubgroup | null>(null);
  protected readonly subgroups = EXPENSE_SUBGROUPS;
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected readonly parents = computed(() => parentChoices(this.store.categories()));
  protected readonly kindLabel = computed(() =>
    KIND_LABEL[this.category()?.kind ?? 'expense'].toLowerCase(),
  );
  /** Categories this one's items can move to: same kind, on, not itself. */
  protected readonly moveTargets = computed(() => {
    const c = this.category();
    if (!c) return [];
    return sortCategories(
      this.store.categories().filter((x) => x.id !== c.id && x.kind === c.kind && x.is_active),
    );
  });
  protected readonly isExpense = computed(() => {
    const c = this.category() ?? this.parents().find((p) => p.id === this.parentId());
    return c?.kind === 'expense';
  });
  protected readonly canDelete = computed(() => {
    const c = this.category();
    return !!c && !(c.is_system && isRequiredCategory(c));
  });
  protected readonly custom = computed(() => !this.category()?.is_system);
  /** The stored row of a standard category, with its standard name. */
  protected readonly base = computed(() => {
    const c = this.category();
    return c?.is_system ? (this.store.categoryRows().find((r) => r.id === c.id) ?? null) : null;
  });
  protected readonly renamed = computed(() => {
    const b = this.base();
    return !!b && this.name().trim() !== b.name;
  });

  protected readonly title = computed(() =>
    this.category() ? `Edit ${this.category()!.name}` : 'Add a category',
  );
  protected readonly subtitle = computed(() =>
    !this.category()
      ? 'Your own category reports on the tax line you pick, so reports and the tax estimate stay right.'
      : this.custom()
        ? 'Your own category.'
        : 'A standard category. Its tax line and deductible share follow IRS rules, so only the name and default business use change.',
  );

  protected readonly taxLine = computed(() => {
    const c = this.category() ?? this.parents().find((p) => p.id === this.parentId());
    if (!c) return '';
    const where = c.schedule_c_line ? this.lineLabel(c) : 'no tax line';
    return `${KIND_LABEL[c.kind]} · ${where}`;
  });

  protected readonly usage = computed(() => {
    const c = this.category();
    if (!c) return '';
    const u = this.store.categoryUsage(c.id);
    const parts = [
      u.transactions && `${u.transactions} transaction${u.transactions > 1 ? 's' : ''}`,
      u.rules && `${u.rules} rule${u.rules > 1 ? 's' : ''}`,
      u.files && `${u.files} file${u.files > 1 ? 's' : ''}`,
    ].filter(Boolean);
    return parts.length ? `Used by ${parts.join(', ')}.` : '';
  });

  ngOnInit(): void {
    const c = this.category();
    if (!c) return;
    this.name.set(c.name);
    this.deductible.set(c.deductible_pct);
    this.businessUse.set(c.default_business_use_pct);
    this.notes.set(c.notes ?? '');
    this.subgroup.set(c.subgroup ?? null);
    if (this.startDelete() && !(c.is_system && isRequiredCategory(c))) this.askToDelete(c);
  }

  protected lineLabel(c: Category): string {
    const l = c.schedule_c_line ?? '';
    return /^\d/.test(l) ? `Schedule C line ${l}` : l;
  }

  protected pickParent(id: string | null): void {
    this.parentId.set(id);
    this.error.set('');
    const p = this.parents().find((x) => x.id === id);
    if (!p) return;
    this.deductible.set(p.deductible_pct);
    this.businessUse.set(p.default_business_use_pct);
  }

  protected async save(): Promise<void> {
    const c = this.category();
    const name = this.name().trim() || (this.base()?.name ?? '');
    const problem =
      categoryNameProblem(name, this.store.categories(), c?.id ?? null) ??
      pctProblem('Deductible share', this.deductible()) ??
      pctProblem('Default business use', this.businessUse()) ??
      (!c && !this.parentId() ? 'Choose where the category reports' : null);
    if (problem) return this.error.set(problem);
    this.busy.set(true);
    this.error.set('');
    try {
      if (c) {
        await this.store.updateCategory(c, {
          name,
          default_business_use_pct: Number(this.businessUse()),
          ...(this.custom()
            ? {
                deductible_pct: Number(this.deductible()),
                notes: this.notes().trim() || null,
                subgroup: this.isExpense() ? this.subgroup() : null,
              }
            : {}),
        });
        this.toast.show(`${name} saved`);
      } else {
        await this.store.addCategory({
          name,
          parent_id: this.parentId()!,
          deductible_pct: Number(this.deductible()),
          default_business_use_pct: Number(this.businessUse()),
          notes: this.notes(),
          subgroup: this.isExpense() ? this.subgroup() : null,
        });
        this.toast.show(`${name} added`);
      }
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save the category');
    } finally {
      this.busy.set(false);
    }
  }

  /** First step of a delete: show what will happen and wait for the owner to confirm. */
  private askToDelete(c: Category): void {
    const u = this.store.categoryUsage(c.id);
    // In use: ask where its items should go before anything is deleted.
    this.moving.set(!!(u.transactions || u.rules || u.files));
    this.confirming.set(true);
    this.error.set('');
  }

  protected async remove(): Promise<void> {
    const c = this.category();
    if (!c) return;
    if (!this.confirming()) return this.askToDelete(c);
    const u = this.store.categoryUsage(c.id);
    const used = !!(u.transactions || u.rules || u.files);
    if (used && !this.moveTo()) return this.error.set('Choose the category to move its items to.');
    this.busy.set(true);
    try {
      await this.store.deleteCategory(c, this.moveTo());
      this.toast.show(`${c.name} deleted`);
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not delete the category');
    } finally {
      this.busy.set(false);
    }
  }
}

function pctProblem(label: string, v: number | null): string | null {
  const n = Number(v);
  return v === null || (v as unknown) === '' || !Number.isFinite(n) || n < 0 || n > 100
    ? `${label} must be between 0 and 100`
    : null;
}
