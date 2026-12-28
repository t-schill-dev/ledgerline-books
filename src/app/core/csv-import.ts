import Papa from 'papaparse';
import { cents } from './format';
import { normalize } from './categorize';

export interface ColumnMap {
  date: number;
  description: number;
  /** One signed amount column, or separate debit and credit columns. */
  amount: number | null;
  /** The column headings of the file this map was saved from. Saved maps only apply to the same headings. */
  header?: string[];
  debit: number | null;
  credit: number | null;
  /** Some card exports show purchases as positive numbers. */
  flipSign: boolean;
  /** Optional free-text notes column; saved on the transaction as its notes (memo). */
  notes?: number | null;
  /** Optional column naming the account or card (its name or last 4 digits). */
  account?: number | null;
  /** Optional "Paid From" column; a value containing "personal" marks the row as paid personally. */
  paidFrom?: number | null;
  /** Extra columns folded into the notes with their header as a label (purpose, attendees, client). */
  moreNotes?: number[];
  /** Set by the guess only: required fields it could not place from the header or the values. */
  unsure?: ('date' | 'description' | 'amount')[];
}

export interface ParsedCsv {
  header: string[];
  rows: string[][];
}

export interface ImportRow {
  line: number;
  date: string | null;
  description: string;
  /** Free text from the notes column, or null when there is none. */
  notes: string | null;
  /** What the account column said, or null when there is no such column or it is blank. */
  accountText: string | null;
  /** The Paid From column said "personal". */
  paidPersonally: boolean;
  amount: number | null;
  externalId: string;
  error: string | null;
}

export function parseCsv(text: string): ParsedCsv {
  const result = Papa.parse<string[]>(text.replace(/^﻿/, ''), { skipEmptyLines: 'greedy' });
  const all = result.data.map((r) => r.map((c) => (c ?? '').trim()));
  // Some banks put account info above the header; the header is the first row with 3+ filled cells.
  const start = Math.max(
    0,
    all.findIndex((r) => r.filter(Boolean).length >= 3),
  );
  const [header = [], ...rows] = all.slice(start);
  return { header, rows: rows.filter((r) => r.some(Boolean)) };
}

/** Share of the non-empty values in a column (first 25 rows) that pass a test. */
function share(rows: string[][], i: number, test: (v: string) => boolean): number {
  const vals = rows
    .slice(0, 25)
    .map((r) => (r[i] ?? '').trim())
    .filter(Boolean);
  return vals.length ? vals.filter(test).length / vals.length : 0;
}

const DATE_LIKE = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.]\d{1,2}[/.]\d{2,4})/;
const AMOUNT_LIKE = /^[-+(]?\$?\s*[\d,]*\.?\d+\)?-?$/;

/**
 * Guesses which columns hold the date, description and amount from the header names, then from
 * the values when a header says nothing. A field it cannot place stays empty (optional ones) or is
 * listed in "unsure" (required ones) so the screen can ask the owner to check it.
 */
export function guessColumns(header: string[], rows: string[][] = []): ColumnMap {
  const h = header.map((x) => x.toLowerCase());
  const find = (...words: string[]) => {
    for (const w of words) {
      const i = h.findIndex((x) => x.includes(w));
      if (i >= 0) return i;
    }
    return -1;
  };
  const unsure: ('date' | 'description' | 'amount')[] = [];
  const byValues = (test: (v: string) => boolean, not: number[]) => {
    const i = header.findIndex((_, k) => !not.includes(k) && share(rows, k, test) >= 0.8);
    return i;
  };
  let date = find('posted date', 'posting date', 'transaction date', 'date');
  if (date < 0) date = byValues((v) => DATE_LIKE.test(v), []);
  let description = find('description', 'payee', 'merchant', 'memo', 'name', 'details');
  let amount = find('amount');
  if (amount < 0 && find('debit', 'withdrawal', 'money out') < 0)
    amount = byValues((v) => AMOUNT_LIKE.test(v) && /\d/.test(v), [date]);
  if (date < 0) unsure.push('date');
  if (description < 0) {
    // A column of mostly text that is not the date or amount.
    description = byValues(
      (v) => /[a-z]/i.test(v) && !DATE_LIKE.test(v),
      [date, amount].filter((x) => x >= 0),
    );
    if (description < 0) unsure.push('description');
  }
  const debit = find('debit', 'withdrawal', 'money out');
  const credit = find('credit', 'deposit', 'money in');
  const notes = find('notes', 'note');
  const account = find('card / account', 'account', 'card');
  const paidFrom = find('paid from', 'paid by');
  const moreNotes = h
    .map((x, i) => ({ x, i }))
    .filter(
      ({ x, i }) =>
        i !== notes &&
        i !== account &&
        /business purpose|purpose|who attended|attended|attendees|client|project/.test(x),
    )
    .map(({ i }) => i);
  const split = amount < 0 && debit >= 0 && credit >= 0;
  if (!split && amount < 0) unsure.push('amount');
  return {
    date: Math.max(0, date),
    description: description >= 0 ? description : Math.min(1, header.length - 1),
    amount: split ? null : amount >= 0 ? amount : Math.min(2, header.length - 1),
    unsure,
    debit: split ? debit : null,
    credit: split ? credit : null,
    flipSign: false,
    notes: notes >= 0 && notes !== description ? notes : null,
    account: account >= 0 && account !== description ? account : null,
    paidFrom: paidFrom >= 0 ? paidFrom : null,
    moreNotes,
  };
}

