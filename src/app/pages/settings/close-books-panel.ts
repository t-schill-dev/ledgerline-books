import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { APP_CONFIG } from '../../core/app-config';
import { BooksStore } from '../../core/books.store';
import { dateTime, longDate, today } from '../../core/format';
import { closeProblem, monthEnd, monthLabel, nextMonthEnd, reopenTarget } from '../../core/periods';
import { FileRecord } from '../../core/models';
import { downloadZip, sizeLabel } from '../../core/file-io';
import { ConfirmDelete } from '../../shared/confirm-delete';
import { Icon } from '../../layout/icon';
import { Toast } from '../../shared/toast.service';

/** Settings → Close the books: lock finished months, see what is locked, reopen with a reason. */
@Component({
  selector: 'app-close-books-panel',
  imports: [FormsModule, RouterLink, Icon, ConfirmDelete],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display:block' },
  template: `<div class="panel-h">
      <h2>Close the books</h2>
      @if (store.closedThrough(); as c) {
        <span class="pill ok">Closed through {{ longDate(c) }}</span>
      } @else {
        <span class="pill neutral">Nothing closed yet</span>
      }
    </div>
    <p class="sub" style="margin:0 0 12px">
      When a month is done and checked, close it. Closed months are locked, so nobody changes the
      numbers by accident after you give them to your accountant. You can reopen a month if you need
      to. You will be asked why, and it is written down.
    </p>

    @if (choices().length) {
      <div class="grid" style="gap:12px;max-width:460px">
        @if (!store.closedThrough()) {
          <div class="field">
            <label for="cbMonth">Close the books through</label>
            <select id="cbMonth" [ngModel]="through()" (ngModelChange)="setThrough($event)">
              @for (m of choices(); track m) {
                <option [value]="m">{{ label(m) }}</option>
              }
            </select>
          </div>
        }
        @if (problem(); as p) {
          <div class="callout" role="status">
            @if (waiting() > 0) {
              {{ waiting() }} transaction{{ waiting() === 1 ? '' : 's' }} up to
              {{ longDate(through()) }} still need{{ waiting() === 1 ? 's' : '' }} a look. Finish
              them first, then close the month.
              <a routerLink="/review">Go to Review</a>
            } @else {
              {{ p }}
            }
          </div>
        }
        @if (error()) {
          <div class="err" role="alert">{{ error() }}</div>
        }
        <div>
          <button
            class="btn primary"
            type="button"
            [disabled]="busy() || !!problem()"
            (click)="close()"
          >
            Close {{ label(through()) }}
          </button>
        </div>
        @if (yearEnd() > through()) {
          <div style="border-top: 1px solid var(--line); padding-top: 12px">
            <button
              class="btn"
              type="button"
              data-testid="cb-year"
              [disabled]="busy() || !!yearProblem()"
              (click)="closeYear()"
            >
              Close everything through {{ label(yearEnd()) }}
            </button>
            @if (yearProblem(); as yp) {
              <p class="sub" style="font-size: 12px; margin: 6px 0 0" data-testid="cb-year-note">
                {{ yp }}
              </p>
            } @else {
              <p class="sub" style="font-size: 12px; margin: 6px 0 0">
                Locks every month from {{ label(through()) }} to {{ label(yearEnd()) }} at once.
              </p>
            }
          </div>
        }
      </div>
    } @else if (!store.ledger().length) {
      <p class="sub" style="margin:0">Add or import some transactions first.</p>
    } @else {
      <p class="sub" style="margin:0">
        A month can be closed once it has ended. There is nothing to close right now.
      </p>
    }

    @if (store.closedThrough() && archYears().length) {
      <div style="margin-top:16px;border-top:1px solid var(--line);padding-top:12px">
        <h3 style="margin:0 0 4px;font-size:15px">Free up storage (optional)</h3>
        <p class="sub" style="margin:0 0 10px">
          Receipts and invoices in closed months take up space. Download them to your own backup
          first, then remove the stored copies. Ledgerline keeps each file's name, vendor, amount,
          date and its link to the transaction, so nothing shows up as a missing receipt.
        </p>
        <div class="grid" style="gap:10px;max-width:460px">
          <div class="field">
            <label for="cbArchYear">Year</label>
            <select id="cbArchYear" [ngModel]="archYear()" (ngModelChange)="setArchYear($event)">
              @for (y of archYears(); track y) {
                <option [value]="y">{{ y }}</option>
              }
            </select>
          </div>
          <div class="sub" data-testid="cb-arch-count">
            {{ archList().length }} file{{ archList().length === 1 ? '' : 's' }} ({{
              size(archBytes())
            }}) dated through {{ longDate(store.closedThrough()!) }}
          </div>
          <div class="row">
            <button
              class="btn"
              type="button"
              data-testid="cb-arch-download"
              [disabled]="busy() || zipping()"
              (click)="downloadArchive()"
            >
              <app-icon name="download" /> {{ zipping() ? 'Preparing…' : 'Step 1: Download .zip' }}
            </button>
            <button
              class="btn"
              type="button"
              style="color: var(--expense)"
              data-testid="cb-arch-delete"
              [disabled]="busy() || zipping() || !downloadedAll()"
              (click)="confirmArchive.set(true)"
            >
              <app-icon name="trash" /> Step 2: Delete stored copies
            </button>
          </div>
          @if (!downloadedAll()) {
            <p class="sub" style="font-size: 12px; margin: 0">
              Step 2 unlocks after the download in step 1 finishes. Keep that .zip safe: you need to
              keep tax records for {{ retentionYears }} years and Ledgerline can't restore it.
            </p>
          }
        </div>
      </div>
    }

    @if (confirmArchive()) {
      <app-confirm-delete
        [title]="'Delete ' + archList().length + ' stored files?'"
        [warning]="'They are removed from Ledgerline storage. The record of each file and its link to the transaction stay.'"
        action="Delete stored copies"
        ack="I downloaded the .zip, opened it and it has all the files."
        (confirmed)="archiveAll()"
        (cancelled)="confirmArchive.set(false)"
      />
    }

    @if (latest(); as l) {
      <div style="margin-top:16px;border-top:1px solid var(--line);padding-top:12px">
        @if (!reopening()) {
          <button class="btn" type="button" (click)="reopening.set(true)">
            Reopen {{ label(l.period_end) }}
          </button>
          <span class="sub" style="font-size:12px;margin-left:8px">
            Unlocks {{ label(l.period_end) }}
            @if (backTo()) {
              ; the books stay closed through {{ longDate(backTo()!) }}
            }
          </span>
        } @else {
          <form class="grid" style="gap:12px;max-width:460px" (ngSubmit)="reopen()">
            <div class="field">
              <label for="cbReason">Why are you reopening {{ label(l.period_end) }}?</label>
              <input
                id="cbReason"
                name="reason"
                autocomplete="off"
                placeholder="For example: found a missing receipt"
                [(ngModel)]="reason"
              />
            </div>
            @if (error()) {
              <div class="err" role="alert">{{ error() }}</div>
            }
            <div class="row">
              <button class="btn primary" type="submit" [disabled]="busy()">Reopen month</button>
              <button class="btn" type="button" (click)="cancelReopen()">Keep it closed</button>
            </div>
          </form>
        }
      </div>
    }

    @if (history().length) {
      <div class="tbl-wrap" style="margin-top:16px">
        <table>
          <thead>
            <tr>
              <th>Month</th>
              <th>Closed</th>
              <th>Reopened</th>
            </tr>
          </thead>
          <tbody>
            @for (c of history(); track c.id) {
              <tr>
                <td>{{ label(c.period_end) }}</td>
                <td>{{ dateTime(c.closed_at) }}</td>
                <td>
                  @if (c.reopened_at) {
                    {{ dateTime(c.reopened_at) }}<small>{{ c.reopen_reason }}</small>
                  } @else {
                    <span class="pill ok">Locked</span>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }`,
})
export class CloseBooksPanel {
  protected readonly store = inject(BooksStore);
  private readonly toast = inject(Toast);
  protected readonly longDate = longDate;
  protected readonly dateTime = dateTime;
  protected readonly label = (iso: string) => (iso ? monthLabel(iso) : '');
  protected reason = '';
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly reopening = signal(false);
  private readonly picked = signal<string | null>(null);

