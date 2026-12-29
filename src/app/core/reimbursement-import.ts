import { parseAmount, parseCsv, parseDate } from './csv-import';

/**
 * Reads a "reimbursement link guide" CSV: one row per personally paid charge, with what was
 * repaid and the repayment transfer it was part of. Matching to the books is pure (no store),
 * so the dialog only has to show the result and apply it.
 */

export interface GuideRow {
  line: number;
  date: string;
  vendor: string;
  /** Last 4 of the card it was paid on, if given. */
  card: string | null;
  /** Charge as a positive number of cents. */
  cents: number;
  repaidCents: number;
  repaymentDate: string | null;
  /** Size of the repayment transfer, in cents, if given. */
  transferCents: number | null;
  reimbursed: boolean;
}

export interface Guide {
  rows: GuideRow[];
  /** Last 4 of the account the repayments left, read from the transfer column heading. */
  repaymentAccountLast4: string | null;
  /** Rows that could not be read, with why. */
  errors: { line: number; why: string }[];
}

const c100 = (dollars: number): number => Math.round(dollars * 100);

const find = (header: string[], ...tests: RegExp[]): number => {
  for (const t of tests) {
    const i = header.findIndex((h) => t.test(h));
    if (i >= 0) return i;
  }
  return -1;
};

export function readGuide(text: string): Guide {
  const csv = parseCsv(text);
  const h = csv.header.map((x) => x.trim().toLowerCase());
  const iDate = find(h, /^charge date/, /^date/);
  const iVendor = find(h, /^vendor/, /^payee/, /^description/);
  const iCard = find(h, /paid on/, /^card/, /^account/);
  const iAmt = find(h, /^charge amount/, /^amount$/);
  const iRepaid = find(h, /amount repaid/, /^repaid/);
  const iRepDate = find(h, /repayment date/);
  const iTransfer = find(h, /repayment transfer/, /transfer/);
  const iStatus = find(h, /^status/);
  const out: Guide = { rows: [], repaymentAccountLast4: null, errors: [] };
  if (iDate < 0 || iAmt < 0)
    return { ...out, errors: [{ line: 1, why: 'Needs a "Charge date" and a "Charge amount" column' }] };
  if (iTransfer >= 0) out.repaymentAccountLast4 = h[iTransfer].match(/(\d{4})\D*$/)?.[1] ?? null;
  csv.rows.forEach((r, n) => {
    const line = n + 2;
    if (r.every((c) => !c.trim())) return;
    const date = parseDate(r[iDate] ?? '');
    const amt = parseAmount(r[iAmt] ?? '');
    if (!date || amt === null) {
      out.errors.push({ line, why: 'Could not read the date or the charge amount' });
      return;
    }
    const repaid = iRepaid >= 0 ? (parseAmount(r[iRepaid] ?? '') ?? 0) : 0;
    const status = (iStatus >= 0 ? r[iStatus] : '').trim().toLowerCase();
    const transfer = iTransfer >= 0 ? parseAmount(r[iTransfer] ?? '') : null;
    out.rows.push({
      line,
      date,
      vendor: (iVendor >= 0 ? r[iVendor] : '').trim(),
      card: iCard >= 0 ? ((r[iCard] ?? '').match(/\d{4}/)?.[0] ?? null) : null,
      cents: c100(Math.abs(amt)),
      repaidCents: c100(Math.abs(repaid)),
      repaymentDate: iRepDate >= 0 ? parseDate(r[iRepDate] ?? '') : null,
      transferCents: transfer === null ? null : c100(Math.abs(transfer)),
      reimbursed: status ? status.startsWith('reimbursed') : repaid !== 0,
    });
  });
  return out;
}

export interface BooksTxn {
  id: string;
  account_id: string;
  txn_date: string;
  /** Dollars; expenses are negative. */
  amount: number;
  description_raw: string | null;
  payee_name: string | null;
  deleted_at: string | null;
  excluded_at?: string | null;
}
export interface BooksAccount {
  id: string;
  mask_last4: string | null;
}

export type Outcome =
  | 'link' // expense and repayment found: link them
  | 'owed' // still owed: mark as paid personally, leave unlinked
  | 'no_repayment' // expense found, reimbursed, but no repayment row: mark paid personally only
  | 'no_expense' // no matching charge in the books
  | 'ambiguous'; // more than one charge fits

export interface Planned {
  row: GuideRow;
  outcome: Outcome;
  expenseId: string | null;
  repaymentId: string | null;
}

const toCents = (n: number): number => Math.round(n * 100);
const days = (d: string): number => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);

/** How well a vendor name fits a transaction's text: shared words. */
function vendorFit(vendor: string, t: BooksTxn): number {
  const text = ` ${(t.payee_name ?? '').toLowerCase()} ${(t.description_raw ?? '').toLowerCase()} `;
  return words(vendor).filter((w) => text.includes(w)).length;
}

export function planGuide(
  guide: Guide,
  ledger: readonly BooksTxn[],
  accounts: readonly BooksAccount[],
): Planned[] {
  const live = ledger.filter((t) => !t.deleted_at && !t.excluded_at);
  const byMask = (m: string | null) =>
    new Set(m ? accounts.filter((a) => a.mask_last4 === m).map((a) => a.id) : []);
  const repayAccts = byMask(guide.repaymentAccountLast4);
  return guide.rows.map((row) => {
    let c = live.filter((t) => toCents(t.amount) === -row.cents && t.txn_date === row.date);
    const onCard = c.filter((t) => byMask(row.card).has(t.account_id));
    if (onCard.length) c = onCard;
    if (c.length > 1 && row.vendor) {
      const best = Math.max(...c.map((t) => vendorFit(row.vendor, t)));
      if (best > 0) c = c.filter((t) => vendorFit(row.vendor, t) === best);
    }
    if (!c.length) return { row, outcome: 'no_expense', expenseId: null, repaymentId: null };
    if (c.length > 1) return { row, outcome: 'ambiguous', expenseId: null, repaymentId: null };
    const expenseId = c[0].id;
    if (!row.reimbursed) return { row, outcome: 'owed', expenseId, repaymentId: null };
    const want = row.transferCents ?? row.repaidCents;
    const rep = live
      .filter(
        (t) =>
          t.amount < 0 &&
          toCents(t.amount) === -want &&
          (!repayAccts.size || repayAccts.has(t.account_id)) &&
          (!row.repaymentDate || Math.abs(days(t.txn_date) - days(row.repaymentDate)) <= 3),
      )
      .sort(
        (a, b) =>
          Math.abs(days(a.txn_date) - days(row.repaymentDate ?? a.txn_date)) -
          Math.abs(days(b.txn_date) - days(row.repaymentDate ?? b.txn_date)),
      )[0];
    return rep
      ? { row, outcome: 'link', expenseId, repaymentId: rep.id }
      : { row, outcome: 'no_repayment', expenseId, repaymentId: null };
  });
}