/** Accepts 2026-10-22, 10/22/2026, 10/22/26, 22.10.2026 and "Oct 22, 2026". */
export function parseDate(s: string): string | null {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) return iso(year(+m[3]), +m[1], +m[2]);
  m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  if (m) return iso(year(+m[3]), +m[2], +m[1]);
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** Accepts $1,234.56, -12.00, (12.00) and 12.00- . */
export function parseAmount(s: string): number | null {
  let t = s.trim();
  if (!t) return null;
  const negative = /^\(.*\)$/.test(t) || t.endsWith('-') || t.startsWith('-');
  t = t.replace(/[()$,\s+-]/g, '').replace(/[A-Z]{3}$/i, '');
  if (!/^\d*\.?\d+$/.test(t)) return null;
  return cents(negative ? -Number(t) : Number(t));
}

/** Applies a column map. Rows that can't be read keep an error message. */
export function readRows(csv: ParsedCsv, map: ColumnMap): ImportRow[] {
  const seen = new Map<string, number>();
  return csv.rows.map((r, i) => {
    const date = parseDate(r[map.date] ?? '');
    const description = (r[map.description] ?? '').replace(/\s+/g, ' ').trim();
    const clean = (i: number) => (r[i] ?? '').replace(/\s+/g, ' ').trim();
    const extra = (map.moreNotes ?? [])
      .filter((i) => i !== map.notes && clean(i))
      .map((i) => `${csv.header[i]}: ${clean(i)}`);
    const notes = [map.notes != null ? clean(map.notes) : '', ...extra].filter(Boolean).join(' · ');
    const accountText = map.account != null ? clean(map.account) : '';
    const paidPersonally = map.paidFrom != null && /personal/i.test(clean(map.paidFrom));
    let amount: number | null;
    if (map.amount != null) {
      amount = parseAmount(r[map.amount] ?? '');
    } else {
      const out = parseAmount(r[map.debit ?? -1] ?? '');
      const inn = parseAmount(r[map.credit ?? -1] ?? '');
      amount = out == null && inn == null ? null : cents(Math.abs(inn ?? 0) - Math.abs(out ?? 0));
    }
    if (amount != null && map.flipSign) amount = -amount;
    // Same date, amount and text in one file are numbered, so re-importing an
    // overlapping statement skips them but two real identical charges both count.
    const key = `${date}|${amount}|${description.toLowerCase()}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const error = !date
      ? 'Date not readable'
      : amount == null
        ? 'Amount not readable'
        : !description
          ? 'No description'
          : null;
    return {
      line: i + 2,
      date,
      description,
      notes: notes || null,
      accountText: accountText || null,
      paidPersonally,
      amount,
      externalId: `csv:${key}|${n}`,
      error,
    };
  });
}

const norm = (x: string) =>
  x
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Finds the existing account a file row names: by exact name, then by last 4 digits (a card or
 * account number), then by a name contained in the text or the text in a name. Returns null when
 * nothing matches or more than one account does.
 */
export function matchAccount(
  text: string | null,
  accounts: { id: string; name: string; mask_last4: string | null }[],
): string | null {
  if (!text) return null;
  const t = norm(text);
  if (!t) return null;
  const one = (xs: { id: string }[]) => (xs.length === 1 ? xs[0].id : null);
  const exact = accounts.filter((a) => norm(a.name) === t);
  if (exact.length) return one(exact);
  const digits = (text.match(/\d{4,}/g) ?? []).map((d) => d.slice(-4));
  if (digits.length) {
    const byLast4 = accounts.filter((a) => a.mask_last4 && digits.includes(a.mask_last4));
    if (byLast4.length) return one(byLast4);
  }
  const loose = accounts.filter((a) => {
    const n = norm(a.name);
    return n.length >= 3 && (t.includes(n) || n.includes(t));
  });
  return one(loose);
}

/** The bits of an existing transaction the duplicate check needs. */
export interface KnownTxn {
  account_id: string;
  txn_date: string;
  amount: number;
  description_raw: string | null;
  payee_name: string | null;
  /** Marked recurring by the owner. */
  is_recurring?: boolean;
}

export interface PossibleDuplicate {
  date: string;
  description: string;
}

const DAY = 86_400_000;
/** Gaps (in days, with a little give) that count as a regular schedule. */
const SCHEDULES: [number, number][] = [
  [7, 2], // weekly
  [14, 3], // every two weeks
  [30, 5], // monthly
  [91, 7], // quarterly
  [365, 10], // yearly
];

function days(d: string): number {
  return Math.round(Date.parse(`${d}T00:00:00Z`) / DAY);
}

/**
 * True when the same amount already repeats on a regular schedule and the new date fits it.
 * Needs two earlier matches, so the new row makes a third point with two even gaps.
 */
export function isRecurring(matchDates: string[], newDate: string): boolean {
  if (matchDates.length < 2) return false;
  const all = [...matchDates, newDate].map(days).sort((a, b) => a - b);
  const gaps = all.slice(1).map((d, i) => d - all[i]);
  return SCHEDULES.some(([every, give]) => gaps.every((g) => Math.abs(g - every) <= give));
}

/**
 * Possible duplicate: an earlier transaction in the same account with the exact same amount,
 * whatever its date, unless that amount is a regular charge. Returns the closest match in time.
 */
export function findPossibleDuplicate(
  row: { date: string; amount: number },
  accountId: string,
  existing: KnownTxn[],
): PossibleDuplicate | null {
  const same = existing.filter((t) => t.account_id === accountId && t.amount === row.amount);
  if (!same.length) return null;
  // The owner said this amount is a regular charge, so a repeat is expected.
  if (same.some((t) => t.is_recurring)) return null;
  if (
    isRecurring(
      same.map((t) => t.txn_date),
      row.date,
    )
  )
    return null;
  const t = [...same].sort(
    (a, b) =>
      Math.abs(days(a.txn_date) - days(row.date)) - Math.abs(days(b.txn_date) - days(row.date)),
  )[0];
  return { date: t.txn_date, description: t.description_raw || t.payee_name || '' };
}

export interface ReviewFlag {
  kind: 'duplicate' | 'recurring';
  /** The closest earlier or later transaction with the same amount. */
  match: PossibleDuplicate;
  /** Every same-amount transaction in the account, so "recurring" can mark the whole series. */
  matchIds: string[];
}

/**
 * For a row already in the review queue (for example from the bank feed): is it a possible
 * repeat of the same amount in the same account? One whose dates fall on a regular schedule
 * (weekly, every two weeks, monthly, quarterly, yearly) or that matches one the owner marked
 * recurring is "recurring"; any other repeat is a possible duplicate.
 */
export function reviewFlag(
  row: { id: string; date: string; amount: number },
  accountId: string,
  others: (KnownTxn & { id: string })[],
  merchant?: string | null,
): ReviewFlag | null {
  const key = normalize(merchant);
  // Same amount alone is not a repeat: when the merchant is known it has to match too.
  const same = others.filter(
    (t) =>
      t.id !== row.id &&
      t.account_id === accountId &&
      t.amount === row.amount &&
      (!key || (normalize(t.payee_name) || normalize(t.description_raw)) === key),
  );
  if (!same.length) return null;
  const near = [...same].sort(
    (a, b) =>
      Math.abs(days(a.txn_date) - days(row.date)) - Math.abs(days(b.txn_date) - days(row.date)),
  )[0];
  const fits = same.some((t) => {
    const gap = Math.abs(days(t.txn_date) - days(row.date));
    return SCHEDULES.some(([every, give]) => Math.abs(gap - every) <= give);
  });
  return {
    kind: same.some((t) => t.is_recurring) || fits ? 'recurring' : 'duplicate',
    match: { date: near.txn_date, description: near.description_raw || near.payee_name || '' },
    matchIds: same.map((t) => t.id),
  };
}

function year(y: number): number {
  return y < 100 ? 2000 + y : y;
}

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export const SAMPLE_CSV = `Posted Date,Description,Amount,Balance
10/27/2026,SQ *KINKOS PRINT 4471,-129.00,
10/28/2026,ACH DEPOSIT NSD INV-2740,"3,300.00",
10/28/2026,ZOOM.US 888-799-9666 CA,-15.99,
10/29/2026,TST* BLUE DOOR CAFE,-38.40,
10/29/2026,ONLINE TRANSFER TO PERSONAL CHK,"-3,000.00",
10/30/2026,STAPLES 001190,-46.12,
10/30/2026,ADOBE *CREATIVE CLOUD,-59.99,
10/31/2026,MONTHLY SERVICE FEE,-12.00,
10/31/2026,BAD ROW WITHOUT AMOUNT,,
`;
