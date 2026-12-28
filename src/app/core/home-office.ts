import { HomeLine, HomeOfficeMonth, HomeOfficePlan, Transaction } from './models';

/** Simplified method: $5 for each square foot of office, up to 300 square feet. */
export const SIMPLIFIED_RATE = 5;
export const SIMPLIFIED_MAX_SQFT = 300;

export const HOME_LINES: { key: HomeLine; label: string; est: keyof HomeOfficeMonth }[] = [
  { key: 'rent', label: 'Rent or mortgage interest', est: 'est_rent' },
  { key: 'utilities', label: 'Utilities (water, gas, electric)', est: 'est_utilities' },
  { key: 'other', label: 'Internet and renters insurance', est: 'est_other' },
];

export function emptyMonths(): HomeOfficeMonth[] {
  return Array.from({ length: 12 }, () => ({
    in_business: true,
    est_rent: 0,
    est_utilities: 0,
    est_other: 0,
  }));
}

/** Always twelve months, whatever was saved. */
export function normalizeMonths(months: readonly Partial<HomeOfficeMonth>[]): HomeOfficeMonth[] {
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
  return Array.from({ length: 12 }, (_, i) => ({
    in_business: months[i]?.in_business ?? true,
    est_rent: num(months[i]?.est_rent),
    est_utilities: num(months[i]?.est_utilities),
    est_other: num(months[i]?.est_other),
  }));
}

/** The share of the home used for the business, 0 to 1. */
export function homeShare(office: number, home: number): number {
  if (!(office > 0) || !(home > 0)) return 0;
  return Math.min(office / home, 1);
}

export interface HomeOfficeLineMonth {
  estimated: number;
  actual: number;
  /** The amount used: what was billed if anything was, otherwise the estimate. */
  used: number;
  /** True when `used` is the billed amount. */
  billed: boolean;
}

export interface HomeOfficeMonthRow {
  month: number;
  inBusiness: boolean;
  lines: Record<HomeLine, HomeOfficeLineMonth>;
  estimatedTotal: number;
  actualTotal: number;
  usedTotal: number;
  /** Used total times the business share (actual method). */
  deductible: number;
}

export interface HomeOfficeYear {
  method: 'actual' | 'simplified';
  share: number;
  rows: HomeOfficeMonthRow[];
  monthsInBusiness: number;
  /** Counting billed amounts, and estimates for months not billed yet. */
  deduction: number;
  /** Counting billed amounts only: what the worksheet for the CPA is built from. */
  actualDeduction: number;
  /** Counting estimates only. */
  estimatedDeduction: number;
  /** Tagged bills dated in a month marked "not in business" (not counted). */
  skippedBilled: number;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The home office deduction for a year.
 * Actual method: each month's rent, utilities and other costs times the business share.
 * Rent and other costs are the same each month, so they use the estimate. Utilities use the
 * billed amount (transactions tagged as a home utility bill) when there is one, otherwise the estimate. Simplified method: $5 per square foot of office (max 300), by month.
 * `through` (a date) limits the count to months up to and including that date's month, so a
 * year-to-date estimate does not include months that have not happened yet.
 */
export function homeOfficeYear(
  plan: Pick<HomeOfficePlan, 'method' | 'office_sqft' | 'home_sqft' | 'months'> | null | undefined,
  ledger: readonly Transaction[],
  year: number,
  through?: string,
): HomeOfficeYear {
  const months = normalizeMonths(plan?.months ?? []);
  const share = homeShare(plan?.office_sqft ?? 0, plan?.home_sqft ?? 0);
  const method = plan?.method ?? 'actual';
  const lastMonth = through && through.startsWith(String(year)) ? Number(through.slice(5, 7)) : 12;
  const billed: Record<HomeLine, number[]> = {
    rent: Array(12).fill(0),
    utilities: Array(12).fill(0),
    other: Array(12).fill(0),
  };
  for (const t of ledger) {
    if (t.home_expense_kind !== 'utilities' || t.review_status !== 'reviewed' || t.deleted_at)
      continue;
    if (t.excluded_at || !t.txn_date.startsWith(String(year))) continue;
    if (through && t.txn_date > through) continue;
    // Bills count as money out; a refund of a bill (positive amount) takes it back.
    billed[t.home_expense_kind][Number(t.txn_date.slice(5, 7)) - 1] += -t.amount;
  }
  let skippedBilled = 0;
  const rows: HomeOfficeMonthRow[] = months.map((m, i) => {
    const lines = {} as Record<HomeLine, HomeOfficeLineMonth>;
    let estimatedTotal = 0;
    let actualTotal = 0;
    let usedTotal = 0;
    for (const l of HOME_LINES) {
      const estimated = Number(m[l.est]);
      const actual = cents(Math.max(0, billed[l.key][i]));
      const isBilled = actual > 0;
      const used = isBilled ? actual : estimated;
      lines[l.key] = { estimated, actual, used, billed: isBilled };
      estimatedTotal += estimated;
      actualTotal += actual;
      usedTotal += used;
    }
    if (!m.in_business) skippedBilled += actualTotal;
    const counts = m.in_business && i + 1 <= lastMonth;
    return {
      month: i + 1,
      inBusiness: m.in_business,
      lines,
      estimatedTotal: cents(estimatedTotal),
      actualTotal: cents(actualTotal),
      usedTotal: cents(usedTotal),
      deductible: counts ? cents(usedTotal * share) : 0,
    };
  });
  const counted = rows.filter((r) => r.inBusiness && r.month <= lastMonth);
  const monthsInBusiness = counted.length;
  let deduction: number;
  let actualDeduction: number;
  let estimatedDeduction: number;
  if (method === 'simplified') {
    const perMonth = (Math.min(plan?.office_sqft ?? 0, SIMPLIFIED_MAX_SQFT) * SIMPLIFIED_RATE) / 12;
    deduction = actualDeduction = estimatedDeduction = cents(perMonth * monthsInBusiness);
  } else {
    deduction = cents(counted.reduce((s, r) => s + r.usedTotal, 0) * share);
    actualDeduction = cents(counted.reduce((s, r) => s + r.actualTotal, 0) * share);
    estimatedDeduction = cents(counted.reduce((s, r) => s + r.estimatedTotal, 0) * share);
  }
  return {
    method,
    share,
    rows,
    monthsInBusiness,
    deduction,
    actualDeduction,
    estimatedDeduction,
    skippedBilled: cents(skippedBilled),
  };
}
