import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { BooksStore } from '../../core/books.store';
import { longDate, money } from '../../core/format';
import { Account } from '../../core/models';
import {
  DEFAULT_HISTORY_DAYS,
  HISTORY_CHOICES,
  looksLikeTestData,
  stepStates,
  suggestLinks,
  suggestTransferPairs,
} from '../../core/guided-import';
import {
  EMPTY_GUIDED,
  GuidedState,
  readGuided,
  writeGuided,
} from '../../core/guided-import-state';
import { openPlaidLink } from '../../core/plaid-connect';
import { PageHead } from '../../layout/page-head';
import { AccountForm, accountTypeLabel } from '../../shared/account-form';
import { ImportDialog } from '../../shared/import-dialog';
import { Modal } from '../../shared/modal';
import { Toast } from '../../shared/toast.service';

const BACKUP_KEY = 'll_last_backup_download';
const LINK_TOKEN_KEY = 'll_plaid_link_token';
const NO_ACCOUNT_NAME = 'No account (to sort)';
const WEEK = 7 * 86_400_000;

/**
 * "Import your data": one guided stream with the steps in the order that avoids duplicates.
 * Each step opens only when the earlier ones are done, and says why when it is locked.
 */
@Component({
  selector: 'app-guided-import',
  imports: [FormsModule, RouterLink, PageHead, AccountForm, Modal, ImportDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './guided-import.html',
})
export class GuidedImport implements OnInit {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  private readonly router = inject(Router);
  protected readonly money = money;
  protected readonly longDate = longDate;
  protected readonly typeLabel = accountTypeLabel;
  protected readonly historyChoices = HISTORY_CHOICES;

  protected readonly state = signal<GuidedState>({ ...EMPTY_GUIDED });
  protected readonly lastExport = signal<string | null>(null);
  protected readonly open = signal(1);
  protected readonly historyDays = signal<number>(365);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly editing = signal<Partial<Account> | null>(null);
  protected readonly adding = signal(false);
  protected readonly importing = signal(false);
  protected readonly linkPick = signal<Record<string, string>>({});
  protected readonly pairPick = signal<Set<string>>(new Set());
  protected readonly pairsLoaded = signal(false);

  private get bizId(): string | null {
    return this.store.business()?.id ?? null;
  }

  protected readonly accounts = computed(() =>
    this.store.accounts().filter((a) => a.is_active && a.name !== NO_ACCOUNT_NAME),
  );
  protected readonly feedAccounts = computed(() =>
    this.accounts().filter((a) => !!a.bank_connection_id),
  );
  protected readonly manualAccounts = computed(() =>
    this.accounts().filter((a) => !a.bank_connection_id),
  );
  protected readonly connections = computed(() =>
    this.store.connections().filter((c) => c.status !== 'disconnected'),
  );

  protected readonly backupDone = computed(() => {
    const d = this.lastExport();
    return !!d && Date.now() - Date.parse(d) < WEEK;
  });
  protected readonly testDataLeft = computed(
    () =>
      !this.state().testDataIgnored &&
      looksLikeTestData(this.store.accounts(), this.store.connections()),
  );
  protected readonly feedMissing = computed(() =>
    Math.max(0, this.state().feedPlanned - this.feedAccounts().length),
  );
  protected readonly steps = computed(() =>
    stepStates({
      backupDone: this.backupDone(),
      testDataLeft: this.testDataLeft(),
      accountsConfirmed: this.state().accountsConfirmed,
      feedAccountsMissing: this.feedMissing(),
      banksStepDone: this.state().banksStepDone,
      filesStepDone: this.state().filesStepDone,
      checkStepDone: this.state().checkStepDone,
    }),
  );

  /** Accounts missing the last 4 digits that matching depends on (cash needs none). */
  protected readonly missingLast4 = computed(() =>
    this.manualAccounts().filter((a) => !a.mask_last4 && a.type !== 'cash'),
  );

  protected readonly links = computed(() => suggestLinks(this.accounts()));
  protected readonly unlinkedFeedPlanned = computed(() => {
    const suggested = new Set(this.links().map((l) => l.manualId));
    return this.manualAccounts().filter(
      (a) => this.state().fill[a.id] === 'feed' && !suggested.has(a.id),
    );
  });

  /** One table row per planned account: suggested bank account (same last 4) or none. */
  protected readonly linkRows = computed(() => {
    const suggested = new Map(this.links().map((l) => [l.manualId, l.feedId]));
    const ids = [...suggested.keys(), ...this.unlinkedFeedPlanned().map((a) => a.id)];
    return ids.map((id) => {
      const a = this.accounts().find((x) => x.id === id);
      return {
        id,
        name: a?.name ?? this.accountName(id),
        last4: a?.mask_last4 ?? '',
        suggested: suggested.get(id) ?? '',
      };
    });
  });

  /** Where each account's rows came from, so the owner can check them against statements. */
  protected readonly perAccount = computed(() =>
    this.accounts().map((a) => {
      const rows = this.store.ledger().filter((t) => t.account_id === a.id);
      const dates = rows.map((t) => t.txn_date).sort();
      return {
        a,
        fromFiles: rows.filter((t) => t.source === 'upload').length,
        fromBank: rows.filter((t) => t.source === 'bank_feed').length,
        first: dates[0] ?? null,
        last: dates.at(-1) ?? null,
      };
    }),
  );

  protected readonly transferIds = computed(
    () =>
      new Set(
        this.store
          .categories()
          .filter((c) => c.kind === 'non_pl' && c.code === 'transfer')
          .map((c) => c.id),
      ),
  );
  protected readonly pairs = computed(() =>
    suggestTransferPairs(
      this.store.ledger().filter((t) => !!this.byId(t.account_id)),
      this.transferIds(),
    ).map((p) => ({
      ...p,
      out: this.store.ledger().find((t) => t.id === p.outId)!,
      inn: this.store.ledger().find((t) => t.id === p.inId)!,
    })),
  );
  protected readonly waiting = computed(
    () => this.store.ledger().filter((t) => t.review_status === 'needs_review').length,
  );

  ngOnInit(): void {
    this.state.set(readGuided(this.bizId));
    this.refreshBackup();
    this.open.set(this.steps().find((s) => !s.done)?.step ?? 6);
    // Back from an OAuth bank: Plaid asks to be opened again with the address we were sent to.
    if (location.search.includes('oauth_state_id')) void this.resumeOauth();
  }

  private byId(id: string): Account | undefined {
    return this.store.accounts().find((a) => a.id === id);
  }

  protected accountName(id: string): string {
    return this.store.accountLabel(id);
  }

  private save(patch: Partial<GuidedState>): void {
    const next = { ...this.state(), ...patch };
    this.state.set(next);
    if (this.bizId) writeGuided(this.bizId, next);
  }

  protected go(step: number): void {
    if (this.steps()[step - 1].lockedReason) return;
    this.open.set(step);
    this.error.set('');
  }

  private advance(from: number): void {
    this.open.set(Math.min(6, from + 1));
  }

  // ---------------------------------------------------------------- 1 Safety

  protected refreshBackup(): void {
    try {
      this.lastExport.set(localStorage.getItem(BACKUP_KEY));
    } catch {
      this.lastExport.set(null);
    }
  }

  protected ignoreTestData(): void {
    this.save({ testDataIgnored: true });
  }

  // ---------------------------------------------------------------- 2 Accounts

  protected fillOf(a: Account): 'feed' | 'csv' {
    return a.bank_connection_id ? 'feed' : (this.state().fill[a.id] ?? 'csv');
  }

  protected setFill(a: Account, v: 'feed' | 'csv'): void {
    this.save({ fill: { ...this.state().fill, [a.id]: v }, accountsConfirmed: false });
  }

  protected async saveAccount(input: Partial<Account>): Promise<void> {
    try {
      const edit = this.editing();
      if (edit?.id) await this.store.updateAccount(edit.id, input);
      else await this.store.addAccount({ ...input, source: 'manual' });
      this.editing.set(null);
      this.adding.set(false);
      this.save({ accountsConfirmed: false });
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }

  protected confirmAccounts(): void {
    const planned = this.accounts().filter((a) => this.fillOf(a) === 'feed').length;
    this.save({ accountsConfirmed: true, feedPlanned: planned, banksStepDone: planned === 0 });
    this.advance(2);
  }

  // ---------------------------------------------------------------- 3 Connect banks

  protected async connect(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const token = await this.store.bankLinkToken(undefined, this.historyDays());
      try {
        sessionStorage.setItem(LINK_TOKEN_KEY, token);
        sessionStorage.setItem(`${LINK_TOKEN_KEY}_days`, String(this.historyDays()));
      } catch {
        /* an OAuth bank cannot resume without it; others are fine */
      }
      const e = await openPlaidLink(token);
      if (!e) return;
      const r = await this.store.connectBank(e, this.historyDays());
      this.toast.show(r.error ? r.error : `${e.institution} connected · ${r.inserted} rows to review`);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not connect the bank');
    } finally {
      this.busy.set(false);
    }
  }

  private async resumeOauth(): Promise<void> {
    let token: string | null = null;
    let days = DEFAULT_HISTORY_DAYS;
    try {
      token = sessionStorage.getItem(LINK_TOKEN_KEY);
      days = Number(sessionStorage.getItem(`${LINK_TOKEN_KEY}_days`)) || DEFAULT_HISTORY_DAYS;
    } catch {
      /* nothing saved */
    }
    if (!token) return;
    this.open.set(3);
    this.busy.set(true);
    try {
      const e = await openPlaidLink(token, false, location.href);
      if (e) await this.store.connectBank(e, days);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not finish the bank sign-in');
    } finally {
      try {
        sessionStorage.removeItem(LINK_TOKEN_KEY);
      } catch {
        /* ignore */
      }
      this.busy.set(false);
    }
  }

  protected async link(manualId: string, feedId: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const r = await this.store.mergeAccounts(manualId, feedId);
      this.toast.show(`Linked. ${r.moved} rows moved, ${r.duplicates_removed} duplicates removed.`);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected setLinkPick(manualId: string, feedId: string): void {
    this.linkPick.update((p) => ({ ...p, [manualId]: feedId }));
  }

  protected finishBanks(): void {
    this.save({ banksStepDone: true });
    this.advance(3);
  }

  // ---------------------------------------------------------------- 4 Files

  protected finishFiles(): void {
    this.save({ filesStepDone: true });
    this.loadPairs();
    this.advance(4);
  }

  // ---------------------------------------------------------------- 5 Duplicates and transfers

  private loadPairs(): void {
    this.pairPick.set(new Set(this.pairs().map((p) => p.outId)));
    this.pairsLoaded.set(true);
  }

  protected pairOn(outId: string): boolean {
    return this.pairPick().has(outId);
  }

  protected togglePair(outId: string, on: boolean): void {
    this.pairPick.update((s) => {
      const n = new Set(s);
      on ? n.add(outId) : n.delete(outId);
      return n;
    });
  }

  protected async markTransfers(): Promise<void> {
    const cat = this.store.categoryByCode().get('transfer');
    if (!cat) return void this.error.set('The Transfer category was not found.');
    const chosen = this.pairs().filter((p) => this.pairPick().has(p.outId));
    this.busy.set(true);
    this.error.set('');
    let done = 0;
    try {
      for (const p of chosen) {
        for (const t of [p.out, p.inn]) {
          if (this.store.isLocked(t)) continue;
          await this.store.updateTransaction(t.id, { category_id: cat.id, review_status: 'reviewed' });
        }
        done++;
      }
      this.toast.show(`${done} ${done === 1 ? 'transfer' : 'transfers'} marked`);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected finishCheck(): void {
    this.save({ checkStepDone: true });
    this.advance(5);
  }

  // ---------------------------------------------------------------- 6 Finish

  protected finish(): void {
    this.save({ finished: true });
    this.toast.show('Import finished. You can come back to any step.');
    void this.router.navigateByUrl('/accounts');
  }
}
