import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../core/books.store';
import { suggest } from '../core/categorize';
import {
  ColumnMap,
  findPossibleDuplicate,
  guessColumns,
  matchAccount,
  KnownTxn,
  PossibleDuplicate,
  ImportRow,
  ParsedCsv,
  parseCsv,
  readRows,
  SAMPLE_CSV,
} from '../core/csv-import';
import { payeeFromDescription } from '../core/categorize';
import { coveredByFeed, feedCoverage, FeedCoverage, signSummary } from '../core/guided-import';
import { readGuided } from '../core/guided-import-state';
import { RouterLink } from '@angular/router';
import { money, shortDate, today } from '../core/format';
import { slug } from '../core/filing';
import { CategorySelect } from './category-select';
import { Modal } from './modal';
import { Toast } from './toast.service';

const NO_ACCOUNT_NAME = 'No account (to sort)';
/** Stands in for the catch-all account in the preview until it is made, which happens on Import. */
const PENDING_NO_ACCOUNT = '__no_account__';

interface PreviewRow extends ImportRow {
  payee: string;
  categoryId: string | null;
  how: 'rule' | 'past_match' | 'you' | null;
  include: boolean;
  duplicate: boolean;
  /** The bank feed already has this account's data from this date on, so the row would be a copy. */
  covered: boolean;
  /** Same account and exact amount as an earlier transaction that is not a regular charge. */
  possible: PossibleDuplicate | null;
  /** What the owner chose for a possible duplicate; null = not decided yet (imported, sent to Review). */
  decision: 'reject' | 'keep' | 'recurring' | null;
  /** The account this row will be imported into (defaults to the one chosen in step 1). */
  accountId: string;
}

/**
 * Three-step CSV import: choose account and file, match columns, confirm.
 * Rows with a category are filed as reviewed; rows without one go to Review.
 */