  /** Month ends that can be closed: the next one, or (first time) any ended month with activity. */
  protected readonly choices = computed(() => {
    const closed = this.store.closedThrough();
    const now = today();
    const oldest = this.store
      .ledger()
      .reduce<string | null>((min, t) => (!min || t.txn_date < min ? t.txn_date : min), null);
    if (closed) {
      const next = nextMonthEnd(closed);
      return next <= now ? [next] : [];
    }
    if (!oldest) return [];
    const out: string[] = [];
    for (let m = monthEnd(oldest); m <= now; m = nextMonthEnd(m)) out.push(m);
    return out;
  });
  protected readonly through = computed(() => {
    const p = this.picked();
    return p && this.choices().includes(p) ? p : (this.choices()[0] ?? '');
  });
  protected readonly waiting = computed(() => {
    const closed = this.store.closedThrough();
    return this.store
      .reviewQueue()
      .filter((t) => t.txn_date <= this.through() && (!closed || t.txn_date > closed)).length;
  });
  protected readonly problem = computed(() =>
    closeProblem({
      through: this.through(),
      closedThrough: this.store.closedThrough(),
      today: today(),
      waiting: this.waiting(),
    }),
  );
  protected readonly size = sizeLabel;
  protected readonly retentionYears = APP_CONFIG.recordRetentionYears;
  protected readonly zipping = signal(false);
  protected readonly confirmArchive = signal(false);
  private readonly downloaded = signal<ReadonlySet<string>>(new Set());
  private readonly pickedYear = signal<string | null>(null);

