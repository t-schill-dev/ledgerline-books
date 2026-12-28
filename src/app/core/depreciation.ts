import { FixedAsset } from './models';

/** MACRS 5-year property, half-year convention: the share of the basis taken in each year. */
export const MACRS_5 = [0.2, 0.32, 0.192, 0.1152, 0.1152, 0.0576] as const;

/** Equipment at or under this cost can usually be expensed in one go (de minimis safe harbor). */
export const DE_MINIMIS = 2500;

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * What can be depreciated: the lower of cost and the value on the day it went into business use
 * (for an item bought personally earlier), times the business-use share.
 */
export function depreciableBasis(
  a: Pick<FixedAsset, 'cost' | 'fmv_at_service' | 'business_use_pct'>,
): number {
  const base = a.fmv_at_service == null ? a.cost : Math.min(a.cost, a.fmv_at_service);
  return cents((base * a.business_use_pct) / 100);
}

export interface DepreciationYear {
  year: number;
  amount: number;
}

/** The yearly amounts for the asset's whole life, starting with the year it was placed in service. */
export function depreciationSchedule(
  a: Pick<
    FixedAsset,
    'cost' | 'fmv_at_service' | 'business_use_pct' | 'placed_in_service' | 'method'
  >,
): DepreciationYear[] {
  const start = Number(a.placed_in_service.slice(0, 4));
  const basis = depreciableBasis(a);
  if (a.method === 'section179') return [{ year: start, amount: basis }];
  const rows = MACRS_5.map((pct, i) => ({ year: start + i, amount: cents(basis * pct) }));
  // Rounding: the last year takes what is left, so the total is exactly the basis.
  const sum = rows.slice(0, -1).reduce((s, r) => s + r.amount, 0);
  rows[rows.length - 1].amount = cents(basis - sum);
  return rows;
}

export interface AssetYearRow {
  asset: FixedAsset;
  basis: number;
  amount: number;
  /** Taken in earlier years. */
  before: number;
  /** Left after this year. */
  remaining: number;
}

export interface DepreciationYearTotals {
  rows: AssetYearRow[];
  /** Full-year depreciation for the year. */
  total: number;
  /** The year's depreciation up to the month of `through`, for a year-to-date estimate. */
  throughTotal: number;
}

/**
 * Depreciation for a tax year. With `through` (a date in that year), `throughTotal` takes only the
 * months passed so far, so a year-to-date profit is not reduced by a whole year at once.
 */
export function depreciationForYear(
  assets: readonly FixedAsset[],
  year: number,
  through?: string,
): DepreciationYearTotals {
  const rows: AssetYearRow[] = [];
  for (const asset of assets) {
    const sched = depreciationSchedule(asset);
    const basis = depreciableBasis(asset);
    const amount = sched.find((r) => r.year === year)?.amount ?? 0;
    const before = cents(sched.filter((r) => r.year < year).reduce((s, r) => s + r.amount, 0));
    // Not started yet, or fully depreciated: nothing to show for this year.
    if (year < Number(asset.placed_in_service.slice(0, 4))) continue;
    if (amount === 0 && before >= basis) continue;
    rows.push({ asset, basis, amount, before, remaining: cents(basis - before - amount) });
  }
  const total = cents(rows.reduce((s, r) => s + r.amount, 0));
  const months = through && through.startsWith(String(year)) ? Number(through.slice(5, 7)) : 12;
  return { rows, total, throughTotal: cents((total * months) / 12) };
}
