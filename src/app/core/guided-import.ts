import { Account, Transaction } from './models';

/** Pure rules for the guided "Import your data" stream. No screens, no database. */

const DAY = 86_400_000;
const days = (d: string): number => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY);

// ------------------------------------------------------------------ history choice

/** How far back a new bank connection reads. Plaid fixes this when the sign-in starts. */
export const HISTORY_CHOICES = [
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
  { days: 730, label: '2 years (the most Plaid allows)' },
] as const;
export const DEFAULT_HISTORY_DAYS = 90;

// ------------------------------------------------------------------ bank feed coverage

/** For each bank-feed account: the first day the feed has data for. A file row on or after it is already covered. */
export type FeedCoverage = Map<string, string>;

export function feedCoverage(
  accounts: Pick<Account, 'id' | 'bank_connection_id'>[],
  txns: Pick<Transaction, 'account_id' | 'txn_date' | 'source' | 'deleted_at'>[],
): FeedCoverage {
  const feed = new Set(accounts.filter((a) => a.bank_connection_id).map((a) => a.id));
  const out: FeedCoverage = new Map();
  for (const t of txns) {
    if (t.source !== 'bank_feed' || t.deleted_at || !feed.has(t.account_id)) continue;
    const first = out.get(t.account_id);
    if (!first || t.txn_date < first) out.set(t.account_id, t.txn_date);
  }
  return out;
}

/** True when the bank feed already covers this date for this account, so a file row would be a copy. */
export function coveredByFeed(coverage: FeedCoverage, accountId: string, date: string | null): boolean {
  const from = coverage.get(accountId);
  return !!from && !!date && date >= from;
}

// ------------------------------------------------------------------ sign check

export interface SignSummary {
  out: number;
  in: number;
  /** A card file with more money in than out is probably upside down. */
  looksUpsideDown: boolean;
}

export function signSummary(rows: { amount: number | null }[], isCard: boolean): SignSummary {
  const good = rows.filter((r) => r.amount != null && r.amount !== 0);
  const out = good.filter((r) => r.amount! < 0).length;
  const inn = good.length - out;
  return { out, in: inn, looksUpsideDown: isCard && good.length >= 4 && inn > out };
}

// ------------------------------------------------------------------ linking accounts

export interface LinkSuggestion {
  /** The account made by hand (step 2), merged away. */
  manualId: string;
  /** The account Plaid made. It stays. */
  feedId: string;
}

/**
 * Pairs each hand-made account with the bank-feed account that has the same last 4 digits.
 * Only unique pairs are suggested; the owner confirms each one.
 */
export function suggestLinks(
  accounts: Pick<Account, 'id' | 'mask_last4' | 'bank_connection_id' | 'is_active' | 'name'>[],
): LinkSuggestion[] {
  const live = accounts.filter((a) => a.is_active && a.mask_last4);
  const manual = live.filter((a) => !a.bank_connection_id);
  const feed = live.filter((a) => a.bank_connection_id);
  const out: LinkSuggestion[] = [];
  for (const m of manual) {
    const f = feed.filter((a) => a.mask_last4 === m.mask_last4);
    const sameLast4Manual = manual.filter((a) => a.mask_last4 === m.mask_last4);
    if (f.length === 1 && sameLast4Manual.length === 1) out.push({ manualId: m.id, feedId: f[0].id });
  }
  return out;
}

// ------------------------------------------------------------------ transfer pairs

export interface TransferPair {
  outId: string;
  inId: string;
  amount: number;
  outDate: string;
  inDate: string;
}

type PairTxn = Pick<
  Transaction,
  'id' | 'account_id' | 'txn_date' | 'amount' | 'deleted_at' | 'excluded_at' | 'category_id' | 'is_split'
>;

/**
 * Suggests moves between the owner's own accounts: opposite signs, the same amount, different
 * accounts, dates within 3 days. Each row is used once, closest dates first. Rows already
 * filed as a transfer are left out. Suggestions only; nothing is applied here.
 */