  private fileDate(f: FileRecord): string {
    return f.doc_date ?? f.uploaded_at.slice(0, 10);
  }
  /** Stored files dated in a closed month. */
  private readonly archivable = computed(() => {
    const closed = this.store.closedThrough();
    return closed
      ? this.store.files().filter((f) => !f.archived_at && this.fileDate(f) <= closed)
      : [];
  });
  protected readonly archYears = computed(() =>
    [...new Set(this.archivable().map((f) => this.fileDate(f).slice(0, 4)))].sort(),
  );
  protected readonly archYear = computed(() => {
    const p = this.pickedYear();
    return p && this.archYears().includes(p) ? p : (this.archYears()[0] ?? '');
  });
  protected readonly archList = computed(() =>
    this.archivable().filter((f) => this.fileDate(f).startsWith(this.archYear())),
  );
  protected readonly archBytes = computed(() =>
    this.archList().reduce((s, f) => s + (f.size_bytes ?? 0), 0),
  );
  protected readonly downloadedAll = computed(() => {
    const done = this.downloaded();
    const list = this.archList();
    return list.length > 0 && list.every((f) => done.has(f.id));
  });

  protected setArchYear(y: string): void {
    this.pickedYear.set(y);
  }

  protected async downloadArchive(): Promise<void> {
    const list = this.archList();
    if (!list.length) return;
    this.zipping.set(true);
    this.error.set('');
    try {
      const n = await downloadZip(
        this.store.backend,
        list,
        `Ledgerline files ${this.archYear()}.zip`,
      );
      if (n !== list.length) throw new Error('Not every file made it into the download');
      this.downloaded.update((d) => new Set([...d, ...list.map((f) => f.id)]));
      this.toast.show(`Downloaded ${n} file${n === 1 ? '' : 's'}. Check the .zip, then step 2.`);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Download failed. Nothing was deleted.');
    } finally {
      this.zipping.set(false);
    }
  }

  protected async archiveAll(): Promise<void> {
    const list = this.archList();
    this.confirmArchive.set(false);
    if (!this.downloadedAll() || !list.length) return;
    this.busy.set(true);
    this.error.set('');
    let done = 0;
    try {
      for (const f of list) {
        await this.store.archiveFile(f);
        done++;
      }
      this.toast.show(`Removed ${done} stored file${done === 1 ? '' : 's'}`);
    } catch (e) {
      this.error.set(
        `Removed ${done} of ${list.length}. ${e instanceof Error ? e.message : 'Something went wrong.'}`,
      );
    } finally {
      this.busy.set(false);
    }
  }

  /** December 31 of the year that holds the next month to close. */
  protected readonly yearEnd = computed(() => {
    const t = this.through();
    return t ? `${t.slice(0, 4)}-12-31` : '';
  });
  private readonly yearWaiting = computed(() => {
    const closed = this.store.closedThrough();
    return this.store
      .reviewQueue()
      .filter((t) => t.txn_date <= this.yearEnd() && (!closed || t.txn_date > closed)).length;
  });
  protected readonly yearProblem = computed(() => {
    const end = this.yearEnd();
    if (!end) return null;
    if (end > today())
      return `${monthLabel(end)} has not ended yet. You can close the whole year from ${longDate(
        `${Number(end.slice(0, 4)) + 1}-01-01`,
      )}.`;
    const n = this.yearWaiting();
    if (n > 0)
      return `${n} transaction${n === 1 ? '' : 's'} up to ${longDate(end)} still need${
        n === 1 ? 's' : ''
      } a look. Finish them in Review first.`;
    return null;
  });
  protected readonly latest = computed(() => reopenTarget(this.store.closes()).latest);
  protected readonly backTo = computed(() => reopenTarget(this.store.closes()).backTo);
  protected readonly history = computed(() => [...this.store.closes()].reverse());

  protected setThrough(v: string): void {
    this.picked.set(v);
  }

  protected async close(): Promise<void> {
    const through = this.through();
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.closePeriod(through);
      this.toast.show(`${monthLabel(through)} is closed and locked`);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not close the month');
    } finally {
      this.busy.set(false);
    }
  }

  /** Closes every month from the next one through December 31, in order. */
  protected async closeYear(): Promise<void> {
    const end = this.yearEnd();
    if (!end || this.yearProblem()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      let next = this.through();
      while (next && next <= end) {
        await this.store.closePeriod(next);
        next = nextMonthEnd(next);
      }
      this.toast.show(`Closed and locked through ${longDate(end)}`);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not close the year');
    } finally {
      this.busy.set(false);
    }
  }

  protected cancelReopen(): void {
    this.reopening.set(false);
    this.reason = '';
    this.error.set('');
  }

  protected async reopen(): Promise<void> {
    const l = this.latest();
    if (!l) return;
    if (this.reason.trim().length < 3) return this.error.set('Say why you are reopening the books');
    this.busy.set(true);
    this.error.set('');
    try {
      await this.store.reopenPeriod(this.reason.trim());
      this.toast.show(`${monthLabel(l.period_end)} is open again`);
      this.cancelReopen();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Could not reopen the month');
    } finally {
      this.busy.set(false);
    }
  }
}
