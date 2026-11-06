import { APP_CONFIG } from './app-config';
import { payeeFromDescription, suggest } from './categorize';
import { Category, CategorizationRule, FileRecord, Transaction } from './models';

/**
 * Filing without AI: reads what it can from the file name, matches it to a
 * transaction by amount and date, and proposes a name and folder. The owner
 * confirms every file before it is stored. An AI reader can replace
 * `readFromName` later without changing the rest.
 */

export const TOP_FOLDERS = [
  { name: 'Expenses', note: 'Receipts and bills, by Schedule C category' },
  { name: 'Income', note: 'Invoices and payment records' },
  { name: 'Statements', note: 'Bank and card statements' },
  { name: 'Tax documents', note: 'W-9s, 1099s, estimated payments' },
] as const;
export const NEEDS_FOLDER = 'Expenses/Needs a folder';

export type FileKind = FileRecord['kind'];

export interface FileGuess {
  vendor: string;
  date: string;
  amount: number | null;
  kind: FileKind;
  folder: string;
  categoryId: string | null;
  transactionId: string | null;
  /** Plain-language reason shown under the proposed folder. */
  note: string;
  sure: boolean;
}

export function slug(s: string): string {
  return s
    .replace(/&/g, 'and')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function extensionOf(name: string): string {
  const m = name.match(/\.([A-Za-z0-9]{1,5})$/);
  return (m?.[1] ?? 'pdf').toLowerCase();
}

const SUFFIX: Partial<Record<FileKind, string>> = {
  invoice: 'Invoice',
  statement: 'Statement',
  w9: 'W-9',
  tax_form: 'Tax-form',
  contract: 'Contract',
};

/** "2026-10-20_Harbor-Grill_64.18.jpg" */
export function fileNameFor(
  g: Pick<FileGuess, 'date' | 'vendor' | 'amount' | 'kind'>,
  ext: string,
): string {
  const parts = [g.date, slug(g.vendor) || 'Document'];
  if (g.amount != null) parts.push(Math.abs(g.amount).toFixed(2));
  const suffix = SUFFIX[g.kind];
  if (suffix) parts.push(suffix);
  return `${parts.join('_')}.${ext}`;
}

/** Subfolders for a top folder: one per active category of the matching kind. */
export function subFolders(top: string, categories: Category[]): Category[] {
  const kinds = top === 'Expenses' ? ['expense', 'cogs'] : top === 'Income' ? ['income'] : [];
  return categories
    .filter((c) => c.is_active && kinds.includes(c.kind))
    .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999) || a.name.localeCompare(b.name));
}

/** Every folder a file can live in, as "Top/Sub" paths. */
export function allFolders(categories: Category[]): string[] {
  const out: string[] = [];
  for (const t of TOP_FOLDERS) {
    const subs = subFolders(t.name, categories);
    if (subs.length) subs.forEach((c) => out.push(`${t.name}/${c.name}`));
    else out.push(t.name);
  }
  out.push(NEEDS_FOLDER);
  return out;
}

export function folderForCategory(c: Category | undefined): string {
  if (!c) return NEEDS_FOLDER;
  if (c.kind === 'income') return `Income/${c.name}`;
  if (c.kind === 'expense' || c.kind === 'cogs') return `Expenses/${c.name}`;
  if (c.code === 'estimated_tax') return 'Tax documents';
  return NEEDS_FOLDER;
}

/** The category a folder stands for, if it is a category subfolder. */
export function categoryForFolder(folder: string, categories: Category[]): string | null {
  const [top, sub] = folder.split('/');
  if (!sub || (top !== 'Expenses' && top !== 'Income')) return null;
  return categories.find((c) => c.name === sub)?.id ?? null;
}

