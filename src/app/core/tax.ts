import { APP_CONFIG } from './app-config';
import { normalize } from './categorize';
import {
  Category,
  FileRecord,
  FilingStatus,
  TaxParameter,
  Transaction,
  TransactionSplit,
} from './models';
import { postings } from './splits';

/**
 * Year-to-date totals, Schedule C lines and a federal tax estimate for a
 * single-member LLC filing Schedule C on the cash basis. Estimates only:
 * the dashboard and reports say so and point the owner to their CPA.
 */

/** year -> code -> filing status -> value */
type ParamTable = Map<number, Map<string, Map<string, number | string>>>;

/** Indexes tax_parameters rows (the database is the source of truth). */
function index(rows: readonly TaxParameter[]): ParamTable {
  const table: ParamTable = new Map();
  for (const r of rows) {
    const year = table.get(r.tax_year) ?? new Map();
    const code = year.get(r.code) ?? new Map();
    code.set(r.filing_status, r.value ?? r.value_text ?? '');
    year.set(r.code, code);
    table.set(r.tax_year, year);
  }
  return table;
}

export interface TaxParams {
  year: number;
  mileageRate: number;
  seFactor: number;
  ssRate: number;
  medicareRate: number;
  ssWageBase: number;
  qbiRate: number;
  qbiThreshold: number;
  stdDeduction: number;
  nec1099Threshold: number;
  /** No SE tax below this much net SE earnings. */
  seMinEarnings: number;
  /** Additional Medicare tax: rate, and the earnings above which it starts for this filing status. */
  addlMedicareRate: number;
  addlMedicareThreshold: number;
  /** Taxable income range above the QBI threshold over which a service business phases out. */
  qbiPhaseInRange: number;
  /** Smallest QBI deduction, for at least qbiMinQbi of business income. */
  qbiMinDeduction: number;
  qbiMinQbi: number;
  safeHarbor: {
    /** Share of this year's tax that keeps the owner safe (0.9). */
    currentPct: number;
    /** Share of last year's tax (1.0), or the higher share (1.1) above highAgi. */
    priorPct: number;
    priorPctHigh: number;
    highAgi: number;
    /** No penalty when the tax owed at filing is under this. */
    minOwed: number;
  };
  brackets: [number, number][];
  dueDates: string[];
}

