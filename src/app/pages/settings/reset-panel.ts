import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BooksStore } from '../../core/books.store';
import { longDate } from '../../core/format';
import { Toast } from '../../shared/toast.service';

/** The phrase the owner types before anything is erased. The database checks it too. */
const PHRASE = 'RESET DATA';

/** Settings → Reset data: erase money data and accounts to start fresh (owner only). */
@Component({
  selector: 'app-reset-panel',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `@if (store.isOwner()) {
    <div class="panel-h">
      <h2>Reset data</h2>
    </div>
    <p class="sub" style="margin:0 0 8px">
      Starts the books over. This erases every transaction, import, receipt and statement record,
      reconciliation, tax estimate, mileage trip, bank connection, account, payee and rule. It
      cannot be undone.
    </p>
    <p class="sub" style="margin:0 0 12px">
      It keeps your business, the people with access, sign-in and two-step settings, categories,
      automatic backups and the change history. Files already on your computer are not touched.
    </p>
    @if (store.closedThrough(); as closed) {
      <p class="sub" role="status" style="margin:0">
        Books are closed through {{ longDate(closed) }}. Reopen the closed months first (Settings,
        Close the books), then come back here.
      </p>
    } @else {
      <ol class="sub" style="margin:0 0 12px;padding-left:20px">
        <li>
          Download a backup.
          @if (backedUp()) {
            <b>Done.</b>
          }
        </li>
        <li>
          Type <b>{{ phrase }}</b> below.
        </li>
        <li>Press Reset data.</li>
      </ol>
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:end">
        <button class="btn sm" type="button" [disabled]="busy()" (click)="downloadBackup()">
          {{ backedUp() ? 'Download another backup' : 'Download a backup' }}
        </button>
        <div class="field" style="margin:0">
          <label for="resetPhrase">Type {{ phrase }} to confirm</label>
          <input
            id="resetPhrase"
            name="phrase"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            [(ngModel)]="typed"
          />
        </div>
        <button
          class="btn sm"
          type="button"
          style="color: var(--expense)"
          [disabled]="busy() || !backedUp() || typed.trim() !== phrase"
          (click)="reset()"
        >
          {{ busy() ? 'Erasing…' : 'Reset data' }}
        </button>
      </div>
      @if (error()) {
        <div class="err" role="alert" style="margin-top:8px">{{ error() }}</div>
      }
    }
  }`,
})
export class ResetPanel {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  /** Downloads the backup file. Resolves true when it was saved. */
  readonly backup = input.required<() => Promise<boolean>>();
  protected readonly phrase = PHRASE;
  protected typed = '';
  protected readonly busy = signal(false);
  protected readonly backedUp = signal(false);
  protected readonly error = signal('');
  protected readonly longDate = longDate;

  protected async downloadBackup(): Promise<void> {
    this.busy.set(true);
    try {
      this.backedUp.set(await this.backup()());
    } finally {
      this.busy.set(false);
    }
  }

  protected async reset(): Promise<void> {
    this.error.set('');
    this.busy.set(true);
    try {
      await this.store.resetData(this.typed.trim());
      this.typed = '';
      this.backedUp.set(false);
      this.toast.show('Data reset. The books are empty.');
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not reset the data');
    } finally {
      this.busy.set(false);
    }
  }
}