@Component({
  selector: 'app-import-dialog',
  imports: [FormsModule, Modal, CategorySelect, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './import-dialog.html',
})
export class ImportDialog implements OnInit {
  readonly accountId = input<string | null>(null);
  readonly closed = output<void>();
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly shortDate = shortDate;

  protected readonly step = signal(1);
  protected readonly account = signal<string | null>(null);
  protected readonly fileName = signal('');
  private rawText = '';
  private existingKeys = new Set<string>();
  private knownTxns: KnownTxn[] = [];
  private coverage: FeedCoverage = new Map();
  protected readonly csv = signal<ParsedCsv | null>(null);
  protected readonly map = signal<ColumnMap | null>(null);
  protected readonly preview = signal<PreviewRow[]>([]);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  /** These rows were paid from a personal account or card and are owed back by the business. */
  protected readonly ownerPaid = signal(false);
  protected readonly dragging = signal(false);
  protected readonly savedMap = signal(false);
  protected readonly accountName = computed(() => {
    const id = this.account();
    return id ? this.store.accountLabel(id) : 'no account chosen';
  });

  protected readonly sampleRows = computed(() => this.csv()?.rows.slice(0, 3) ?? []);
  protected readonly good = computed(() => this.preview().filter((r) => !r.error));
  protected readonly bad = computed(() => this.preview().filter((r) => r.error));
  protected readonly dupes = computed(() => this.good().filter((r) => r.duplicate).length);
  protected readonly toImport = computed(() =>
    this.good().filter((r) => r.include && !r.duplicate),
  );
  /** Rows that look like something already in the books and still need a decision. */
  protected readonly toCheck = computed(
    () => this.good().filter((r) => !r.duplicate && r.possible && !r.decision).length,
  );
  protected readonly rejected = computed(
    () => this.good().filter((r) => r.decision === 'reject').length,
  );
  protected readonly coveredCount = computed(
    () => this.good().filter((r) => r.covered && !r.duplicate && !r.include).length,
  );
  /** How many rows are money out and money in, and whether a card file looks upside down. */
  protected readonly signs = computed(() => {
    const acct = this.store.accounts().find((a) => a.id === this.account());
    return signSummary(this.good(), acct?.type === 'credit_card');
  });
  /** True until the owner has finished "Import your data" once. */
  protected readonly showGuidedHint = computed(() => {
    const id = this.store.business()?.id;
    return !readGuided(id).finished;
  });
  protected readonly accountList = computed(() => this.store.accounts().filter((a) => a.is_active));
  protected readonly PENDING_NO_ACCOUNT = PENDING_NO_ACCOUNT;
  /** True when the catch-all account is not made yet, so the row menus offer it as a stand-in. */
  protected readonly bucketPending = computed(
    () => !this.store.accounts().some((a) => a.name === NO_ACCOUNT_NAME),
  );
  protected readonly matched = computed(
    () =>
      this.good().filter((r) => !r.duplicate && (r.how === 'rule' || r.how === 'past_match'))
        .length,
  );

  ngOnInit(): void {
    this.account.set(
      this.accountId() ?? this.store.accounts().find((a) => a.is_active)?.id ?? null,
    );
  }

  protected onDrop(e: DragEvent): void {
    e.preventDefault();
    this.dragging.set(false);
    const f = e.dataTransfer?.files[0];
    if (f) void this.readFile(f);
  }

  protected onPick(e: Event): void {
    const el = e.target as HTMLInputElement;
    const f = el.files?.[0];
    if (f) void this.readFile(f);
    el.value = '';
  }

  protected useSample(): void {
    void this.load('sample-bank-export.csv', SAMPLE_CSV);
  }

  private async readFile(f: File): Promise<void> {
    if (!/\.csv$/i.test(f.name) && f.type !== 'text/csv') {
      this.error.set(
        `${f.name} isn't a CSV file. Download your transactions as CSV from your bank's website.`,
      );
      return;
    }
    await this.load(f.name, await f.text());
  }

  private async load(name: string, text: string): Promise<void> {
    this.error.set('');
    const csv = parseCsv(text);
    if (!csv.header.length || !csv.rows.length)
      return this.error.set('That file has no rows to import.');
    this.fileName.set(name);
    this.rawText = text;
    this.csv.set(csv);
    const acct = this.account();
    const saved = acct ? ((await this.store.lastColumnMap(acct)) as ColumnMap | null) : null;
    // A saved map only applies to a file with the same column headings; any other layout is guessed.
    const sameHeader =
      !!saved?.header &&
      saved.header.length === csv.header.length &&
      saved.header.every((h, i) => h === csv.header[i]);
    const usable =
      saved &&
      sameHeader &&
      Math.max(
        saved.date,
        saved.description,
        saved.amount ?? 0,
        saved.debit ?? 0,
        saved.credit ?? 0,
      ) < csv.header.length;
    this.savedMap.set(!!usable);
    const guess = guessColumns(csv.header, csv.rows);
    // The optional columns of a saved map must exist in this file and not repeat the description.
    const fits = (i: number | null | undefined) =>
      i == null || (i >= 0 && i < csv.header.length && i !== saved?.description);
    const keep = (k: 'notes' | 'account' | 'paidFrom') =>
      saved && k in saved && fits(saved[k]) ? saved[k] : guess[k];
    // A map saved before these options existed gets them from the header names.
    this.map.set(
      usable
        ? {
            ...saved,
            notes: keep('notes'),
            account: keep('account'),
            paidFrom: keep('paidFrom'),
            moreNotes: 'moreNotes' in saved ? saved.moreNotes : guess.moreNotes,
          }
        : guess,
    );
    this.step.set(2);
  }

  /** Where a column of the file can go in Ledgerline. */
  protected readonly targets = [
    { id: 'skip', label: "Don't import" },
    { id: 'date', label: 'Date' },
    { id: 'description', label: 'Description (payee)' },
    { id: 'amount', label: 'Amount (one column, money out is negative)' },
    { id: 'debit', label: 'Money out (separate column)' },
    { id: 'credit', label: 'Money in (separate column)' },
    { id: 'notes', label: 'Notes' },
    { id: 'account', label: 'Account' },
    { id: 'paidFrom', label: 'Paid from (marks "Personal" as paid personally)' },
  ] as const;

  private static readonly HINTS: Record<string, string> = {
    date: 'Transaction date',
    description: 'Shown as the payee and used for rules and matching',
    amount: 'Transaction amount',
    debit: 'Transaction amount (money out)',
    credit: 'Transaction amount (money in)',
    notes: 'Saved as the transaction notes. Several columns can go here.',
    account: 'Matched to your accounts by name or last 4 digits; blank goes to No account',
    paidFrom: 'A value with "Personal" marks it as paid personally',
  };

  /** The guess for this file, to tell suggested columns from ones the owner or an old import chose. */
  private readonly guessed = computed(() => {
    const c = this.csv();
    return c ? guessColumns(c.header, c.rows) : null;
  });

  /** "Suggested" when the column sits where the header or values point; "Check" for a required field the guess could not place. */
  protected badge(i: number): string {
    const g = this.guessed();
    const m = this.map();
    if (!g || !m) return '';
    const t = this.targetOf(i);
    if (t === 'skip') return '';
    const role = t === 'amount' || t === 'debit' || t === 'credit' ? 'amount' : t;
    if ((g.unsure as string[] | undefined)?.includes(role)) return 'check';
    const same =
      (t === 'date' && g.date === i) ||
      (t === 'description' && g.description === i) ||
      (t === 'amount' && g.amount === i) ||
      (t === 'debit' && g.debit === i) ||
      (t === 'credit' && g.credit === i) ||
      (t === 'account' && g.account === i) ||
      (t === 'paidFrom' && g.paidFrom === i) ||
      (t === 'notes' && (g.notes === i || !!g.moreNotes?.includes(i)));
    return same ? 'suggested' : '';
  }

  protected hint(id: string): string {
    return ImportDialog.HINTS[id] ?? '';
  }

  /** A few different values from a column, to show what it holds. */
  protected examples(i: number): string {
    const seen: string[] = [];
    for (const r of this.csv()!.rows) {
      const v = (r[i] ?? '').trim();
      if (v && !seen.includes(v)) seen.push(v);
      if (seen.length === 3) break;
    }
    return seen.join(' · ') || '(empty)';
  }

  protected targetOf(i: number): string {
    const m = this.map();
    if (!m) return 'skip';
    if (m.date === i) return 'date';
    if (m.description === i) return 'description';
    if (m.amount === i) return 'amount';
    if (m.debit === i) return 'debit';
    if (m.credit === i) return 'credit';
    if (m.account === i) return 'account';
    if (m.paidFrom === i) return 'paidFrom';
    if (m.notes === i || m.moreNotes?.includes(i)) return 'notes';
    return 'skip';
  }

  /** Sends one column to a Ledgerline field. Each field takes one column, except Notes. */
  protected setTarget(i: number, target: string): void {
    const m = this.map();
    if (!m) return;
    if (this.targetOf(i) === target) return;
    const notes = [m.notes, ...(m.moreNotes ?? [])].filter(
      (x): x is number => x != null && x !== i,
    );
    const next: ColumnMap = {
      ...m,
      // Date and description always have a column; picking another column for them moves the role.
      amount: m.amount === i ? null : m.amount,
      debit: m.debit === i ? null : m.debit,
      credit: m.credit === i ? null : m.credit,
      account: m.account === i ? null : m.account,
      paidFrom: m.paidFrom === i ? null : m.paidFrom,
      notes: notes[0] ?? null,
      moreNotes: notes.slice(1),
    };
    if (target === 'date') {
      if (m.description === i) next.description = m.date;
      next.date = i;
    } else if (target === 'description') {
      if (m.date === i) next.date = m.description;
      next.description = i;
    } else if (target === 'amount') Object.assign(next, { amount: i, debit: null, credit: null });
    else if (target === 'debit') Object.assign(next, { debit: i, amount: null });
    else if (target === 'credit') Object.assign(next, { credit: i, amount: null });
    else if (target === 'account') next.account = i;
    else if (target === 'paidFrom') next.paidFrom = i;
    else if (target === 'notes') {
      const all = [...notes, i];
      next.notes = all[0];
      next.moreNotes = all.slice(1);
    }
    this.map.set(next);
  }

  /** Every Ledgerline field this import can fill, with the file column feeding it, or none. */
  protected readonly fieldSummary = computed(() => {
    const m = this.map();
    const h = this.csv()?.header ?? [];
    const name = (i: number | null | undefined) => (i == null ? '' : h[i] || `Column ${i + 1}`);
    const list = (...ix: (number | null | undefined)[]) =>
      ix
        .filter((i) => i != null)
        .map(name)
        .join(' + ');
    if (!m) return [];
    return [
      { field: 'Date', from: list(m.date), where: 'Transaction list and detail' },
      {
        field: 'Description (payee)',
        from: list(m.description),
        where: 'Transaction list and detail',
      },
      {
        field: 'Amount',
        from: m.amount != null ? list(m.amount) : list(m.debit, m.credit),
        where: 'Transaction list and detail',
      },
      {
        field: 'Notes',
        from: list(m.notes, ...(m.moreNotes ?? [])),
        where: 'Transaction detail only',
      },
      {
        field: 'Account',
        from: list(m.account),
        where: 'Transaction list and detail',
        empty: 'Account chosen in step 1',
      },
      { field: 'Paid personally', from: list(m.paidFrom), where: 'Transaction list and detail' },
    ];
  });

  /** Fields no file column can fill; they are set after the import. */
  protected readonly laterFields = [
    ['Category', 'filled by your rules and past matches, or in Review'],
    ['Business use %', 'set in the transaction detail'],
    ['Receipts and files', 'attached in the transaction detail'],
  ];

  /** Date and description columns can only be moved, not switched off. */
  protected isRequired(i: number): boolean {
    const m = this.map();
    return !!m && (m.date === i || m.description === i);
  }

  /** Something the file still needs before it can be previewed, or an empty string. */
  protected mapProblem(): string {
    const m = this.map();
    if (!m) return '';
    if (m.date === m.description) return 'Date and Description need different columns.';
    if (m.amount == null && m.debit == null && m.credit == null)
      return 'Choose a column for Amount, or for Money out and Money in.';
    return '';
  }

  protected setMap(patch: Partial<ColumnMap>): void {
    this.map.update((m) => (m ? { ...m, ...patch } : m));
  }

  protected async buildPreview(): Promise<void> {
    const acct = this.account();
    if (!acct) return this.error.set('Choose the account these transactions belong to.');
    const rows = readRows(this.csv()!, this.map()!);
    this.existingKeys = new Set(
      this.store
        .transactions()
        .filter((t) => t.external_id)
        .map((t) => `${t.account_id}|${t.external_id}`),
    );
    this.knownTxns = this.store.transactions().filter((t) => !t.deleted_at && !t.excluded_at);
    const history = this.store.ledger();
    // With an account column, each row goes to the account it names. Blank or unknown ones go to
    // a "No account (to sort)" account until they are reviewed and moved.
    const m = this.map()!;
    const accts = this.store.accounts();
    const named = (r: ImportRow) => (m.account != null ? matchAccount(r.accountText, accts) : acct);
    const noAccount =
      this.store.accounts().find((a) => a.name === NO_ACCOUNT_NAME)?.id ?? PENDING_NO_ACCOUNT;
    this.coverage = feedCoverage(accts, this.store.transactions());
    this.preview.set(rows.map((r) => this.makeRow(r, named(r) ?? noAccount)));
    this.error.set('');
    this.step.set(3);
  }

  /** Builds one preview row for an account: its category suggestion, duplicate checks and feed coverage. */
  private makeRow(r: ImportRow, acct: string): PreviewRow {
    const payee = r.description ? payeeFromDescription(r.description) : '';
    const s = r.error
      ? null
      : suggest(
          { account_id: acct, amount: r.amount!, description_raw: r.description, payee_name: payee },
          this.store.rules(),
          this.store.ledger(),
        );
    const duplicate = this.existingKeys.has(`${acct}|${r.externalId}`);
    const covered = !r.error && !duplicate && coveredByFeed(this.coverage, acct, r.date);
    return {
      ...r,
      accountId: acct,
      payee,
      categoryId: s?.category_id ?? null,
      how: s?.source ?? null,
      include: !duplicate && !covered,
      duplicate,
      covered,
      ...this.flag(r, acct, duplicate),
    };
  }

  /** Turns one row upside down (money in becomes money out and the other way round). */
  protected flipRow(line: number): void {
    this.flipWhere((r) => r.line === line);
  }

  /** Flips every row of one sign, for example the few income rows in a file of expenses. */
  protected flipSigned(sign: 'in' | 'out'): void {
    this.flipWhere((r) => (sign === 'in' ? r.amount! > 0 : r.amount! < 0));
  }

  private flipWhere(test: (r: PreviewRow) => boolean): void {
    this.preview.update((rows) =>
      rows.map((r) => {
        if (r.error || r.amount == null || !test(r)) return r;
        const amount = -r.amount;
        const n = r.externalId.split('|').at(-1) ?? '1';
        const next: ImportRow = {
          ...r,
          amount,
          externalId: `csv:${r.date}|${amount}|${r.description.toLowerCase()}|${n}`,
        };
        const row = this.makeRow(next, r.accountId);
        // Keep what the owner already chose for the category, and whether the row is included.
        return {
          ...row,
          ...(r.how === 'you' ? { categoryId: r.categoryId, how: r.how } : {}),
          include: row.duplicate ? false : r.include,
        };
      }),
    );
  }

  protected setCategory(line: number, id: string | null): void {
    this.preview.update((rows) =>
      rows.map((r) => (r.line === line ? { ...r, categoryId: id, how: 'you' } : r)),
    );
  }

  /** Moves one row to another account; it may then turn out to be already imported there. */
  protected setRowAccount(line: number, accountId: string): void {
    this.preview.update((rows) =>
      rows.map((r) => {
        if (r.line !== line) return r;
        return { ...r, ...this.moved(r, accountId) };
      }),
    );
  }

  /** What changes about a row when it moves to another account. */
  private moved(r: PreviewRow, accountId: string): Partial<PreviewRow> {
    const duplicate = this.existingKeys.has(`${accountId}|${r.externalId}`);
    const covered = !r.error && !duplicate && coveredByFeed(this.coverage, accountId, r.date);
    return {
      accountId,
      duplicate,
      covered,
      include: !duplicate && !covered,
      ...this.flag(r, accountId, duplicate),
    };
  }

  protected setAllAccounts(accountId: string): void {
    if (!accountId) return;
    this.preview.update((rows) =>
      rows.map((r) => ({ ...r, ...this.moved(r, accountId) })),
    );
  }

  /** The catch-all account for rows whose account is blank or unknown; made the first time it is needed. */
  private async noAccountId(): Promise<string> {
    const found = this.store.accounts().find((a) => a.name === NO_ACCOUNT_NAME);
    if (found) return found.id;
    const a = await this.store.addAccount({
      name: NO_ACCOUNT_NAME,
      type: 'checking',
      source: 'manual',
      opening_balance: 0,
      is_active: true,
    });
    return a.id;
  }

  /** Exact twins are handled by the "already imported" rule; the rest are checked by amount. */
  private flag(
    r: ImportRow,
    accountId: string,
    duplicate: boolean,
  ): Pick<PreviewRow, 'possible' | 'decision'> {
    const possible =
      duplicate || r.error
        ? null
        : findPossibleDuplicate({ date: r.date!, amount: r.amount! }, accountId, this.knownTxns);
    return { possible, decision: null };
  }

  /** "Duplicate, reject" leaves the row out; "Not a duplicate, keep" imports it as is. */
  protected decide(line: number, decision: 'reject' | 'keep' | 'recurring'): void {
    this.preview.update((rows) =>
      rows.map((r) => (r.line === line ? { ...r, decision, include: decision !== 'reject' } : r)),
    );
  }

  protected undecide(line: number): void {
    this.preview.update((rows) =>
      rows.map((r) => (r.line === line ? { ...r, decision: null, include: true } : r)),
    );
  }

  protected toggle(line: number, include: boolean): void {
    this.preview.update((rows) => rows.map((r) => (r.line === line ? { ...r, include } : r)));
  }

  /** Keeps the bank file in Files › Statements so the source of every row stays on record. */
  private async keepStatement(accountId: string, dates: string[]): Promise<string | null> {
    try {
      const blob = new Blob([this.rawText], { type: 'text/csv' });
      const { hash, existing } = await this.store.findDuplicate(blob);
      if (existing) return existing.id;
      const a = this.store.accounts().find((x) => x.id === accountId);
      const last = [...dates].sort().at(-1) ?? today();
      const who = [a?.institution_name, a?.name].filter(Boolean).map((x) => slug(x!));
      const f = await this.store.saveFile(blob, {
        file_name: `${last}_${who.join('_') || 'Bank'}_Import.csv`,
        original_name: this.fileName(),
        folder_path: 'Statements',
        kind: 'statement',
        vendor_name: a?.institution_name ?? a?.name ?? null,
        amount: null,
        doc_date: last,
        hash,
      });
      return f.id;
    } catch {
      return null;
    }
  }

  protected async commit(): Promise<void> {
    const rows = this.toImport();
    const acct = this.account()!;
    const makeBucket = rows.some((r) => r.accountId === PENDING_NO_ACCOUNT);
    if (!rows.length)
      return this.error.set('Nothing to import. Every row is a duplicate or unchecked.');
    this.busy.set(true);
    try {
      const bucketId = makeBucket ? await this.noAccountId() : '';
      const batch = await this.store.recordImport({
        account_id: acct,
        format: 'csv',
        column_map: {
          ...this.map(),
          unsure: undefined,
          header: this.csv()!.header,
        } as unknown as Record<string, unknown>,
        rows_total: this.preview().length,
        status: 'processing',
      });
      const created = await this.store.addTransactions(
        rows.map((r) => ({
          account_id: r.accountId === PENDING_NO_ACCOUNT ? bucketId : r.accountId,
          txn_date: r.date!,
          amount: r.amount!,
          description_raw: r.description,
          payee_name: r.payee,
          ...(r.notes ? { memo: r.notes } : {}),
          owner_paid: (this.ownerPaid() || r.paidPersonally) && r.amount! < 0,
          external_id: r.externalId,
          source: 'upload' as const,
          import_batch_id: batch.id,
          ...(r.categoryId ? { category_id: r.categoryId } : {}),
          ...(r.decision === 'recurring' ? { is_recurring: true } : {}),
          // An undecided possible duplicate is imported but waits in Review for a second look.
          review_status:
            r.categoryId && !(r.possible && !r.decision)
              ? ('reviewed' as const)
              : ('needs_review' as const),
        })),
      );
      const waiting = created.filter((t) => t.review_status === 'needs_review').length;
      const fileId = await this.keepStatement(
        acct,
        rows.map((r) => r.date!),
      );
      await this.store.updateImport(batch.id, {
        file_id: fileId,
        rows_imported: created.length,
        rows_duplicate: this.dupes() + this.rejected(),
        status: waiting ? 'needs_review' : 'complete',
      });
      this.toast.show(
        `Imported ${created.length} transactions${waiting ? ` · ${waiting} waiting in Review` : ''}`,
      );
      this.closed.emit();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
}