/** Parameters for a tax year, falling back to the latest year on file. */
export function taxParams(
  rows: readonly TaxParameter[],
  year: number,
  status: FilingStatus,
): TaxParams {
  const table = index(rows);
  const years = [...table.keys()].sort((a, b) => a - b);
  if (!years.length) throw new Error('No tax figures loaded from the tax_parameters table');
  const y = years.includes(year) ? year : (years.filter((x) => x <= year).at(-1) ?? years[0]);
  const t = table.get(y)!;
  const fs = status;
  const v = (code: string): number => {
    const row = t.get(code);
    return Number(row?.get(fs) ?? row?.get('all') ?? row?.get('single') ?? 0);
  };
  // BRACKET_22_TOP is the top of the 22% bracket; the rate comes from the code.
  const brackets = [...t.keys()]
    .map((code) => code.match(/^BRACKET_(\d+)_TOP$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => [v(m[0]), Number(m[1]) / 100] as [number, number])
    .sort((a, b) => a[1] - b[1]);
  return {
    year: y,
    mileageRate: v('MILEAGE_RATE'),
    seFactor: v('SE_EARNINGS_FACTOR'),
    ssRate: v('SE_SS_RATE'),
    medicareRate: v('SE_MEDICARE_RATE'),
    ssWageBase: v('SS_WAGE_BASE'),
    qbiRate: v('QBI_RATE'),
    qbiThreshold: v('QBI_THRESHOLD'),
    stdDeduction: v('STD_DEDUCTION'),
    nec1099Threshold: v('FORM_1099_NEC_THRESHOLD'),
    seMinEarnings: v('SE_MIN_EARNINGS'),
    addlMedicareRate: v('ADDL_MEDICARE_RATE'),
    addlMedicareThreshold: v('ADDL_MEDICARE_THRESHOLD'),
    qbiPhaseInRange: v('QBI_PHASE_IN_RANGE'),
    qbiMinDeduction: v('QBI_MIN_DEDUCTION'),
    qbiMinQbi: v('QBI_MIN_DEDUCTION_QBI'),
    safeHarbor: {
      currentPct: v('SAFE_HARBOR_CURRENT_PCT'),
      priorPct: v('SAFE_HARBOR_PRIOR_PCT'),
      priorPctHigh: v('SAFE_HARBOR_PRIOR_PCT_HIGH'),
      highAgi: v('SAFE_HARBOR_HIGH_AGI'),
      minOwed: v('SAFE_HARBOR_MIN_OWED'),
    },
    brackets: [...brackets, [Infinity, v('BRACKET_TOP_RATE')]],
    dueDates: [1, 2, 3, 4].map((q) => String(t.get(`EST_TAX_DUE_Q${q}`)?.get('all') ?? '')),
  };
}

export interface YearTotals {
  /** Income net of refunds and other negative entries in income categories (feeds profit). */
  income: number;
  /** Expenses net of refunds (feeds profit). */
  expenses: number;
  /** Money in: the positive entries in income categories. */
  incomeIn: number;
  /** Negative entries in income categories (refunds, reversals), as a positive amount. */
  incomeBack: number;
  /** Money out: the negative entries in expense categories, as a positive amount. */
  expensesOut: number;
  /** Positive entries in expense categories (refunds, reimbursements). */
  expensesBack: number;
  /** Expenses after the meals limit and business-use percentages. */
  deductible: number;
  profit: number;
  estimatedPaid: number;
  /** Home office deduction, included in `deductible` and `profit`. */
  homeOffice: number;
  /** Depreciation, included in `deductible` and `profit`. */
  depreciation: number;
  deposits: number;
  /** Money in and money out by month (refunds are not netted in). */
  byMonth: { income: number; expenses: number }[];
  byCategory: { category: Category; amount: number; deductible: number }[];
  /** Waiting in Review, so not counted yet. */
  pending: number;
}

const PL_INCOME = new Set(['income']);
const PL_EXPENSE = new Set(['expense', 'cogs']);

export function deductibleAmount(
  t: Pick<Transaction, 'amount' | 'business_use_pct' | 'home_expense_kind' | 'fixed_asset_id'>,
  c: Category,
): number {
  // A home bill is deducted through the home office worksheet, not on its own category.
  if (t.home_expense_kind === 'utilities') return 0;
  // A purchase made into a fixed asset is depreciated, not deducted at once.
  if (t.fixed_asset_id) return 0;
  return (-t.amount * c.deductible_pct * t.business_use_pct) / 10000;
}

/**
 * Totals for reviewed, categorized transactions dated in `year` (up to `through`, if given).
 * A split transaction counts as its lines, each with its own category and business use.
 */
export function yearTotals(
  ledger: Transaction[],
  categories: Category[],
  year: number,
  through?: string,
  splits: readonly TransactionSplit[] = [],
  /** The home office deduction (worked out in home-office.ts), counted as one more deduction. */
  homeOffice = 0,
  /** Depreciation for the year (from depreciation.ts), counted as one more deduction. */
  depreciation = 0,
): YearTotals {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const out: YearTotals = {
    income: 0,
    expenses: 0,
    incomeIn: 0,
    incomeBack: 0,
    expensesOut: 0,
    expensesBack: 0,
    deductible: 0,
    profit: 0,
    estimatedPaid: 0,
    homeOffice: 0,
    depreciation: 0,
    deposits: 0,
    byMonth: Array.from({ length: 12 }, () => ({ income: 0, expenses: 0 })),
    byCategory: [],
    pending: 0,
  };
  const cats = new Map<string, { category: Category; amount: number; deductible: number }>();
  for (const p of postings(ledger, splits)) {
    const t = { ...p.txn, amount: p.amount, business_use_pct: p.business_use_pct };
    if (!t.txn_date.startsWith(String(year)) || (through && t.txn_date > through)) continue;
    if (t.review_status !== 'reviewed') {
      // A waiting transaction has no lines, so it is counted once.
      out.pending++;
      continue;
    }
    const c = byId.get(p.category_id ?? '');
    if (!c) continue;
    const m = Number(t.txn_date.slice(5, 7)) - 1;
    if (c.code === 'estimated_tax' && t.tax_payment_kind !== 'state')
      out.estimatedPaid += -t.amount;
    // Schedule B interest is not business income on Schedule C.
    if (PL_INCOME.has(c.kind) && c.code !== 'interest_income') {
      out.income += t.amount;
      if (t.amount > 0) {
        out.incomeIn += t.amount;
        out.byMonth[m].income += t.amount;
        out.deposits++;
      } else out.incomeBack += -t.amount;
    } else if (PL_EXPENSE.has(c.kind)) {
      const d = deductibleAmount(t, c);
      out.expenses += -t.amount;
      out.deductible += d;
      if (t.amount < 0) {
        out.expensesOut += -t.amount;
        out.byMonth[m].expenses += -t.amount;
      } else out.expensesBack += t.amount;
      const row = cats.get(c.id) ?? { category: c, amount: 0, deductible: 0 };
      row.amount += -t.amount;
      row.deductible += d;
      cats.set(c.id, row);
    }
  }
  out.homeOffice = homeOffice;
  out.depreciation = depreciation;
  out.deductible += homeOffice + depreciation;
  out.profit = out.income - out.deductible;
  out.byCategory = [...cats.values()].sort((a, b) => b.amount - a.amount);
  return out;
}

export type Timeframe = 'month' | 'quarter' | 'ytd' | 'last12';

/** First day of the window (inclusive) that ends on `asOf`. */
export function timeframeStart(tf: Timeframe, asOf: string): string {
  const y = Number(asOf.slice(0, 4));
  const m = Number(asOf.slice(5, 7));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (tf === 'month') return `${y}-${pad(m)}-01`;
  if (tf === 'quarter') return `${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}-01`;
  if (tf === 'ytd') return `${y}-01-01`;
  // Last 12 months: from the first of the month a year ago, plus one month.
  const d = new Date(Date.UTC(y, m, 1));
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`;
}

export interface BreakdownRow {
  label: string;
  amount: number;
}

/**
 * Money in by source (the payee, so a client or payer) and money out by category,
 * for reviewed transactions between two dates. Counts deposits and payments only, the same as the
 * Income and Expenses tiles, so refunds and negative entries are not netted off.
 */
export function breakdown(
  ledger: Transaction[],
  categories: Category[],
  from: string,
  to: string,
  splits: readonly TransactionSplit[] = [],
): { income: BreakdownRow[]; expenses: BreakdownRow[] } {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const inc = new Map<string, number>();
  const exp = new Map<string, number>();
  for (const p of postings(ledger, splits)) {
    const t = p.txn;
    if (t.txn_date < from || t.txn_date > to || t.review_status !== 'reviewed') continue;
    const c = byId.get(p.category_id ?? '');
    if (!c) continue;
    if (PL_INCOME.has(c.kind) && c.code !== 'interest_income') {
      // Money in only, like the Income tile and the monthly chart; money taken back is not netted.
      if (p.amount <= 0) continue;
      const k = (t.payee_name || t.description_raw || 'Other').trim() || 'Other';
      inc.set(k, (inc.get(k) ?? 0) + p.amount);
    } else if (PL_EXPENSE.has(c.kind)) {
      // Money out only, like the Expenses tile and the monthly chart.
      if (p.amount >= 0) continue;
      exp.set(c.name, (exp.get(c.name) ?? 0) - p.amount);
    }
  }
  const rows = (m: Map<string, number>) =>
    [...m.entries()]
      .filter(([, a]) => a > 0)
      .map(([label, amount]) => ({ label, amount }))
      .sort((a, b) => b.amount - a.amount);
  return { income: rows(inc), expenses: rows(exp) };
}

export interface TaxEstimate {
  /** Profit projected to the full year from the part of the year so far. */
  projectedProfit: number;
  seTax: number;
  qbiDeduction: number;
  taxableIncome: number;
  incomeTax: number;
  marginalRate: number;
  federalTotal: number;
  stateTax: number;
  paid: number;
  remaining: number;
  /** Next estimated-payment due date and a suggested amount for it. */
  nextDue: { quarter: number; date: string; amount: number } | null;
  /** What this year's recorded deductions save in tax. */
  savedSe: number;
  savedIncome: number;
  /** True when taxable income is over the QBI threshold (the deduction is cut back or gone). */
  qbiLimited: boolean;
  /** Share of the full 20% QBI deduction that is left: 1 below the threshold, 0 above the range. */
  qbiFactor: number;
}

export function incomeTax(taxable: number, brackets: [number, number][]): number {
  let tax = 0;
  let prev = 0;
  for (const [top, rate] of brackets) {
    if (taxable > prev) tax += (Math.min(taxable, top) - prev) * rate;
    prev = top;
  }
  return tax;
}

export function marginalRate(taxable: number, brackets: [number, number][]): number {
  return (brackets.find(([top]) => taxable <= top) ?? brackets.at(-1))?.[1] ?? 0;
}

export interface SeTax {
  /** Social Security and Medicare, plus the additional Medicare tax. */
  total: number;
  /** Half of Social Security and Medicare (not the additional tax), deducted from income. */
  half: number;
}

/**
 * Self-employment tax on net profit. Assumes no W-2 wages, so the whole Social Security
 * wage base is available to the business and the additional Medicare tax counts only
 * self-employment earnings.
 */
export function seTax(profit: number, p: TaxParams): SeTax {
  const base = Math.max(0, profit) * p.seFactor;
  if (base < p.seMinEarnings) return { total: 0, half: 0 };
  const regular = Math.min(base, p.ssWageBase) * p.ssRate + base * p.medicareRate;
  const addl = Math.max(0, base - p.addlMedicareThreshold) * p.addlMedicareRate;
  return { total: regular + addl, half: regular / 2 };
}

/**
 * Share of the full QBI deduction left for a specified service business with no W-2
 * wages: 1 up to the threshold, then (applicable % squared) across the phase-in range,
 * then 0. The square comes from cutting the income and then the wage-limit excess.
 */
export function qbiFactor(preQbi: number, p: TaxParams): number {
  const over = preQbi - p.qbiThreshold;
  if (over <= 0) return 1;
  if (p.qbiPhaseInRange <= 0 || over >= p.qbiPhaseInRange) return 0;
  const applicable = 1 - over / p.qbiPhaseInRange;
  return applicable * applicable;
}

/**
 * Federal estimate: SE tax, half-SE adjustment, standard deduction, QBI at 20%
 * (phased out above the threshold, since consulting and training are specified
 * service businesses), then the brackets. State is a flat rate on profit.
 */
/** The share of the tax year that has passed on `asOf` (the as-of day counts, so Dec 31 is 1). */
export function yearFraction(year: number, asOf: string): number {
  const start = Date.parse(`${year}-01-01`);
  const end = Date.parse(`${year + 1}-01-01`);
  const now = Math.min(Math.max(Date.parse(asOf) + 864e5, start + 864e5), end);
  return (now - start) / (end - start);
}

/**
 * The same totals as if `extra` more income arrives by the end of the year. The tax estimate
 * projects the year from the part so far, so the extra is scaled down to match: the projection
 * then rises by exactly `extra`.
 */
export function withPendingIncome(totals: YearTotals, extra: number, frac: number): YearTotals {
  if (!(extra > 0)) return totals;
  return {
    ...totals,
    income: totals.income + extra,
    incomeIn: totals.incomeIn + extra,
    profit: totals.profit + extra * frac,
  };
}

export function estimateTax(
  totals: YearTotals,
  opts: {
    params: TaxParams;
    asOf: string;
    otherIncome: number;
    stateRate: number;
  },
): TaxEstimate {
  const p = opts.params;
  // Counts the as-of day itself, so Dec 31 means the full year.
  const frac = yearFraction(p.year, opts.asOf);
  const proj = totals.profit / frac;

  const sx = seTax(proj, p);
  const se = sx.total;
  const agi = proj - sx.half + opts.otherIncome;
  const preQbi = Math.max(0, agi - p.stdDeduction);
  const factor = qbiFactor(preQbi, p);
  const qbiLimited = preQbi > p.qbiThreshold;
  const qbiIncome = Math.max(0, proj - sx.half);
  let qbi = p.qbiRate * qbiIncome * factor;
  if (qbiIncome >= p.qbiMinQbi) qbi = Math.max(qbi, p.qbiMinDeduction);
  qbi = Math.max(0, Math.min(qbi, p.qbiRate * preQbi));
  const taxable = Math.max(0, preQbi - qbi);
  const it = incomeTax(taxable, p.brackets);
  const m = marginalRate(taxable, p.brackets);
  const federal = se + it;
  const state = Math.max(0, proj) * opts.stateRate;
  const remaining = Math.max(0, federal - totals.estimatedPaid);

  const asOf = opts.asOf;
  const upcoming = p.dueDates
    .map((date, i) => ({ quarter: i + 1, date }))
    .filter((d) => d.date && d.date >= asOf);
  const nextDue = upcoming.length ? { ...upcoming[0], amount: remaining / upcoming.length } : null;

  const D = totals.deductible;
  const savedSe =
    proj * p.seFactor >= p.seMinEarnings ? D * p.seFactor * (p.ssRate + p.medicareRate) : 0;
  const savedIncome = Math.max(0, (D - savedSe / 2) * (1 - p.qbiRate * factor) * m);

  return {
    projectedProfit: proj,
    seTax: se,
    qbiDeduction: qbi,
    taxableIncome: taxable,
    incomeTax: it,
    marginalRate: m,
    federalTotal: federal,
    stateTax: state,
    paid: totals.estimatedPaid,
    remaining,
    nextDue,
    savedSe,
    savedIncome,
    qbiLimited,
    qbiFactor: factor,
  };
}

export interface ScheduleCLine {
  line: string;
  label: string;
  amount: number;
}

const LINE_LABEL: Record<string, string> = {
  '1': 'Gross receipts or sales',
  '2': 'Returns and allowances',
  '4': 'Cost of goods sold',
  '6': 'Other income',
};
const LINE_ORDER = (l: string) => {
  const m = l.match(/^(\d+)([a-z]?)$/);
  return m ? Number(m[1]) * 10 + (m[2] ? m[2].charCodeAt(0) - 96 : 0) : 9999;
};

/** Schedule C lines from the year's totals. Entertainment and non-P&L categories are left out. */
export function scheduleC(
  ledger: Transaction[],
  categories: Category[],
  year: number,
  splits: readonly TransactionSplit[] = [],
  /** Home office worksheet amount, added to line 30. */
  homeOfficeExtra = 0,
  /** Depreciation from the fixed assets list, added to line 13. */
  depreciationExtra = 0,
): { lines: ScheduleCLine[]; totalExpenses: number; grossIncome: number; netProfit: number } {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const lines = new Map<string, { names: Set<string>; amount: number }>();
  const add = (line: string, name: string, amount: number) => {
    const row = lines.get(line) ?? { names: new Set<string>(), amount: 0 };
    row.names.add(name);
    row.amount += amount;
    lines.set(line, row);
  };
  for (const p of postings(ledger, splits)) {
    const t = { ...p.txn, amount: p.amount, business_use_pct: p.business_use_pct };
    if (!t.txn_date.startsWith(String(year)) || t.review_status !== 'reviewed') continue;
    const c = byId.get(p.category_id ?? '');
    if (!c || !c.schedule_c_line || !/^\d+[a-z]?$/.test(c.schedule_c_line)) continue;
    if (c.kind === 'income')
      add(c.schedule_c_line, c.name, c.code === 'refunds' ? -t.amount : t.amount);
    else if (PL_EXPENSE.has(c.kind)) add(c.schedule_c_line, c.name, deductibleAmount(t, c));
  }
  if (homeOfficeExtra > 0) add('30', 'Business use of home', homeOfficeExtra);
  if (depreciationExtra > 0) add('13', 'Depreciation and Section 179', depreciationExtra);
  const get = (l: string) => lines.get(l)?.amount ?? 0;
  const grossIncome = get('1') - get('2') - get('4') + get('6');
  // Lines 8 to 27 add up to line 28; business use of home (line 30) comes after.
  const expenseLines = [...lines.keys()].filter((l) => LINE_ORDER(l) >= 80 && LINE_ORDER(l) < 280);
  const totalExpenses = expenseLines.reduce((s, l) => s + get(l), 0);
  const homeOffice = get('30');
  const out: ScheduleCLine[] = [...lines.entries()]
    .sort(([a], [b]) => LINE_ORDER(a) - LINE_ORDER(b))
    .map(([line, r]) => ({
      line,
      label: LINE_LABEL[line] ?? [...r.names].join(', '),
      amount: r.amount,
    }));
  return {
    lines: out,
    totalExpenses,
    grossIncome,
    netProfit: grossIncome - totalExpenses - homeOffice,
  };
}

export interface Vendor1099 {
  payee: string;
  paid: number;
  needsForm: boolean;
  w9OnFile: boolean;
}

/** Contractors and professionals paid this year, flagged at the 1099-NEC threshold. */
export function vendors1099(
  ledger: Transaction[],
  categories: Category[],
  files: FileRecord[],
  year: number,
  threshold: number,
  splits: readonly TransactionSplit[] = [],
): Vendor1099[] {
  const codes = new Set<string>(APP_CONFIG.nec1099CategoryCodes);
  const ids = new Set(categories.filter((c) => c.code && codes.has(c.code)).map((c) => c.id));
  const paid = new Map<string, { name: string; amount: number }>();
  for (const p of postings(ledger, splits)) {
    const t = { ...p.txn, amount: p.amount };
    if (!t.txn_date.startsWith(String(year)) || t.review_status !== 'reviewed') continue;
    if (!ids.has(p.category_id ?? '') || t.amount >= 0) continue;
    const name = t.payee_name || t.description_raw || 'Unknown';
    const key = normalize(name);
    const row = paid.get(key) ?? { name, amount: 0 };
    row.amount += -t.amount;
    paid.set(key, row);
  }
  const w9s = new Set(files.filter((f) => f.kind === 'w9').map((f) => normalize(f.vendor_name)));
  return [...paid.entries()]
    .map(([key, r]) => ({
      payee: r.name,
      paid: r.amount,
      needsForm: r.amount >= threshold,
      w9OnFile: w9s.has(key),
    }))
    .sort((a, b) => b.paid - a.paid);
}

/**
 * 1099-NEC deadline. Uses FORM_1099_NEC_DUE from the tax parameters when the year is
 * on file; otherwise January 31, moved to the next weekday when it falls on a weekend.
 */
export function necDueDate(rows: readonly TaxParameter[], taxYear: number): string {
  const onFile = String(
    rows.find(
      (r) => r.tax_year === taxYear && r.code === 'FORM_1099_NEC_DUE' && r.filing_status === 'all',
    )?.value_text ?? '',
  );
  if (onFile) return onFile;
  const d = new Date(Date.UTC(taxYear + 1, 0, 31));
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2);
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- safe harbor

export interface EstPayment {
  date: string;
  amount: number;
}

/**
 * Estimated tax payments for a tax year: reviewed "Estimated tax payment" transactions
 * dated from January 1 through the fourth-quarter due date (mid-January of the next
 * year, which still counts toward this year). Payments marked "state" are left out, because
 * the safe harbor is for federal tax.
 */
export function estimatedPayments(
  ledger: Transaction[],
  categories: Category[],
  year: number,
  lastDate: string,
): EstPayment[] {
  const ids = new Set(categories.filter((c) => c.code === 'estimated_tax').map((c) => c.id));
  return ledger
    .filter(
      (t) =>
        t.review_status === 'reviewed' &&
        t.amount < 0 &&
        ids.has(t.category_id ?? '') &&
        t.tax_payment_kind !== 'state' &&
        t.txn_date >= `${year}-01-01` &&
        t.txn_date <= lastDate,
    )
    .map((t) => ({ date: t.txn_date, amount: -t.amount }));
}

export interface SafeHarborInputs {
  /** Total tax on last year's return (Form 1040 line 24), or null if not entered. */
  priorYearTax: number | null;
  /** Adjusted gross income on last year's return (Form 1040 line 11), or null if not entered. */
  priorYearAgi: number | null;
}

export interface SafeHarborQuarter {
  quarter: number;
  dueDate: string;
  /** This quarter's installment. */
  amount: number;
  /** Paid in this quarter's window, plus any extra carried over from an earlier one. */
  paid: number;
  remaining: number;
  status: 'paid' | 'late' | 'upcoming';
}

export interface SafeHarbor {
  /** Projected federal tax (income tax plus self-employment tax) for the year. */
  currentYearTax: number;
  /** 90% of this year's projected tax. */
  currentYearTarget: number;
  /** 100% (or 110%) of last year's tax, or null until last year's tax is entered. */
  priorYearTarget: number | null;
  /** 1 or 1.1; null until last year's tax is entered. */
  priorYearPct: number | null;
  /** Last year's AGI was not entered, so the higher 110% rule was assumed. */
  assumedHighAgi: boolean;
  /** Paying this much (the smaller target) over the four quarters avoids the penalty. */
  requiredAnnual: number;
  basis: 'prior_year' | 'current_year' | 'none_needed';
  quarters: SafeHarborQuarter[];
  paid: number;
  remaining: number;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The yearly amount that keeps the owner free of the underpayment penalty, split into
 * four equal payments. The smaller of 90% of this year's tax and 100% of last year's
 * tax (110% when last year's AGI was over the limit). No payments are needed when the
 * year's tax is under the minimum owed. Estimate only.
 */
export function safeHarbor(
  federalTotal: number,
  payments: readonly EstPayment[],
  p: TaxParams,
  inputs: SafeHarborInputs,
  asOf: string,
): SafeHarbor {
  const sh = p.safeHarbor;
  const currentYearTarget = cents(federalTotal * sh.currentPct);
  let priorYearPct: number | null = null;
  let priorYearTarget: number | null = null;
  const assumedHighAgi = inputs.priorYearTax != null && inputs.priorYearAgi == null;
  if (inputs.priorYearTax != null) {
    const high = inputs.priorYearAgi == null || inputs.priorYearAgi > sh.highAgi;
    priorYearPct = high ? sh.priorPctHigh : sh.priorPct;
    priorYearTarget = cents(Math.max(0, inputs.priorYearTax) * priorYearPct);
  }
  let required = currentYearTarget;
  let basis: SafeHarbor['basis'] = 'current_year';
  if (priorYearTarget != null && priorYearTarget <= currentYearTarget) {
    required = priorYearTarget;
    basis = 'prior_year';
  }
  if (federalTotal < sh.minOwed) {
    required = 0;
    basis = 'none_needed';
  }

  // Equal installments in cents; the last one absorbs the rounding.
  const each = cents(required / 4);
  const amounts = [each, each, each, cents(required - each * 3)];
  const due = p.dueDates;
  const credit = [0, 0, 0, 0];
  for (const pay of payments) {
    // A payment counts toward the first quarter whose due date it meets.
    const q = due.findIndex((d) => d && pay.date <= d);
    if (q >= 0) credit[q] += pay.amount;
  }
  let carry = 0;
  let paid = 0;
  const quarters = amounts.map((amount, i): SafeHarborQuarter => {
    const available = carry + credit[i];
    const applied = Math.min(amount, available);
    carry = available - applied;
    paid += credit[i];
    const remaining = cents(amount - applied);
    const dueDate = due[i] ?? '';
    return {
      quarter: i + 1,
      dueDate,
      amount,
      paid: cents(applied),
      remaining,
      status: remaining <= 0 ? 'paid' : dueDate && dueDate < asOf ? 'late' : 'upcoming',
    };
  });
  return {
    currentYearTax: federalTotal,
    currentYearTarget,
    priorYearTarget,
    priorYearPct,
    assumedHighAgi,
    requiredAnnual: required,
    basis,
    quarters,
    paid: cents(paid),
    remaining: cents(Math.max(0, required - paid)),
  };
}

export const QUARTERLY_CSV_HEADER = [
  'Quarter',
  'Due date',
  'Amount due',
  'Paid to date',
  'Remaining',
  'Status',
];

const STATUS_LABEL = { paid: 'Paid', late: 'Past due', upcoming: 'Upcoming' } as const;

/** Rows for the 1040-ES style schedule: one per quarter, a total, then a reminder it is an estimate. */
export function quarterlyExportRows(sh: SafeHarbor, year: number): (string | number)[][] {
  const money = (n: number) => n.toFixed(2);
  const rows: (string | number)[][] = sh.quarters.map((q) => [
    `Q${q.quarter} ${year}`,
    q.dueDate,
    money(q.amount),
    money(q.paid),
    money(q.remaining),
    STATUS_LABEL[q.status],
  ]);
  rows.push([
    'Total',
    '',
    money(sh.requiredAnnual),
    money(sh.quarters.reduce((s, q) => s + q.paid, 0)),
    money(sh.quarters.reduce((s, q) => s + q.remaining, 0)),
    '',
  ]);
  rows.push([]);
  rows.push(['Estimate for your CPA to review. Not tax advice and not filed with the IRS.']);
  return rows;
}
