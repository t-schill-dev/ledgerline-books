import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Icon } from '../../layout/icon';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { downloadCsv } from '../../core/csv-export';
import { longDate, money, money0, shortDate, today } from '../../core/format';
import { postings } from '../../core/splits';
import { necDueDate, scheduleC, taxParams, vendors1099 } from '../../core/tax';
import { createTaxPlan } from '../../core/tax-plan';
import { homeOfficeYear } from '../../core/home-office';
import { depreciationForYear } from '../../core/depreciation';
import { FixedAssetsPanel } from './fixed-assets-panel';
import { PendingIncomePanel } from './pending-income-panel';
import { PageHead } from '../../layout/page-head';
import { SafeHarborPanel } from '../dashboard/safe-harbor';
import { HomeOfficePanel } from './home-office-panel';
import { Toast } from '../../shared/toast.service';

/** Schedule C summary, 1099-NEC vendors, mileage log and an export for the accountant. */
@Component({
  selector: 'app-reports',
  imports: [
    FormsModule,
    Icon,
    PageHead,
    SafeHarborPanel,
    HomeOfficePanel,
    FixedAssetsPanel,
    PendingIncomePanel,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reports.html',
})
export class Reports {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly money0 = money0;
  protected readonly shortDate = shortDate;
  protected readonly longDate = longDate;

  private readonly thisYear = Number(today().slice(0, 4));
  protected readonly years = computed(() => {
    const ys = new Set([this.thisYear]);
    this.store.ledger().forEach((t) => ys.add(Number(t.txn_date.slice(0, 4))));
    return [...ys].sort((a, b) => b - a);
  });
  protected readonly year = signal(this.thisYear);
  protected readonly plan = createTaxPlan(this.store, () => this.year());
  protected readonly params = computed(() =>
    taxParams(
      this.store.taxParameters(),
      this.year(),
      this.store.profile()?.filing_status ?? 'single',
    ),
  );
  protected readonly method = computed(() =>
    this.store.business()?.accounting_method === 'accrual' ? 'Accrual basis' : 'Cash basis',
  );

  /** The year's home office worksheet: billed amounts, and estimates for months not billed yet. */
  protected readonly homeYear = computed(() =>
    homeOfficeYear(this.store.homeOfficePlan(this.year()), this.store.ledger(), this.year()),
  );
  protected readonly depreciationYear = computed(() =>
    depreciationForYear(this.store.fixedAssets(), this.year()),
  );
  protected readonly schedule = computed(() =>
    scheduleC(
      this.store.ledger(),
      this.store.categories(),
      this.year(),
      this.store.splits(),
      this.homeYear().deduction,
      this.depreciationYear().total,
    ),
  );
  protected readonly incomeLines = computed(() =>
    this.schedule().lines.filter((l) => ['1', '2', '4', '6'].includes(l.line)),
  );
  protected readonly expenseLines = computed(() =>
    this.schedule().lines.filter((l) => !['1', '2', '4', '6', '30'].includes(l.line)),
  );
  protected readonly homeOffice = computed(
    () => this.schedule().lines.find((l) => l.line === '30')?.amount ?? 0,
  );
  protected readonly mealsPct = computed(
    () => this.store.categoryByCode().get('meals')?.deductible_pct ?? 0,
  );
  protected readonly pending = computed(
    () => this.store.reviewQueue().filter((t) => t.txn_date.startsWith(String(this.year()))).length,
  );

  protected readonly vendors = computed(() =>
    vendors1099(
      this.store.ledger(),
      this.store.categories(),
      this.store.files(),
      this.year(),
      this.params().nec1099Threshold,
      this.store.splits(),
    ),
  );
  protected readonly necDue = computed(() => necDueDate(this.store.taxParameters(), this.year()));

  // ------------------------------------------------------------ mileage
  protected readonly trips = computed(() =>
    this.store
      .trips()
      .filter((t) => t.trip_date.startsWith(String(this.year())))
      .sort((a, b) => b.trip_date.localeCompare(a.trip_date)),
  );
  protected readonly miles = computed(() => this.trips().reduce((s, t) => s + t.miles, 0));
  protected readonly mileageDeduction = computed(() =>
    this.trips().reduce((s, t) => s + t.miles * t.rate_per_mile, 0),
  );
  protected readonly logging = signal(false);
  protected readonly trip = signal({ date: today(), purpose: '', from: '', to: '', miles: '' });
  protected readonly carExpenses = computed(
    () => this.schedule().lines.find((l) => l.line === '9')?.amount ?? 0,
  );

  protected setTrip(patch: Partial<ReturnType<typeof this.trip>>): void {
    this.trip.update((t) => ({ ...t, ...patch }));
  }

  protected async saveTrip(): Promise<void> {
    const t = this.trip();
    const miles = Number(t.miles);
    if (!t.purpose.trim() || !(miles > 0)) {
      this.toast.show('Add the business purpose and the miles driven');
      return;
    }
    const rate = taxParams(
      this.store.taxParameters(),
      Number(t.date.slice(0, 4)),
      'single',
    ).mileageRate;
    await this.store.addTrip({
      trip_date: t.date,
      purpose: t.purpose.trim(),
      from_location: t.from.trim() || null,
      to_location: t.to.trim() || null,
      miles,
      rate_per_mile: rate,
    });
    this.trip.set({ date: t.date, purpose: '', from: '', to: '', miles: '' });
    this.logging.set(false);
    this.toast.show(`Trip logged: ${miles} miles, ${money(miles * rate)}`);
  }

  protected async deleteTrip(id: string): Promise<void> {
    await this.store.deleteTrip(id);
    this.toast.show('Trip deleted');
  }

  // ------------------------------------------------------------ export
  protected exportScheduleC(): void {
    const s = this.schedule();
    const fmt = (l: { line: string; label: string; amount: number }) => [
      l.line,
      l.label,
      l.amount.toFixed(2),
    ];
    // Same order as the form: income, line 7, expenses, line 28, home office, line 31.
    const rows: (string | number)[][] = [
      ...this.incomeLines().map(fmt),
      ['7', 'Gross income', s.grossIncome.toFixed(2)],
      ...this.expenseLines().map(fmt),
      ['28', 'Total expenses', s.totalExpenses.toFixed(2)],
    ];
    if (this.homeOffice()) rows.push(['30', 'Business use of home', this.homeOffice().toFixed(2)]);
    rows.push(['31', 'Net profit', s.netProfit.toFixed(2)]);
    if (this.miles())
      rows.push(['', `Mileage log: ${this.miles()} miles`, this.mileageDeduction().toFixed(2)]);
    downloadCsv(`Schedule-C-${this.year()}.csv`, ['Line', 'Description', 'Amount'], rows);
  }

  protected exportTransactions(): void {
    const y = String(this.year());
    const rows = postings(
      this.store
        .ledger()
        .filter((t) => t.txn_date.startsWith(y))
        .sort((a, b) => a.txn_date.localeCompare(b.txn_date)),
      this.store.splits(),
    ).map((p) => {
      const t = p.txn;
      const c = this.store.categoryById().get(p.category_id ?? '');
      return [
        t.txn_date,
        this.store.accountLabel(t.account_id),
        t.payee_name,
        t.description_raw,
        c?.name ?? 'Uncategorized',
        c?.schedule_c_line ?? '',
        p.amount.toFixed(2),
        p.business_use_pct,
        t.review_status === 'reviewed' ? 'Reviewed' : 'Needs review',
        p.memo,
        t.is_split ? 'Split line' : '',
        this.store
          .filesFor(t.id)
          .map((f) => f.file_name)
          .join('; '),
      ];
    });
    downloadCsv(
      `Transactions-${y}.csv`,
      [
        'Date',
        'Account',
        'Payee',
        'Bank description',
        'Category',
        'Schedule C line',
        'Amount',
        'Business use %',
        'Status',
        'Notes',
        'Split',
        'Receipts',
      ],
      rows,
    );
  }
}
