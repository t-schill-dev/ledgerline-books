import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { confidenceLabel } from '../../core/ai';
import { BooksStore } from '../../core/books.store';
import { normalize } from '../../core/categorize';
import { reviewFlag, ReviewFlag } from '../../core/csv-import';
import { money, shortDate } from '../../core/format';
import { Transaction } from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { CategorySelect } from '../../shared/category-select';
import { ReadDocDialog } from '../../shared/read-doc-dialog';
import { RuleDialog } from '../../shared/rule-dialog';
import { Toast } from '../../shared/toast.service';
import { TxnDrawer } from '../../shared/txn-drawer';

/** New transactions with their suggested category, waiting for the owner to accept. */
@Component({
  selector: 'app-review',
  imports: [PageHead, CategorySelect, RuleDialog, TxnDrawer, ReadDocDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './review.html',
})
export class Review implements OnInit {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly money = money;
  protected readonly shortDate = shortDate;
  /** Category picks made on this page before accepting, by transaction id. */
  protected readonly picks = signal<Record<string, string | null>>({});
  protected readonly ruleFor = signal<Transaction | null>(null);
  protected readonly open = signal<string | null>(null);
  protected readonly asking = signal(false);
  protected readonly reading = signal(false);
  protected readonly confidence = confidenceLabel;
  protected readonly items = this.store.reviewQueue;
  protected readonly count = computed(() => this.items().length);

  /** Rows the owner said are fine (not a duplicate, not recurring), for this visit. */
  private readonly dismissed = signal<ReadonlySet<string>>(new Set());
  /** Same amount in the same account as another transaction: a possible duplicate or recurring. */
  protected readonly flags = computed(() => {
    const known = this.live();
    const out = new Map<string, ReviewFlag>();
    for (const t of this.items()) {
      if (this.dismissed().has(t.id)) continue;
      const f = reviewFlag(
        { id: t.id, date: t.txn_date, amount: t.amount },
        t.account_id,
        known,
        t.payee_name || t.description_raw,
      );
      if (f) out.set(t.id, f);
    }
    return out;
  });
  private readonly live = computed(() =>
    this.store.transactions().filter((t) => !t.deleted_at && !t.excluded_at),
  );
  /** Possible duplicates first, then possible recurring, then the rest, each with a heading. */
  protected readonly rows = computed(() => {
    const flags = this.flags();
    const rank = (t: Transaction) => {
      const k = flags.get(t.id)?.kind;
      return k === 'duplicate' ? 0 : k === 'recurring' ? 1 : 2;
    };
    const by = this.sortBy();
    const name = (t: Transaction) => (t.payee_name || t.description_raw || '').toLowerCase();
    const within = (a: Transaction, b: Transaction) =>
      by === 'name'
        ? name(a).localeCompare(name(b)) || a.amount - b.amount
        : by === 'amount_desc'
          ? Math.abs(b.amount) - Math.abs(a.amount)
          : by === 'amount_asc'
            ? Math.abs(a.amount) - Math.abs(b.amount)
            : by === 'date_asc'
              ? a.txn_date.localeCompare(b.txn_date)
              : 0;
    const sorted = [...this.items()].sort((a, b) => rank(a) - rank(b) || within(a, b));
    const heads = ['Possible duplicates', 'Possible recurring', 'Everything else'];
    const hasFlags = sorted.some((t) => rank(t) < 2);
    return sorted.map((t, i) => ({
      t,
      flag: flags.get(t.id) ?? null,
      heading: hasFlags && (i === 0 || rank(sorted[i - 1]) !== rank(t)) ? heads[rank(t)] : null,
    }));
  });

  /** How rows are ordered inside each group. */
  protected readonly sortBy = signal<
    'default' | 'name' | 'amount_desc' | 'amount_asc' | 'date_asc'
  >('default');

  protected setSort(v: string): void {
    this.sortBy.set(v as ReturnType<typeof this.sortBy>);
  }

  protected dismiss(id: string): void {
    this.dismissed.update((s) => new Set(s).add(id));
  }

  /** Marks this one and every matching transaction (same account, amount and merchant) as recurring, and accepts the ones that already have a category. */
  protected async markRecurring(t: Transaction): Promise<void> {
    try {
      const rows = await this.store.setRecurring(t.id, true, { acceptSeries: true });
      this.toast.show(
        `Marked as recurring: ${rows.length} ${rows.length === 1 ? 'transaction' : 'transactions'}. Ones with a category are accepted.`,
      );
    } catch {
      this.dismiss(t.id);
      this.toast.show('Could not mark it; a closed month blocks it');
    }
  }

  /** The row is a repeat of one already booked: leave it out of the books. */
  protected async rejectDuplicate(t: Transaction): Promise<void> {
    await this.store.excludeTransaction(t.id);
    this.toast.show('Excluded as a duplicate. Restore it from Transactions if that was wrong.');
  }

  /** Ids ticked for a bulk edit. */
  protected readonly selected = signal<ReadonlySet<string>>(new Set());
  protected readonly selCount = computed(() => this.selected().size);
  protected readonly allSelected = computed(
    () => this.count() > 0 && this.items().every((t) => this.selected().has(t.id)),
  );
  protected readonly bulkCategory = signal<string | null>(null);

  protected toggle(id: string): void {
    this.selected.update((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  protected toggleAll(on: boolean): void {
    this.selected.set(on ? new Set(this.items().map((t) => t.id)) : new Set());
  }

  private chosen(): Transaction[] {
    return this.items().filter((t) => this.selected().has(t.id));
  }

  /** Runs one change on every ticked row; closed or reconciled rows are skipped and counted. */
  private async bulk(verb: string, fn: (t: Transaction) => Promise<unknown>): Promise<void> {
    let done = 0;
    let skipped = 0;
    for (const t of this.chosen()) {
      try {
        await fn(t);
        done++;
      } catch {
        skipped++;
      }
    }
    this.selected.set(new Set());
    this.toast.show(
      `${verb} ${done}${skipped ? ` · ${skipped} skipped (closed or reconciled)` : ''}`,
    );
  }

  protected bulkCategorize(): Promise<void> {
    const id = this.bulkCategory();
    if (!id) {
      this.toast.show('Choose a category first');
      return Promise.resolve();
    }
    return this.bulk('Filed', (t) => this.store.accept(t, id)).then(() =>
      this.store.suggestForNew().then(() => undefined),
    );
  }

  protected bulkAccount(accountId: string): Promise<void> {
    if (!accountId) return Promise.resolve();
    return this.bulk('Moved', (t) => this.store.updateTransaction(t.id, { account_id: accountId }));
  }

  protected bulkExclude(): Promise<void> {
    return this.bulk('Excluded', (t) => this.store.excludeTransaction(t.id));
  }

  ngOnInit(): void {
    // Rows added in the background (the bank feed) get rule and past-match suggestions on first view.
    if (!this.store.isDemo) void this.store.suggestForNew();
  }

  private static key(t: Transaction): string {
    return normalize(t.payee_name) || normalize(t.description_raw);
  }

  /**
   * What you chose for each merchant: filed transactions (latest wins) and picks made on this
   * page that are not accepted yet. It updates the moment you choose, with no refresh.
   */
  private readonly learned = computed(() => {
    const m = new Map<string, string>();
    const filed = this.store
      .ledger()
      .filter((t) => t.review_status === 'reviewed' && t.category_id)
      .sort((a, b) => a.txn_date.localeCompare(b.txn_date));
    for (const t of filed) {
      const k = Review.key(t);
      if (k) m.set(k, t.category_id!);
    }
    const picks = this.picks();
    for (const t of this.items()) {
      const k = Review.key(t);
      if (k && picks[t.id]) m.set(k, picks[t.id]!);
    }
    return m;
  });

  /** The category learned from an earlier choice, when this row has no suggestion of its own. */
  private learnedFor(t: Transaction): string | null {
    if (t.suggested_category_id || t.ai_category_id) return null;
    const k = Review.key(t);
    return (k && this.learned().get(k)) || null;
  }

  protected pick(t: Transaction): string | null {
    return this.picks()[t.id] ?? t.suggested_category_id ?? this.learnedFor(t);
  }

  protected setPick(t: Transaction, id: string | null): void {
    this.picks.update((p) => ({ ...p, [t.id]: id }));
  }

  protected sourceLabel(t: Transaction): string {
    if (this.picks()[t.id]) return 'Chosen by you';
    if (this.learnedFor(t)) return 'From your earlier choice for this merchant';
    return t.suggestion_source === 'rule'
      ? 'From your rule'
      : t.suggestion_source === 'past_match'
        ? 'From past transactions'
        : 'No suggestion yet';
  }

  protected async accept(t: Transaction): Promise<void> {
    const id = this.pick(t);
    if (!id) return this.toast.show('Choose a category first');
    await this.store.accept(t, id);
    await this.store.suggestForNew();
    this.toast.show(`Filed as ${this.store.categoryName(id)}`);
  }

  /** Files Claude's pick for one transaction, after the owner pressed the button. */
  protected async useAi(t: Transaction): Promise<void> {
    if (!t.ai_category_id) return;
    await this.store.accept(t, t.ai_category_id);
    await this.store.suggestForNew();
    this.toast.show(`Filed as ${this.store.categoryName(t.ai_category_id)}`);
  }

  protected async rejectAi(t: Transaction): Promise<void> {
    await this.store.rejectAi(t);
    this.toast.show('Suggestion removed');
  }

  protected async askClaude(): Promise<void> {
    this.asking.set(true);
    try {
      const r = await this.store.askClaude();
      this.toast.show(
        r.suggested
          ? `Claude made ${r.suggested} suggestion${r.suggested === 1 ? '' : 's'}${r.unsure ? ` · ${r.unsure} it could not tell` : ''}`
          : 'Claude could not tell for these',
      );
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Claude could not help this time');
    } finally {
      this.asking.set(false);
    }
  }

  protected async acceptAll(): Promise<void> {
    const ready = this.items().filter((t) => this.pick(t));
    for (const t of ready) await this.store.accept(t, this.pick(t));
    await this.store.suggestForNew();
    const left = this.count();
    this.toast.show(`Accepted ${ready.length}${left ? ` · ${left} still need a category` : ''}`);
  }
}