export function suggestTransferPairs(txns: PairTxn[], transferCategoryIds: Set<string>): TransferPair[] {
  const open = txns.filter(
    (t) =>
      !t.deleted_at &&
      !t.excluded_at &&
      !t.is_split &&
      t.amount !== 0 &&
      !(t.category_id && transferCategoryIds.has(t.category_id)),
  );
  const outs = open.filter((t) => t.amount < 0);
  const ins = open.filter((t) => t.amount > 0);
  const candidates: { o: PairTxn; i: PairTxn; gap: number }[] = [];
  for (const o of outs)
    for (const i of ins) {
      if (o.account_id === i.account_id || Math.abs(o.amount) !== i.amount) continue;
      const gap = Math.abs(days(o.txn_date) - days(i.txn_date));
      if (gap <= 3) candidates.push({ o, i, gap });
    }
  candidates.sort((a, b) => a.gap - b.gap || a.o.txn_date.localeCompare(b.o.txn_date) || a.o.id.localeCompare(b.o.id));
  const used = new Set<string>();
  const pairs: TransferPair[] = [];
  for (const c of candidates) {
    if (used.has(c.o.id) || used.has(c.i.id)) continue;
    used.add(c.o.id);
    used.add(c.i.id);
    pairs.push({
      outId: c.o.id,
      inId: c.i.id,
      amount: c.i.amount,
      outDate: c.o.txn_date,
      inDate: c.i.txn_date,
    });
  }
  return pairs.sort((a, b) => a.outDate.localeCompare(b.outDate));
}

// ------------------------------------------------------------------ test data

const SANDBOX_BANK = /platypus|tartan|houndstooth|sandbox|plaid (checking|saving|credit|cd|money|ira|401)/i;

/**
 * Looks for signs that the books still hold test data: Plaid sandbox banks and accounts, or
 * the test-import bucket. A hint only; the owner can say the data is real.
 */
export function looksLikeTestData(
  accounts: Pick<Account, 'name' | 'institution_name'>[],
  connections: { institution_name: string | null }[],
): boolean {
  return (
    connections.some((c) => SANDBOX_BANK.test(c.institution_name ?? '')) ||
    accounts.some((a) => SANDBOX_BANK.test(`${a.institution_name ?? ''} ${a.name}`))
  );
}

// ------------------------------------------------------------------ the stepper

export const STEP_TITLES = [
  'Safety',
  'Accounts',
  'Connect banks',
  'Upload files',
  'Check duplicates and transfers',
  'Finish',
] as const;

/** What the owner has done so far. Everything is derived or saved, nothing is guessed. */
export interface ImportFacts {
  backupDone: boolean;
  /** Test rows or sandbox banks still in the books. */
  testDataLeft: boolean;
  accountsConfirmed: boolean;
  /** Accounts the owner marked "Bank feed" that have no connection yet. */
  feedAccountsMissing: number;
  banksStepDone: boolean;
  filesStepDone: boolean;
  checkStepDone: boolean;
}

export interface StepState {
  step: number; // 1-based
  title: string;
  done: boolean;
  /** Why it is locked, or '' when open. */
  lockedReason: string;
}

export function stepStates(f: ImportFacts): StepState[] {
  const done = [
    f.backupDone && !f.testDataLeft,
    f.accountsConfirmed,
    f.accountsConfirmed && f.feedAccountsMissing === 0 && f.banksStepDone,
    f.filesStepDone,
    f.checkStepDone,
    false,
  ];
  const reasons = [
    () => '',
    () => (done[0] ? '' : f.testDataLeft ? 'Remove test data first (Reset data), then download a backup.' : 'Download a backup first, so you can always go back.'),
    () => (done[1] ? '' : 'Add your accounts first so rows and banks can be matched to them.'),
    () => (done[2] ? '' : 'Connect your banks first. Files are checked against what the bank already sent.'),
    () => (done[3] ? '' : 'Upload your files first so there is something to check.'),
    () => (done[4] ? '' : 'Check duplicates and transfers first, so reports and balances start clean.'),
  ];
  return STEP_TITLES.map((title, i) => {
    // A step is open when every step before it is done.
    const before = done.slice(0, i).every(Boolean);
    return { step: i + 1, title, done: done[i], lockedReason: before ? '' : reasons[i]() || 'Finish the earlier steps first.' };
  });
}
