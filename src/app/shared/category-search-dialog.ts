import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  input,
  output,
  signal,
  viewChild,
  afterNextRender,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { searchCategories } from '../core/category-search';
import { Modal } from './modal';

const KIND_LABEL: Record<string, string> = {
  income: 'Income',
  expense: 'Expense',
  cogs: 'Cost of goods sold',
  transfer: 'Transfer',
  non_pl: 'Not part of profit',
};

export interface PickerGroup {
  kind: string;
  label: string;
  items: { id: string; name: string; schedule_c_line?: string | null }[];
}

/** Search box plus the full category list. A bottom sheet on phones, a dialog on desktop. */
@Component({
  selector: 'app-category-search-dialog',
  imports: [FormsModule, Modal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-modal title="Choose a category" [sub]="forText()" (closed)="closed.emit()">
    <div class="picker">
      <input
        #box
        type="search"
        class="picker-search"
        aria-label="Search categories"
        placeholder="Search categories"
        autocomplete="off"
        [ngModel]="query()"
        (ngModelChange)="query.set($event)"
        (keydown.enter)="pickFirst($event)"
      />
      <div class="picker-list" role="listbox" aria-label="Categories">
        @for (g of shown(); track g.label) {
          <h2 class="picker-head">{{ g.label }}</h2>
          @for (c of g.items; track c.id) {
            <button
              type="button"
              role="option"
              class="picker-opt"
              [class.on]="c.id === value()"
              [attr.aria-selected]="c.id === value()"
              (click)="chosen.emit(c.id)"
            >
              <span>
                {{ c.name }}
                <small class="picker-kind">{{ c.kindLabel }}</small>
                @if (c.clash) {
                  <span class="pill warn">{{ c.clash }}</span>
                }
              </span>
              @if (c.line) {
                <small>line {{ c.line }}</small>
              }
            </button>
          }
        } @empty {
          <p class="sub" role="status">No category matches “{{ query() }}”.</p>
        }
      </div>
    </div>
  </app-modal>`,
})
export class CategorySearchDialog {
  readonly groups = input.required<PickerGroup[]>();
  /** The last few picks, shown first when nothing is typed. */
  readonly recent = input<{ id: string; name: string }[]>([]);
  readonly value = input<string | null>(null);
  readonly forText = input('');
  /** Sign of the amount being filed. A category of the opposite kind gets a warning. */
  readonly amountKind = input<'income' | 'expense' | null>(null);
  readonly chosen = output<string>();
  readonly closed = output<void>();
  protected readonly query = signal('');
  private readonly box = viewChild<ElementRef<HTMLInputElement>>('box');

  constructor() {
    afterNextRender(() => this.box()?.nativeElement.focus());
  }

  /** Fine print for each category: what kind it is, and a warning if it doesn't fit the amount. */
  private readonly kindOf = computed(() => {
    const m = new Map<string, string>();
    for (const g of this.groups()) {
      const root = g.kind.startsWith('expense') ? 'expense' : g.kind;
      for (const c of g.items) m.set(c.id, root);
    }
    return m;
  });
  private decorate<T extends { id: string }>(c: T): T & { kindLabel: string; clash: string } {
    const kind = this.kindOf().get(c.id) ?? '';
    const want = this.amountKind();
    const clash =
      want === 'expense' && kind === 'income'
        ? 'Income category on an expense'
        : want === 'income' && (kind === 'expense' || kind === 'cogs')
          ? 'Expense category on income'
          : '';
    return { ...c, kindLabel: KIND_LABEL[kind] ?? '', clash };
  }

  protected readonly shown = computed(() => {
    const q = this.query().trim();
    if (!q) {
      const r = this.recent();
      const head = r.length
        ? [
            {
              label: 'Recent',
              items: r.map((c) => this.decorate({ ...c, line: null as string | null })),
            },
          ]
        : [];
      return [
        ...head,
        ...this.groups().map((g) => ({
          label: g.label,
          items: g.items.map((c) =>
            this.decorate({ id: c.id, name: c.name, line: c.schedule_c_line ?? null }),
          ),
        })),
      ];
    }
    const flat = this.groups().flatMap((g) =>
      g.items.map((c) => ({
        id: c.id,
        name: c.name,
        group: g.label,
        line: c.schedule_c_line ?? null,
      })),
    );
    const hits = searchCategories(flat, q).map((c) => this.decorate(c));
    return hits.length ? [{ label: `${hits.length} found`, items: hits }] : [];
  });

  protected pickFirst(e: Event): void {
    e.preventDefault();
    const first = this.shown()[0]?.items[0];
    if (first && this.query().trim()) this.chosen.emit(first.id);
  }
}
