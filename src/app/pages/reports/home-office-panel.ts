import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { money, money0 } from '../../core/format';
import {
  HOME_LINES,
  homeOfficeYear,
  normalizeMonths,
  SIMPLIFIED_MAX_SQFT,
  SIMPLIFIED_RATE,
} from '../../core/home-office';
import { HomeOfficeMonth } from '../../core/models';
import { Toast } from '../../shared/toast.service';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Home office worksheet: expected (estimated) monthly home costs next to what was billed
 * (bills tagged "Home expense" in a transaction). The deduction feeds Schedule C line 30,
 * the dashboard and the tax estimate.
 */
@Component({
  selector: 'app-home-office-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="panel">
    <div class="panel-h">
      <h2>Home office</h2>
      <span class="pill neutral">Schedule C line 30</span>
    </div>
    <p class="sub" style="margin-top: 0">
      Use one method for the year. Rent and internet are the same each month, so enter them once
      with "All months". Utilities change, so enter an estimate. When a utility bill arrives, open
      it in Transactions and mark it as a home utility bill. Its billed amount replaces that month's
      estimate, and the receipt stays attached to the bill.
    </p>
    <p class="sub" style="margin-top: 0">
      Each year has its own sheet. Next year starts empty.
      @if (canCopy()) {
        <button class="btn sm" type="button" data-testid="ho-copy" (click)="copyLastYear()">
          Copy {{ year() - 1 }} amounts and square feet
        </button>
      }
    </p>
    <div class="map-grid">
      <div class="field">
        <label for="hoMethod">Method</label>
        <select id="hoMethod" [ngModel]="method()" (ngModelChange)="saveMethod($event)">
          <option value="actual">Actual expenses (share of the home)</option>
          <option value="simplified">
            Simplified (\${{ rate }} per sq ft, up to {{ maxSqft }})
          </option>
        </select>
      </div>
      <div class="field">
        <label for="hoOffice">Office square feet</label>
        <input
          id="hoOffice"
          type="number"
          min="0"
          step="1"
          [ngModel]="office()"
          (change)="saveSqft('office_sqft', $any($event.target).value)"
        />
      </div>
      <div class="field">
        <label for="hoHome">Total home square feet</label>
        <input
          id="hoHome"
          type="number"
          min="0"
          step="1"
          [ngModel]="home()"
          (change)="saveSqft('home_sqft', $any($event.target).value)"
        />
      </div>
      <div class="field">
        <span class="lbl-sm">Business share</span>
        <b data-testid="ho-share">{{ (calc().share * 100).toFixed(3) }}%</b>
      </div>
    </div>
    @if (error()) {
      <div class="err">{{ error() }}</div>
    }
    <div class="tbl-wrap">
      <table>
        <thead>
          <tr>
            <th rowspan="2">Month</th>
            <th rowspan="2">In business?</th>
            @for (l of lines; track l.key) {
              <th [attr.colspan]="l.key === 'utilities' ? 2 : 1" style="text-align: center">
                {{ l.label }}
              </th>
            }
            <th rowspan="2" class="amt">Deductible</th>
          </tr>
          <tr>
            @for (l of lines; track l.key) {
              @if (l.key === 'utilities') {
                <th class="amt">Estimate</th>
                <th class="amt">Billed</th>
              } @else {
                <th class="amt">Each month</th>
              }
            }
          </tr>
          <tr>
            <th colspan="2" scope="row">Same every month</th>
            @for (l of lines; track l.key) {
              <th [attr.colspan]="l.key === 'utilities' ? 2 : 1" class="amt">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  style="width: 88px"
                  [attr.aria-label]="l.label + ': amount for every month'"
                  [attr.data-testid]="'ho-fill-' + l.key"
                  #fill
                />
                <button
                  class="btn sm"
                  type="button"
                  [attr.data-testid]="'ho-apply-' + l.key"
                  (click)="applyAll(l.est, fill.value)"
                >
                  All months
                </button>
              </th>
            }
            <th></th>
          </tr>
        </thead>
        <tbody>
          @for (r of calc().rows; track r.month) {
            <tr [attr.data-testid]="'ho-row-' + r.month">
              <td>{{ monthName(r.month) }}</td>
              <td>
                <input
                  type="checkbox"
                  [checked]="r.inBusiness"
                  [attr.aria-label]="monthName(r.month) + ' counts toward the home office'"
                  (change)="toggle(r.month, $any($event.target).checked)"
                />
              </td>
              @for (l of lines; track l.key) {
                <td class="amt">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    style="width: 88px"
                    [attr.aria-label]="l.label + ' estimate for ' + monthName(r.month)"
                    [ngModel]="r.lines[l.key].estimated"
                    (change)="setEstimate(r.month, l.est, $any($event.target).value)"
                  />
                </td>
                @if (l.key === 'utilities') {
                  <td class="amt num">
                    {{ r.lines[l.key].billed ? money(r.lines[l.key].actual) : '' }}
                  </td>
                }
              }
              <td class="amt num">{{ money(r.deductible) }}</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
    <div class="grid" style="margin-top: 10px">
      <div>
        <div class="sub">Deduction used in the tax estimate and Schedule C</div>
        <b class="num" data-testid="ho-deduction">{{ money(calc().deduction) }}</b>
      </div>
      <div>
        <div class="sub">From billed amounts only</div>
        <b class="num" data-testid="ho-actual">{{ money(calc().actualDeduction) }}</b>
      </div>
      <div>
        <div class="sub">If every month matches its estimate</div>
        <b class="num" data-testid="ho-estimated">{{ money(calc().estimatedDeduction) }}</b>
      </div>
    </div>
    @if (calc().skippedBilled > 0) {
      <div class="callout" style="margin-top: 10px">
        {{ money0(calc().skippedBilled) }} of billed home costs fall in months marked "not in
        business", so they are not counted.
      </div>
    }
    @if (homeOfficeCategoryUsed()) {
      <div class="callout" style="margin-top: 10px">
        You also have transactions in the "Business use of home" category. This worksheet is added
        to them, so check that the same costs are not in both.
      </div>
    }
    <p class="sub" style="font-size: 12px; margin-top: 8px">
      A worksheet for your CPA, not Form 8829. The deduction is limited by your business income, and
      a home you own adds depreciation and other rules. Ask your CPA to confirm.
    </p>
  </div>`,
})
export class HomeOfficePanel {
  readonly year = input.required<number>();
  private readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly money0 = money0;
  protected readonly lines = HOME_LINES;
  protected readonly rate = SIMPLIFIED_RATE;
  protected readonly maxSqft = SIMPLIFIED_MAX_SQFT;
  protected readonly error = signal('');

  private readonly plan = computed(() => this.store.homeOfficePlan(this.year()));
  protected readonly method = computed(() => this.plan()?.method ?? 'actual');
  protected readonly office = computed(() => this.plan()?.office_sqft ?? 0);
  protected readonly home = computed(() => this.plan()?.home_sqft ?? 0);
  protected readonly calc = computed(() =>
    homeOfficeYear(this.plan(), this.store.ledger(), this.year()),
  );
  protected readonly homeOfficeCategoryUsed = computed(() => {
    const id = this.store.categoryByCode().get('home_office')?.id;
    return (
      !!id &&
      this.store
        .ledger()
        .some((t) => t.category_id === id && t.txn_date.startsWith(String(this.year())))
    );
  });

  protected monthName(m: number): string {
    return MONTHS[m - 1];
  }

  private async save(patch: Parameters<BooksStore['saveHomeOfficePlan']>[1]): Promise<void> {
    this.error.set('');
    try {
      await this.store.saveHomeOfficePlan(this.year(), patch);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not save the home office settings');
      this.toast.show('Not saved');
    }
  }

  private months(): HomeOfficeMonth[] {
    return normalizeMonths(this.plan()?.months ?? []);
  }

  protected saveMethod(method: 'actual' | 'simplified'): Promise<void> {
    return this.save({ method });
  }

  protected saveSqft(field: 'office_sqft' | 'home_sqft', raw: string): Promise<void> {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) {
      this.error.set('Square feet must be zero or more.');
      return Promise.resolve();
    }
    return this.save({ [field]: n });
  }

  /** The previous year's sheet, when this year has no amounts yet. */
  private readonly prev = computed(() => this.store.homeOfficePlan(this.year() - 1));
  protected readonly canCopy = computed(() => {
    const p = this.prev();
    if (!p) return false;
    const cur = this.plan();
    return !cur || (cur.months ?? []).every((m) => !m.est_rent && !m.est_utilities && !m.est_other);
  });

  protected copyLastYear(): Promise<void> {
    const p = this.prev();
    if (!p) return Promise.resolve();
    return this.save({
      method: p.method,
      office_sqft: p.office_sqft,
      home_sqft: p.home_sqft,
      months: normalizeMonths(p.months ?? []),
    });
  }

  protected applyAll(key: keyof HomeOfficeMonth, raw: string): Promise<void> {
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n) || n < 0) {
      this.error.set('Amounts must be zero or more.');
      return Promise.resolve();
    }
    const months = this.months().map((m) => ({ ...m, [key]: n }));
    return this.save({ months });
  }

  protected toggle(month: number, on: boolean): Promise<void> {
    const months = this.months();
    months[month - 1] = { ...months[month - 1], in_business: on };
    return this.save({ months });
  }

  protected setEstimate(month: number, key: keyof HomeOfficeMonth, raw: string): Promise<void> {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) {
      this.error.set('Amounts must be zero or more.');
      return Promise.resolve();
    }
    const months = this.months();
    months[month - 1] = { ...months[month - 1], [key]: n };
    return this.save({ months });
  }
}
