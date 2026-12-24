import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { longDate, money, money0, today } from '../../core/format';
import { FilingStatus } from '../../core/models';
import {
  breakdown,
  estimateTax,
  necDueDate,
  taxParams,
  timeframeStart,
  Timeframe,
  vendors1099,
  yearTotals,
} from '../../core/tax';
import { createTaxPlan, TAX_DISCLAIMER } from '../../core/tax-plan';
import { PageHead } from '../../layout/page-head';
import { SafeHarborPanel } from './safe-harbor';
import { MonthChart } from './month-chart';

/** Year-to-date picture: income, expenses, profit, cash, tax estimate and what needs attention. */
@Component({
  selector: 'app-dashboard',
  imports: [FormsModule, RouterLink, PageHead, MonthChart, SafeHarborPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard.html',
})
export class Dashboard {
  protected readonly store = inject(BooksStore);
  protected readonly money = money;
  protected readonly money0 = money0;
  protected readonly longDate = longDate;

  protected readonly asOf = today();
  protected readonly year = Number(this.asOf.slice(0, 4));
  protected readonly plan = createTaxPlan(this.store, () => this.year);
  protected readonly disclaimer = TAX_DISCLAIMER;
  protected readonly statuses: [FilingStatus, string][] = [
    ['single', 'Single'],
    ['mfj', 'Married filing jointly'],
    ['mfs', 'Married filing separately'],
    ['hoh', 'Head of household'],
  ];
  private readonly filingOverride = signal<FilingStatus | null>(null);
  protected readonly filing = computed(
    () => this.filingOverride() ?? this.store.profile()?.filing_status ?? 'single',
  );

  protected readonly greeting = computed(() => {
    const h = new Date().getHours();
    const part = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    const name = this.store.business()?.legal_name;
    return name ? `${part}, ${name}` : part;
  });
  protected readonly subtitle = `Year to date, Jan 1 to ${longDate(this.asOf)}`;

  protected readonly totals = computed(() =>
    yearTotals(
      this.store.ledger(),
      this.store.categories(),
      this.year,
      this.asOf,
      this.store.splits(),
    ),
  );
  protected readonly params = computed(() =>
    taxParams(this.store.taxParameters(), this.year, this.filing()),
  );
  protected readonly tax = computed(() => {
    const p = this.store.profile();
    return estimateTax(this.totals(), {
      params: this.params(),
      asOf: this.asOf,
      otherIncome: p?.other_income_estimate ?? 0,
      stateRate: p?.state_tax_rate ?? 0,
    });
  });
  protected readonly months = computed(() =>
    this.totals().byMonth.slice(0, Number(this.asOf.slice(5, 7))),
  );
  protected readonly owed = this.store.owed;
  protected readonly owedTotal = computed(() => this.owed().reduce((s, t) => s - t.amount, 0));
  protected readonly slide = signal(0);
  protected readonly timeframe = signal<Timeframe>('ytd');
  protected readonly timeframes: [Timeframe, string][] = [
    ['month', 'This month'],
    ['quarter', 'This quarter'],
    ['ytd', 'Year to date'],
    ['last12', 'Last 12 months'],
  ];
  private readonly split = computed(() =>
    breakdown(
      this.store.ledger(),
      this.store.categories(),
      timeframeStart(this.timeframe(), this.asOf),
      this.asOf,
      this.store.splits(),
    ),
  );
  private static bars(rows: { label: string; amount: number }[]) {
    const top = rows.slice(0, 8);
    const max = top[0]?.amount || 1;
    return top.map((r) => ({ ...r, pct: (r.amount / max) * 100 }));
  }
  protected readonly incomeRows = computed(() => Dashboard.bars(this.split().income));
  protected readonly expenseRows = computed(() => Dashboard.bars(this.split().expenses));
  protected readonly top = computed(() => {
    const rows = this.totals().byCategory.slice(0, 6);
    const max = rows[0]?.amount || 1;
    return rows.map((r) => ({ ...r, pct: (r.amount / max) * 100 }));
  });
  protected readonly accounts = computed(() =>
    this.store
      .accounts()
      .filter((a) => a.is_active)
      .map((a) => ({ a, balance: this.store.balance(a.id) })),
  );
  protected readonly cash = computed(() => this.accounts().reduce((s, x) => s + x.balance, 0));
  protected readonly contractors = computed(() =>
    vendors1099(
      this.store.ledger(),
      this.store.categories(),
      this.store.files(),
      this.year,
      this.params().nec1099Threshold,
      this.store.splits(),
    ).filter((v) => v.needsForm),
  );
  protected readonly necDue = necDueDate(this.store.taxParameters(), this.year);
  protected readonly empty = computed(() => !this.store.ledger().length);

  protected setFiling(s: FilingStatus): void {
    this.filingOverride.set(s);
    void this.store.updateProfile({ filing_status: s });
  }

  /** 0.22 -> "22%", 0.9235 -> "92.35%". */
  protected pct(n: number): string {
    return `${+(n * 100).toFixed(2)}%`;
  }
}