function dateFromName(name: string): string | null {
  const m = name.match(/(20\d\d)[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function amountFromName(name: string): number | null {
  const m = name.match(/(?:^|[^\d])(\d{1,6}[.,]\d{2})(?!\d)/);
  return m ? Number(m[1].replace(',', '.')) : null;
}

/** Words in a file name that say nothing about the vendor. */
const NOISE =
  /\b(img|image|scan|scanned|photo|receipt|invoice|inv|statement|stmt|copy|final|signed|w-?9|1099(-?nec|-?misc|-?k)?|pdf|jpe?g|png|heic)\b/gi;

function vendorFromName(base: string): string {
  const cleaned = base
    .replace(/(20\d\d)[-_. ]?\d\d[-_. ]?\d\d/g, ' ')
    .replace(/\d{1,6}[.,]\d{2}/g, ' ')
    .replace(/[_()[\]]+/g, ' ')
    .replace(NOISE, ' ')
    .replace(/\b[A-Z]{2,4}-?\d+\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[a-z]{3,}/i.test(cleaned) ? payeeFromDescription(cleaned) : '';
}

/** A transaction with the same amount (either sign) within APP_CONFIG.receiptMatchDays. */
export function matchTransaction(
  amount: number | null,
  date: string,
  ledger: Pick<Transaction, 'id' | 'amount' | 'txn_date'>[],
): string | null {
  if (amount == null) return null;
  const day = Date.parse(date);
  const hit = ledger
    .filter((t) => Math.abs(Math.abs(t.amount) - Math.abs(amount)) < 0.005)
    .map((t) => ({ t, gap: Math.abs(Date.parse(t.txn_date) - day) }))
    .filter((x) => x.gap <= APP_CONFIG.receiptMatchDays * 864e5)
    .sort((a, b) => a.gap - b.gap)[0];
  return hit?.t.id ?? null;
}

export interface FilingContext {
  categories: Category[];
  rules: CategorizationRule[];
  ledger: Transaction[];
}

/** Proposes vendor, date, amount, folder and a matching transaction from the file name. */
export function readFromName(
  file: { name: string; lastModified?: number },
  ctx: FilingContext,
): FileGuess {
  const base = file.name.replace(/\.[^.]+$/, '');
  const lower = base.toLowerCase();
  const date =
    dateFromName(base) ?? new Date(file.lastModified ?? Date.now()).toISOString().slice(0, 10);
  let amount = amountFromName(base);
  let vendor = vendorFromName(base);
  const byId = new Map(ctx.categories.map((c) => [c.id, c]));

  if (/\bw-?9\b/i.test(lower))
    return guess('w9', 'Tax documents', 'Looks like a W-9 from the file name.', true, null);
  if (/1099|\birs\b|eftps|estimated[- _]?tax/i.test(lower))
    return guess(
      'tax_form',
      'Tax documents',
      'Looks like a tax form from the file name.',
      true,
      null,
    );
  if (/statement|\bstmt\b/i.test(lower))
    return guess(
      'statement',
      'Statements',
      'Looks like a statement from the file name.',
      true,
      null,
    );

  const txnId = matchTransaction(amount, date, ctx.ledger);
  const txn = txnId ? ctx.ledger.find((t) => t.id === txnId) : undefined;
  if (txn) {
    amount = txn.amount;
    vendor = txn.payee_name || vendor;
    const catId = txn.category_id ?? txn.suggested_category_id;
    const folder = folderForCategory(byId.get(catId ?? ''));
    const kind: FileKind = txn.amount > 0 ? 'invoice' : 'receipt';
    const sure = folder !== NEEDS_FOLDER;
    return guess(
      kind,
      folder,
      `Matches ${txn.payee_name || 'a transaction'} on ${txn.txn_date}.`,
      sure,
      txnId,
    );
  }

  if (/invoice|\binv\b/i.test(lower)) {
    if (amount != null) amount = Math.abs(amount);
    const revenue = ctx.categories.find((c) => c.code === 'revenue');
    return guess(
      'invoice',
      revenue ? `Income/${revenue.name}` : 'Income',
      'Looks like an invoice you sent.',
      true,
      null,
    );
  }
  if (amount != null) amount = -amount;

  const s = vendor
    ? suggest(
        { account_id: '', amount: amount ?? -1, description_raw: base, payee_name: vendor },
        ctx.rules,
        ctx.ledger,
      )
    : null;
  if (s) {
    const folder = folderForCategory(byId.get(s.category_id));
    return guess('receipt', folder, s.reason, folder !== NEEDS_FOLDER, null);
  }
  return guess(
    'receipt',
    NEEDS_FOLDER,
    "Couldn't tell from the name. Pick a folder and check the details.",
    false,
    null,
  );

  function guess(
    kind: FileKind,
    folder: string,
    note: string,
    sure: boolean,
    transactionId: string | null,
  ): FileGuess {
    const keepAmount = kind === 'receipt' || kind === 'invoice';
    return {
      vendor: vendor || (kind === 'tax_form' ? 'IRS' : 'Unknown'),
      date,
      amount: keepAmount ? amount : null,
      kind,
      folder,
      categoryId: categoryForFolder(folder, ctx.categories),
      transactionId,
      note,
      sure,
    };
  }
}

export const KIND_LABEL: Record<FileKind, string> = {
  receipt: 'Receipt',
  statement: 'Statement',
  invoice: 'Invoice',
  w9: 'W-9',
  tax_form: 'Tax form',
  contract: 'Contract',
  other: 'Document',
};

/** Files are kept APP_CONFIG.recordRetentionYears from the document date. */
export function retainUntil(docDate: string): string {
  const [y, m, d] = docDate.split('-');
  return `${Number(y) + APP_CONFIG.recordRetentionYears}-${m}-${d}`;
}

export async function sha256(blob: Blob): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Skips hidden files and OS clutter that come along with folder uploads. */
export function isJunk(name: string): boolean {
  return /^\./.test(name) || /^(thumbs\.db|desktop\.ini)$/i.test(name);
}
