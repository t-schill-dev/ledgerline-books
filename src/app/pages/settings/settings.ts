import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { APP_CONFIG } from '../../core/app-config';
import { backupFileName, buildSnapshot, downloadJson } from '../../core/backup';
import { BooksStore } from '../../core/books.store';
import { describeRule } from '../../core/categorize';
import { sizeLabel } from '../../core/file-io';
import { dateTime, longDate, money0, shortDate } from '../../core/format';
import {
  BankConnection,
  Backup,
  Business,
  CategorizationRule,
  FilingStatus,
} from '../../core/models';
import { PageHead } from '../../layout/page-head';
import { PeoplePanel } from './people-panel';
import { RuleDialog } from '../../shared/rule-dialog';
import { CloseBooksPanel } from './close-books-panel';
import { CategoryManager } from './category-manager';
import { openPlaidLink } from '../../core/plaid-connect';
import { AiPanel } from './ai-panel';
import { DeletedPanel } from './deleted-panel';
import { ResetPanel } from './reset-panel';
import { ConnectorPanel } from './connector-panel';
import { HubPanel } from './hub-panel';
import { PasswordPanel } from './password-panel';
import { RecentErrorsPanel } from './recent-errors-panel';
import { TwoFactorPanel } from './two-factor-panel';
import { Toast } from '../../shared/toast.service';

const LAST_EXPORT_KEY = 'll_last_backup_download';

const STATUS: Record<BankConnection['status'], [string, string]> = {
  active: ['Connected', 'ok'],
  needs_reauth: ['Sign in again', 'warn'],
  error: ['Sync error', 'bad'],
  disconnected: ['Disconnected', 'neutral'],
};

