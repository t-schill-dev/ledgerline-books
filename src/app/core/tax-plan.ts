import { computed, signal } from '@angular/core';
import { BooksStore } from './books.store';
import { today } from './format';
import {
  EstPayment,
  estimateTax,
  estimatedPayments,
  safeHarbor,
  SafeHarborInputs,
  taxParams,
  withPendingIncome,
  yearFraction,
  yearTotals,
} from './tax';
import { homeOfficeYear } from './home-office';
import { depreciationForYear } from './depreciation';

/** Shown wherever tax figures appear. These are estimates, not advice, and nothing is filed. */
export const TAX_DISCLAIMER =
  'Estimates only, for your CPA to review before you pay or file. Ledgerline does not file taxes or give tax advice.';

/** Last year's tax and AGI are typed in by the owner and kept on this device, per business and year. */
function storageKey(businessId: string | undefined, year: number): string {
  return `ledgerline.safe-harbor.${businessId ?? 'none'}.${year}`;
}

function load(store: BooksStore, year: number): SafeHarborInputs {
  const empty = { priorYearTax: null, priorYearAgi: null };
  try {
    const raw = (store.isDemo ? sessionStorage : localStorage).getItem(
      storageKey(store.business()?.id, year),
    );
    if (!raw) return empty;
    const v = JSON.parse(raw) as Partial<SafeHarborInputs>;
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
    return { priorYearTax: num(v.priorYearTax), priorYearAgi: num(v.priorYearAgi) };
  } catch {
    return empty;
  }
}

/**
 * The year's tax estimate, safe harbor payments and quarterly schedule, shared by the
 * dashboard and Reports. Call from a component constructor or field initializer.
 */
export function createTaxPlan(store: BooksStore, year: () => number) {
  const asOf = computed(() => {
    const t = today();
    return year() < Number(t.slice(0, 4)) ? `${year()}-12-31` : t;
  });
  const params = computed(() =>
    taxParams(store.taxParameters(), year(), store.profile()?.filing_status ?? 'single'),
  );
  /** Home office deduction up to today: billed amounts, and the estimate for months not billed yet. */
  const homeOffice = computed(() =>
    homeOfficeYear(store.homeOfficePlan(year()), store.ledger(), year(), asOf()),
  );
  /** Depreciation on fixed assets: the months passed so far this year. */
  const depreciation = computed(() => depreciationForYear(store.fixedAssets(), year(), asOf()));
  const totals = computed(() =>
    yearTotals(
      store.ledger(),
      store.categories(),
      year(),
      asOf(),
      store.splits(),
      homeOffice().deduction,
      depreciation().throughTotal,
    ),
  );
  const estimate = computed(() =>
    estimateTax(totals(), {
      params: params(),
      asOf: asOf(),
      otherIncome: store.profile()?.other_income_estimate ?? 0,
      stateRate: store.profile()?.state_tax_rate ?? 0,
    }),
  );

  /**
   * Income agreed but not paid yet, expected this year (or overdue). Entries dated in a later year
   * are left out. It is not income until it arrives, so it is only used for the "if it all arrives"
   * view below.
   */
  const pendingIncome = computed(() => {
    const end = `${year()}-12-31`;
    return store
      .expectedIncome()
      .filter((e) => e.status === 'pending' && (!e.expected_date || e.expected_date <= end));
  });
  const pendingTotal = computed(() => pendingIncome().reduce((s, e) => s + e.amount, 0));
  const estimateIfPending = computed(() =>
    estimateTax(withPendingIncome(totals(), pendingTotal(), yearFraction(year(), asOf())), {
      params: params(),
      asOf: asOf(),
      otherIncome: store.profile()?.other_income_estimate ?? 0,
      stateRate: store.profile()?.state_tax_rate ?? 0,
    }),
  );

  // Re-read the saved numbers when the year or the business changes.
  const edits = signal<{ key: string; value: SafeHarborInputs } | null>(null);
  const key = computed(() => storageKey(store.business()?.id, year()));
  const inputs = computed<SafeHarborInputs>(() => {
    const e = edits();
    return e && e.key === key() ? e.value : load(store, year());
  });
  const setInputs = (value: SafeHarborInputs): void => {
    edits.set({ key: key(), value });
    try {
      (store.isDemo ? sessionStorage : localStorage).setItem(key(), JSON.stringify(value));
    } catch {
      // Storage can be blocked; the numbers still work for this visit.
    }
  };

  const payments = computed<EstPayment[]>(() =>
    estimatedPayments(
      store.ledger(),
      store.categories(),
      year(),
      params().dueDates[3] || `${year() + 1}-01-15`,
    ),
  );
  const harbor = computed(() =>
    safeHarbor(estimate().federalTotal, payments(), params(), inputs(), asOf()),
  );
  /** The figures come from an earlier year when this year is not on file yet. */
  const staleFigures = computed(() => params().year !== year());

  return {
    asOf,
    params,
    homeOffice,
    depreciation,
    pendingIncome,
    pendingTotal,
    estimateIfPending,
    totals,
    estimate,
    inputs,
    setInputs,
    payments,
    harbor,
    staleFigures,
  };
}

export type TaxPlan = ReturnType<typeof createTaxPlan>;