/** Business and tax profile, bank connections, backups, rules and categories. */
@Component({
  selector: 'app-settings',
  imports: [
    FormsModule,
    PageHead,
    RuleDialog,
    CategoryManager,
    PasswordPanel,
    TwoFactorPanel,
    PeoplePanel,
    CloseBooksPanel,
    RecentErrorsPanel,
    AiPanel,
    DeletedPanel,
    ResetPanel,
    ConnectorPanel,
    HubPanel,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings.html',
})
export class Settings implements OnInit {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  /** Settings are grouped into sections; one shows at a time. */
  protected readonly sections = [
    { id: 'business', label: 'Business and people' },
    { id: 'data', label: 'Banks and data' },
    { id: 'rules', label: 'Categories and rules' },
    { id: 'security', label: 'Security' },
    { id: 'connections', label: 'Connections' },
  ] as const;
  protected readonly section = signal<(typeof this.sections)[number]['id']>('business');
  protected readonly describe = describeRule;
  protected readonly shortDate = shortDate;
  protected readonly longDate = longDate;
  protected readonly dateTime = dateTime;
  protected readonly money0 = money0;
  protected readonly sizeLabel = sizeLabel;
  protected readonly config = APP_CONFIG;

  // ------------------------------------------------------------ profile
  protected form = {
    legal_name: '',
    full_name: '',
    entity_type: 'smllc' as Business['entity_type'],
    tax_form: 'schedule_c' as Business['tax_form'],
    accounting_method: 'cash' as Business['accounting_method'],
    filing_status: 'single' as FilingStatus,
    state: '',
    state_rate_pct: 0,
    other_income: 0,
  };
  protected readonly savingProfile = signal(false);
  protected readonly dirty = signal(false);

  ngOnInit(): void {
    this.resetForm();
    void this.loadBackups();
  }

  protected resetForm(): void {
    const b = this.store.business();
    const p = this.store.profile();
    this.form = {
      legal_name: b?.legal_name ?? '',
      full_name: p?.full_name ?? '',
      entity_type: b?.entity_type ?? 'smllc',
      tax_form: b?.tax_form ?? 'schedule_c',
      accounting_method: b?.accounting_method ?? 'cash',
      filing_status: p?.filing_status ?? 'single',
      state: p?.state ?? '',
      // Stored as a fraction (0.05); edited as a percent (5).
      state_rate_pct: +((p?.state_tax_rate ?? 0) * 100).toFixed(2),
      other_income: p?.other_income_estimate ?? 0,
    };
    this.dirty.set(false);
  }

  protected entityChanged(): void {
    const map: Record<Business['entity_type'], Business['tax_form']> = {
      sole_prop: 'schedule_c',
      smllc: 'schedule_c',
      multi_llc: '1065',
      s_corp: '1120s',
      c_corp: '1120',
    };
    this.form.tax_form = map[this.form.entity_type];
    this.dirty.set(true);
  }

  protected async saveProfile(): Promise<void> {
    const f = this.form;
    const rate = Number(f.state_rate_pct);
    const other = Number(f.other_income);
    if (!f.legal_name.trim()) return this.toast.show('Enter the business name');
    const max = APP_CONFIG.maxStateTaxRatePct;
    if (!(rate >= 0 && rate <= max))
      return this.toast.show(`State tax rate should be 0 to ${max}%`);
    if (!(other >= 0)) return this.toast.show('Other income can’t be negative');
    this.savingProfile.set(true);
    try {
      await this.store.saveBusinessProfile({
        legal_name: f.legal_name.trim(),
        full_name: f.full_name.trim(),
        entity_type: f.entity_type,
        tax_form: f.tax_form,
        accounting_method: f.accounting_method,
        filing_status: f.filing_status,
        state: f.state.trim().toUpperCase() || null,
      });
      await this.store.updateProfile({
        state_tax_rate: Math.round(rate * 100) / 10000,
        other_income_estimate: Math.round(other),
      });
      this.resetForm();
      this.toast.show('Profile saved');
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Could not save');
    } finally {
      this.savingProfile.set(false);
    }
  }

  // ------------------------------------------------------------ bank connections
  protected readonly connections = computed(() =>
    [...this.store.connections()].sort(
      (a, b) =>
        Number(a.status === 'disconnected') - Number(b.status === 'disconnected') ||
        (a.institution_name ?? '').localeCompare(b.institution_name ?? ''),
    ),
  );
  protected readonly connecting = signal(false);
  protected readonly newBank = signal('');
  protected readonly busyId = signal<string | null>(null);

  protected status(c: BankConnection): [string, string] {
    return STATUS[c.status];
  }

  protected accountsLabel(c: BankConnection): string {
    const names = this.store.accountsFor(c.id).map((a) => a.name);
    return names.length ? names.join(', ') : 'No accounts linked';
  }

  /** Demo only: real connections go through Plaid's sign-in window. */
  protected async connectDemo(): Promise<void> {
    const name = this.newBank().trim();
    if (!name) return this.toast.show('Enter the bank name');
    await this.store.addConnection({
      provider: 'plaid',
      institution_name: name,
      status: 'active',
      last_synced_at: new Date().toISOString(),
    });
    this.newBank.set('');
    this.connecting.set(false);
    this.toast.show(`${name} connected (demo)`);
  }

  /** Opens Plaid's sign-in window (real mode only). */
  protected async connectBank(): Promise<void> {
    this.busyId.set('new');
    try {
      const e = await openPlaidLink(await this.store.bankLinkToken());
      if (!e) return;
      const r = await this.store.connectBank(e);
      this.toast.show(
        r.error ? r.error : `${e.institution} connected · ${r.inserted} new to review`,
      );
    } catch (err) {
      this.toast.show(err instanceof Error ? err.message : 'Could not connect the bank');
    } finally {
      this.busyId.set(null);
    }
  }

  protected async sync(c: BankConnection): Promise<void> {
    if (this.store.bankFeedConfigured) {
      this.busyId.set(c.id);
      try {
        const r = await this.store.syncBank(c);
        this.toast.show(
          r.error ?? (r.recent ? 'Already synced a moment ago' : `${r.inserted} new to review`),
        );
      } catch (err) {
        this.toast.show(err instanceof Error ? err.message : 'Could not sync');
      } finally {
        this.busyId.set(null);
      }
      return;
    }
    if (!this.store.isDemo) return this.toast.show('Bank sync starts once the bank feed is set up');
    await this.run(c, { status: 'active', last_error: null, last_synced_at: now() });
    this.toast.show(`${c.institution_name} is up to date`);
  }

  protected async reauth(c: BankConnection): Promise<void> {
    if (this.store.bankFeedConfigured) {
      this.busyId.set(c.id);
      try {
        const done = await openPlaidLink(await this.store.bankLinkToken(c), true);
        if (!done) return;
        const r = await this.store.syncBank(c);
        this.toast.show(r.error ?? `Signed in again · ${r.inserted} new to review`);
      } catch (err) {
        this.toast.show(err instanceof Error ? err.message : 'Could not sign in to the bank');
      } finally {
        this.busyId.set(null);
      }
      return;
    }
    if (!this.store.isDemo)
      return this.toast.show('Signing in again needs the bank feed to be set up');
    await this.run(c, { status: 'active', last_error: null, last_synced_at: now() });
    this.toast.show(`Signed in to ${c.institution_name} again`);
  }

  protected async disconnect(c: BankConnection): Promise<void> {
    const msg =
      `Disconnect ${c.institution_name ?? 'this bank'}? New transactions stop coming in. ` +
      'Everything already imported stays in your books.';
    if (!confirm(msg)) return;
    if (this.store.bankFeedConfigured) {
      this.busyId.set(c.id);
      try {
        await this.store.disconnectBank(c);
      } catch (err) {
        this.toast.show(err instanceof Error ? err.message : 'Could not disconnect');
      } finally {
        this.busyId.set(null);
      }
      return this.toast.show(`${c.institution_name} disconnected`);
    }
    await this.run(c, { status: 'disconnected' });
    this.toast.show(`${c.institution_name} disconnected`);
  }

  private async run(c: BankConnection, patch: Partial<BankConnection>): Promise<void> {
    this.busyId.set(c.id);
    try {
      await this.store.updateConnection(c.id, patch);
    } finally {
      this.busyId.set(null);
    }
  }

  // ------------------------------------------------------------ backups
  protected readonly backups = signal<Backup[]>([]);
  protected readonly backupsError = signal(false);
  protected readonly lastBackup = computed(() =>
    this.backups().find((b) => b.status === 'success'),
  );
  protected readonly lastExport = signal(readLastExport());
  protected readonly exporting = signal(false);

  private async loadBackups(): Promise<void> {
    if (this.store.isDemo) return;
    try {
      const rows = await this.store.backend.select('backups');
      this.backups.set(rows.sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, 8));
    } catch {
      this.backupsError.set(true);
    }
  }

  protected backupAge(b: Backup): number {
    return Math.floor((Date.now() - Date.parse(b.finished_at ?? b.started_at)) / 86_400_000);
  }

  /** Downloads every row the business owns as one JSON file. */
  protected async exportAll(): Promise<boolean> {
    const biz = this.store.business();
    const user = this.store.user();
    if (!biz || !user) return false;
    this.exporting.set(true);
    try {
      const db = this.store.backend;
      const own = { business_id: biz.id };
      const [
        profiles,
        accounts,
        categories,
        transactions,
        rules,
        files,
        batches,
        connections,
        payments,
        trips,
        categoryPrefs,
      ] = await Promise.all([
        db.select('profiles', { id: user.id }),
        db.select('accounts', own),
        db.select('categories'),
        db.select('transactions', own),
        db.select('categorization_rules', own),
        db.select('files', own),
        db.select('import_batches', own),
        db.select('bank_connections', own),
        db.select('estimated_payments', own),
        db.select('mileage_logs', own),
        db.select('category_preferences', own),
      ]);
      const snap = buildSnapshot(
        {
          profiles,
          businesses: [biz],
          accounts,
          categories,
          category_preferences: categoryPrefs,
          transactions,
          categorization_rules: rules,
          files,
          reconciliations: this.store.reconciliations(),
          transaction_splits: this.store.splits(),
          transaction_files: this.store.fileLinks(),
          import_batches: batches,
          bank_connections: connections,
          estimated_payments: payments,
          mileage_logs: trips,
        },
        biz.id,
      );
      downloadJson(backupFileName(biz.legal_name), snap);
      this.lastExport.set(snap.exported_at);
      try {
        localStorage.setItem(LAST_EXPORT_KEY, snap.exported_at);
      } catch {
        /* private mode: the date just isn't remembered */
      }
      this.toast.show(`Backup downloaded: ${transactions.length} transactions`);
      return true;
    } catch (e) {
      this.toast.show(e instanceof Error ? e.message : 'Backup failed');
      return false;
    } finally {
      this.exporting.set(false);
    }
  }

  /** Handed to the Reset data panel so it can take a backup first. */
  protected readonly takeBackup = (): Promise<boolean> => this.exportAll();

  // ------------------------------------------------------------ rules and categories
  protected readonly editing = signal<CategorizationRule | 'new' | null>(null);
  protected readonly rules = computed(() =>
    [...this.store.rules()].sort((a, b) => b.created_at.localeCompare(a.created_at)),
  );

  protected accountName(id: string | null): string {
    return id ? (this.store.accounts().find((a) => a.id === id)?.name ?? '') : '';
  }

  protected editRule(): CategorizationRule | null {
    const e = this.editing();
    return e === 'new' ? null : e;
  }
}

function now(): string {
  return new Date().toISOString();
}

function readLastExport(): string | null {
  try {
    return localStorage.getItem(LAST_EXPORT_KEY);
  } catch {
    return null;
  }
}
